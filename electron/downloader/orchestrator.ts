import { spawn, type ChildProcess } from 'child_process';
import { Notification, type BrowserWindow } from 'electron';
import fs from 'fs';
import path from 'path';
import {
  buildFfmpegDonePayload,
  buildYtDlpDonePayload,
  decodeFfmpegErrorCode,
  findNewestDownload,
  isFfmpegHttpNotFound,
  isSignedStreamUrl,
  shouldDropCookiesRetry,
  shouldImpersonateRetry,
  shouldRunFfmpegFallback,
} from '../downloader/completion.js';
import { downloadHlsNative } from './hlsNative.js';
import { createBrowserFetch } from './browserFetch.js';
import { parseFfmpegProgressLine, parseYtDlpProgressLine } from '../downloader/progress.js';
import { getRetryPolicyFrom, resetRetryAttempts, scheduleRetry } from '../downloader/retry.js';
import log from '../log/logger.js';
import type { SniffDeduper } from '../sniff.js';
import { shouldIgnoreSniffUrl } from '../sniff.js';
import { sanitizeFilename } from '../utils/files.js';
import { isPlayerOrEmbedUrl, isStreamUrl, normalizeToMasterPlaylist } from '../utils/playlist.js';
import { matchSiteRule, parseCustomHeaders } from '../utils/siteRules.js';
import { redactSecrets } from '../security/secrets.js';
import { killProcessTree } from '../utils/process.js';
import { maybeVirusScan } from '../virusscan.js';
import { buildFfmpegFallbackArgs, buildYtDlpArgs } from './args.js';
import type { HttpDownloadController } from './http.js';
import { fallbackTitle, isGenericFileUrl, isHlsUrl } from './url-resolver.js';
import {
  appendFormatArgs,
  buildOutputTemplate,
  extractDestinationFromOutput,
  spawnYtDlp,
} from './ytdlp.js';

export interface OrchestratorDeps {
  getAppConfig: () => any;
  getMainWindow: () => BrowserWindow | null;
  activeDownloads: Map<string, HttpDownloadController>;
  activeOpts: Map<string, any>;
  pendingQueue: Array<{ id: string; opts: any }>;
  pausedDownloads: Map<string, any>;
  pausingIds: Set<string>;
  cancelledIds: Set<string>;
  sniffDeduper: SniffDeduper;
  recentStreamsByPage: Map<string, string>;
  resolveConflictPath: (outPath: string) => Promise<{ proceed: boolean; finalPath: string }>;
  getDefaultDir: () => string;
  getSiteFolder: (base: string, url: string, filename?: string) => string;
  ensureDir: (dir: string) => void;
  updatePowerSaveBlocker: () => void;
  processPending: () => void;
  addDownloadToHistory: (item: any) => void;
  runMultiPartHttpDownload: (
    id: string,
    opts: any,
    outDir: string,
    outPath: string,
    filename: string
  ) => Promise<void>;
  findYtDlp: () => string;
  getFfmpegPath: () => string;
  isFfmpegOk: () => boolean;
  isTemporaryOrPartialFile: (name: string) => boolean;
  onFileCompleted?: (jobId: string, filePath: string) => void;
  notify?: (title: string, body: string, opts?: { jobId?: string }) => void;
  onProgress?: (info: { id: string; percent: number; speed: string; title: string }) => void;
}

export function createDownloadOrchestrator(deps: OrchestratorDeps) {
  const stoppingToKeepIds = new Set<string>();

  async function doStartDownload(id: string, opts: any): Promise<void> {
    const appConfig = deps.getAppConfig();
    const mainWindow = deps.getMainWindow();
    // Önceki duraklatma/iptal bayraklarını temizle (devam ettirme / yeniden deneme için)
    deps.pausingIds.delete(id);
    deps.cancelledIds.delete(id);

    let rawOriginalUrl = String(opts.rawUrl || opts.url || '');
    let finalUrl = opts.skipMasterNormalize
      ? rawOriginalUrl
      : normalizeToMasterPlaylist(opts.url || '');
    opts.url = finalUrl;

    const isYouTube =
      /youtube\.com|youtu\.be|googlevideo\.com/i.test(finalUrl) ||
      (opts.pageUrl && /youtube\.com|youtu\.be/i.test(opts.pageUrl));

    if (isYouTube) {
      if (opts.pageUrl && /youtube\.com|youtu\.be/i.test(opts.pageUrl)) {
        finalUrl = opts.pageUrl;
        opts.url = opts.pageUrl;
      } else if (finalUrl.includes('googlevideo.com')) {
        for (const [key] of deps.sniffDeduper.entries()) {
          if (/youtube\.com\/watch|youtu\.be\//i.test(key)) {
            finalUrl = key;
            opts.url = key;
            break;
          }
        }
        if (finalUrl.includes('googlevideo.com')) {
          for (const [key] of deps.recentStreamsByPage.entries()) {
            if (/youtube\.com\/watch|youtu\.be\//i.test(key)) {
              finalUrl = key;
              opts.url = key;
              break;
            }
          }
        }
      }
    }

    // 1. Embed veya oynatıcı sayfası geldiyse hafızadaki gerçek akış URL'si ile eşle
    if (!isYouTube && isPlayerOrEmbedUrl(finalUrl)) {
      const matched =
        deps.sniffDeduper.resolve(opts.pageUrl, opts.url) ||
        deps.recentStreamsByPage.get(opts.pageUrl) ||
        deps.recentStreamsByPage.get(opts.url) ||
        deps.recentStreamsByPage.get('latest');
      if (matched && isStreamUrl(matched)) {
        log.info('[VoltGet] doStartDownload resolved embed URL to real stream:', {
          matched: redactSecrets(matched),
        });
        rawOriginalUrl = matched;
        finalUrl = matched;
        opts.url = matched;
      }
    }

    const titled = fallbackTitle(opts.title, opts.pageUrl);
    if (titled) opts.title = titled;

    // 2. Web scripti (.js) veya stil indirme girişimlerini engelle
    if (shouldIgnoreSniffUrl(finalUrl, opts.filename)) {
      log.info('[VoltGet] Rejected script download attempt:', {
        finalUrl: redactSecrets(finalUrl),
      });
      return;
    }

    const matchedRule = matchSiteRule(finalUrl, appConfig.siteRules);
    const ruleHeaders = matchedRule?.customHeaders
      ? parseCustomHeaders(matchedRule.customHeaders)
      : undefined;

    const isGeneric = opts.isHttp || isGenericFileUrl(finalUrl, opts.filename, opts.isHttp);
    if (isGeneric) {
      const filename = sanitizeFilename(
        opts.filename || finalUrl.split('/').pop()?.split('?')[0] || `file_${Date.now()}`
      );
      const baseOut = opts.outDir || deps.getDefaultDir();
      const outDir = deps.getSiteFolder(baseOut, finalUrl, filename);
      deps.ensureDir(outDir);
      const outPath = path.join(outDir, path.basename(filename));
      const enrichedOpts = {
        ...opts,
        customUserAgent: opts.customUserAgent || matchedRule?.userAgent || undefined,
        customHeaders:
          opts.customHeaders ||
          (ruleHeaders && Object.keys(ruleHeaders).length ? ruleHeaders : undefined),
        maxConnections: opts.maxConnections || matchedRule?.maxConnections || undefined,
      };
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('download-started', {
          id,
          opts: { ...enrichedOpts, title: filename },
          outDir,
        });
        mainWindow.webContents.send('switch-to-download-tab');
      }
      await deps.runMultiPartHttpDownload(id, enrichedOpts, outDir, outPath, filename);
      return;
    }

    // 4. Medya / Video indirmesi
    const baseOut = opts.outDir || deps.getDefaultDir();
    const outDir = deps.getSiteFolder(baseOut, finalUrl, opts.filename || opts.title);
    deps.ensureDir(outDir);
    const ytdlp = deps.findYtDlp();
    const isHls = opts.type === 'm3u8' || isHlsUrl(finalUrl);

    const siteLogin = (() => {
      try {
        const host = new URL(finalUrl).hostname.replace(/^www\./i, '').toLowerCase();
        return (appConfig.siteLogins || []).find(
          (l: any) =>
            l.host && (host === l.host.toLowerCase() || host.endsWith('.' + l.host.toLowerCase()))
        );
      } catch {
        return undefined;
      }
    })();

    const built = buildYtDlpArgs({
      finalUrl,
      pageUrl: opts.pageUrl,
      referer: opts.referer,
      origin: opts.origin,
      userAgent: opts.userAgent,
      cookie: opts.cookie,
      speedLimitKB: opts.speedLimitKB ?? appConfig.speedLimitKB,
      isYouTube,
      username: siteLogin?.username || undefined,
      password: siteLogin?.password || undefined,
      cookiesFromBrowser: appConfig.cookiesFromBrowser || 'none',
      fragments:
        matchedRule?.maxConnections && matchedRule.maxConnections > 0
          ? matchedRule.maxConnections
          : appConfig.ytDlpFragments || 16,
      clipStart: opts.clipStart,
      clipEnd: opts.clipEnd,
      subtitleLang: opts.subtitleLang,
      embedSubtitles: opts.embedSubtitles,
      subtitleOnly: opts.subtitleOnly,
      embedThumbnail: opts.embedThumbnail,
      customUserAgent: opts.customUserAgent || matchedRule?.userAgent || undefined,
      customHeaders: ruleHeaders && Object.keys(ruleHeaders).length ? ruleHeaders : undefined,
      proxyUrl: opts.proxyUrl || matchedRule?.proxyUrl || undefined,
      impersonate: !!opts.impersonate,
      noCookies: !!opts.noCookies,
    });
    const args: string[] = built.args;
    const embedId = built.embedId;

    appendFormatArgs(args, {
      asAudio: opts.asAudio,
      formatId: opts.formatId,
      isAudioOnly: opts.isAudioOnly,
      audioLang: opts.audioLang,
      container: opts.container,
      subtitleOnly: opts.subtitleOnly,
    });

    const builtTpl = buildOutputTemplate(
      { filename: opts.filename, title: opts.title },
      appConfig.filenameTemplate
    );
    let filename = builtTpl.filename;
    let tmpl = builtTpl.tmpl;

    // Dosya adı biliniyorsa çakışma politikasını uygula
    if (filename && !filename.includes('%(')) {
      try {
        const r = await deps.resolveConflictPath(path.join(outDir, filename));
        if (!r.proceed) {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('download-canceled', { id });
          }
          deps.updatePowerSaveBlocker();
          deps.processPending();
          return;
        }
        if (r.finalPath !== path.join(outDir, filename)) {
          filename = path.basename(r.finalPath);
          tmpl = filename;
          opts = { ...opts, filename };
        }
      } catch {}
    }

    const tempDir = path.join(outDir, '.voltget_tmp');
    deps.ensureDir(tempDir);
    args.push('-P', `temp:${tempDir}`, '-P', `home:${outDir}`);
    args.push('-o', tmpl);
    if (!opts.allowPlaylist) {
      args.push('--no-playlist');
    }
    args.push('--newline', '--progress', opts.noContinue ? '--no-continue' : '--continue');

    const ffmpegPath = deps.getFfmpegPath();
    if (ffmpegPath) {
      const loc =
        ffmpegPath !== 'ffmpeg' && fs.existsSync(ffmpegPath)
          ? path.dirname(ffmpegPath)
          : ffmpegPath;
      args.push('--ffmpeg-location', loc);
    }
    args.push(finalUrl);

    if (deps.pausingIds.has(id) || deps.cancelledIds.has(id)) {
      return;
    }

    const launchNativeHlsThenFfmpeg = (ytDlpExitCode: number | null) => {
      if (deps.cancelledIds.has(id) || deps.pausingIds.has(id)) return;
      const rawFileName = sanitizeFilename(
        opts.filename || (opts.title ? `${opts.title}.mp4` : `video_${Date.now()}.mp4`)
      );
      const actualOut = path.join(outDir, rawFileName);
      const isAudioSubPlaylist = /(?:sublist_aud|tracks-a|_aud\d*)\./i.test(rawOriginalUrl);
      const nativeUrl =
        isAudioSubPlaylist && finalUrl && finalUrl !== rawOriginalUrl
          ? finalUrl
          : rawOriginalUrl || finalUrl;

      const nativeHeaders: Record<string, string> = {
        'User-Agent':
          opts.userAgent ||
          opts.customUserAgent ||
          matchedRule?.userAgent ||
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
        Accept: '*/*',
        'Accept-Language': 'tr-TR,tr;q=0.9,en-US;q=0.8,en;q=0.7',
      };
      const effRef = (opts.referer || opts.pageUrl || '').trim();
      if (effRef) nativeHeaders['Referer'] = effRef;
      if (opts.origin && String(opts.origin).trim()) {
        nativeHeaders['Origin'] = String(opts.origin).trim();
      } else if (effRef) {
        try {
          const refOrig = new URL(effRef).origin;
          const tgtOrig = new URL(nativeUrl).origin;
          if (refOrig !== tgtOrig) nativeHeaders['Origin'] = refOrig;
        } catch {}
      }
      if (opts.cookie && String(opts.cookie).trim()) {
        nativeHeaders['Cookie'] = String(opts.cookie).trim();
      }
      if (ruleHeaders) {
        Object.assign(nativeHeaders, ruleHeaders);
      }

      const nativeAbort = new AbortController();
      const hlsTempDir = path.join(tempDir, `hls_${id}_${Date.now()}`);
      deps.activeDownloads.set(id, {
        pause: async () => {
          nativeAbort.abort();
        },
        kill: async () => {
          nativeAbort.abort();
          try {
            fs.rmSync(hlsTempDir, { recursive: true, force: true });
          } catch {}
        },
        resume: async () => {},
      });
      deps.activeOpts.set(id, { ...opts, url: nativeUrl });
      deps.updatePowerSaveBlocker();

      // MDM browserlike.rs benzeri: gerçek Chrome/Firefox BoringSSL TLS + HTTP/2 parmak izli istemci (`impit`)
      const nativeFetch: typeof fetch = createBrowserFetch(nativeHeaders['User-Agent']);

      const runFfmpegFallbackNow = () => {
        if (deps.cancelledIds.has(id) || deps.pausingIds.has(id)) return;
        if (!deps.isFfmpegOk()) {
          log.error(
            '[VoltGet] ffmpeg missing, cannot run HLS fallback. Install: winget install Gyan.FFmpeg'
          );
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('download-error', {
              id,
              error:
                'FFmpeg bulunamadı. HLS akışı birleştirilemiyor. Lütfen kurun: winget install Gyan.FFmpeg ve VoltGet uygulamasını yeniden başlatın.',
            });
          }
          deps.updatePowerSaveBlocker();
          deps.processPending();
          return;
        }
        log.info('[VoltGet] triggering ffmpeg fallback for HLS', {
          ytDlpExitCode,
          finalUrl: redactSecrets(finalUrl),
        });
        const tempOut = path.join(tempDir, `ff_${id}_${rawFileName}`);
        const ffArgs = buildFfmpegFallbackArgs(
          finalUrl,
          {
            pageUrl: opts.pageUrl,
            referer: opts.referer,
            origin: opts.origin,
            userAgent: opts.userAgent,
            cookie: opts.cookie,
            embedId,
          },
          tempOut
        );

        log.info('[VoltGet ffmpeg fallback]', { id });
        const ffProc = spawn(ffmpegPath, ffArgs);
        let ffStderrTail = '';
        deps.activeDownloads.set(id, {
          pause: async () => {
            try {
              await killProcessTree(ffProc);
            } catch {}
          },
          kill: async () => {
            try {
              await killProcessTree(ffProc);
            } catch {}
            try {
              if (fs.existsSync(tempOut)) fs.unlinkSync(tempOut);
            } catch {}
          },
          stopAndKeep: () => {
            stoppingToKeepIds.add(id);
            try {
              ffProc.stdin?.write('q\n');
            } catch {}
            setTimeout(() => {
              if (!ffProc.killed && ffProc.exitCode === null) {
                try {
                  ffProc.kill('SIGINT');
                } catch {}
              }
            }, 1500);
          },
          resume: async () => {},
        });

        ffProc.stderr.on('data', (d: Buffer) => {
          if (deps.pausingIds.has(id) || deps.cancelledIds.has(id)) return;
          const t = d.toString();
          ffStderrTail = (ffStderrTail + t).slice(-1500);
          const parsed = parseFfmpegProgressLine(t);
          if (parsed && mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('download-progress', {
              id,
              percent: 50,
              total: 'HLS Akışı',
              speed: parsed.speed || '',
              eta: parsed.time || '',
              raw: `FFmpeg indiriyor: ${parsed.time} (${parsed.speed})`,
            });
          } else if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('download-log', {
              id,
              text: '[ffmpeg] ' + t.trim().slice(0, 400),
            });
          }
        });

        ffProc.on('close', ffCode => {
          if (deps.cancelledIds.has(id)) {
            log.info('[VoltGet] ffmpeg fallback process closed after cancel', { id });
            deps.cancelledIds.delete(id);
            deps.activeDownloads.delete(id);
            deps.activeOpts.delete(id);
            try {
              if (fs.existsSync(tempOut)) fs.unlinkSync(tempOut);
            } catch {}
            deps.updatePowerSaveBlocker();
            deps.processPending();
            return;
          }
          if (deps.pausingIds.has(id)) {
            deps.pausingIds.delete(id);
            deps.activeDownloads.delete(id);
            deps.activeOpts.delete(id);
            deps.updatePowerSaveBlocker();
            deps.processPending();
            return;
          }
          const wasStopAndKeep = stoppingToKeepIds.has(id);
          if (wasStopAndKeep) {
            stoppingToKeepIds.delete(id);
          }
          const effectiveCode =
            wasStopAndKeep && fs.existsSync(tempOut) && fs.statSync(tempOut).size > 0
              ? 0
              : ffCode ?? 1;
          if (
            effectiveCode !== 0 &&
            !opts.skipMasterNormalize &&
            rawOriginalUrl &&
            rawOriginalUrl !== finalUrl &&
            isFfmpegHttpNotFound(effectiveCode, ffStderrTail)
          ) {
            log.info(
              '[VoltGet] normalized master playlist returned 404; retrying with original stream URL',
              { id }
            );
            try {
              if (fs.existsSync(tempOut)) fs.unlinkSync(tempOut);
            } catch {}
            deps.activeDownloads.delete(id);
            deps.activeOpts.delete(id);
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('download-log', {
                id,
                text: '⚠️ Master akış 404 döndü — orijinal imzalı akış bağlantısıyla yeniden deneniyor...',
              });
            }
            void doStartDownload(id, {
              ...opts,
              url: rawOriginalUrl,
              rawUrl: rawOriginalUrl,
              skipMasterNormalize: true,
            }).catch(e =>
              log.error('[VoltGet] original URL fallback failed', { error: String(e) })
            );
            return;
          }
          if (effectiveCode !== 0) {
            const scheduled = scheduleRetry(
              id,
              getRetryPolicyFrom(appConfig),
              () => {
                if (deps.cancelledIds.has(id) || deps.pausingIds.has(id)) return;
                deps.activeOpts.set(id, { ...opts, url: finalUrl });
                void doStartDownload(id, opts).catch(e =>
                  log.error('[VoltGet] retry failed', { error: String(e) })
                );
              },
              (attempt, max, delayMs) => {
                if (mainWindow && !mainWindow.isDestroyed()) {
                  mainWindow.webContents.send('download-log', {
                    id,
                    text: `🔄 Otomatik yeniden deneme ${attempt}/${max}: ${Math.round(delayMs / 1000)} sn sonra...`,
                  });
                }
              }
            );
            if (scheduled) {
              deps.updatePowerSaveBlocker();
              return;
            }
          } else {
            resetRetryAttempts(id);
          }
          deps.activeDownloads.delete(id);
          deps.updatePowerSaveBlocker();
          if (effectiveCode === 0 && fs.existsSync(tempOut)) {
            try {
              fs.renameSync(tempOut, actualOut);
            } catch {
              try {
                fs.copyFileSync(tempOut, actualOut);
                fs.unlinkSync(tempOut);
              } catch {}
            }
          } else {
            try {
              fs.unlinkSync(tempOut);
            } catch {}
          }

          let statSize = 0;
          if (effectiveCode === 0 && fs.existsSync(actualOut)) {
            try {
              statSize = fs.statSync(actualOut).size;
            } catch {}
            deps.addDownloadToHistory({
              id,
              url: finalUrl,
              title: opts.title || path.basename(actualOut),
              fileName: path.basename(actualOut),
              filePath: actualOut,
              fileSize: statSize,
              date: Date.now(),
            });
            deps.onFileCompleted?.(id, actualOut);
          }

          if (mainWindow && !mainWindow.isDestroyed()) {
            const { payload } = buildFfmpegDonePayload(
              id,
              effectiveCode,
              outDir,
              actualOut,
              statSize,
              ffStderrTail
            );
            if (effectiveCode !== 0) {
              mainWindow.webContents.send('download-error', {
                id,
                error: decodeFfmpegErrorCode(effectiveCode, ffStderrTail, finalUrl),
              });
            }
            mainWindow.webContents.send('download-done', payload);
          }
          try {
            const sendNote = (title: string, body: string) => {
              if (deps.notify) {
                deps.notify(title, body, { jobId: id });
              } else {
                new Notification({ title, body }).show();
              }
            };
            if (effectiveCode === 0)
              sendNote('İndirme tamamlandı (VoltGet)', (opts.title || finalUrl).slice(0, 60));
            else
              sendNote(
                'İndirme hatası',
                decodeFfmpegErrorCode(effectiveCode, ffStderrTail, finalUrl)
              );
          } catch {}
          deps.processPending();
        });

        ffProc.on('error', (e: any) => {
          if (deps.cancelledIds.has(id)) {
            deps.cancelledIds.delete(id);
            deps.activeDownloads.delete(id);
            deps.activeOpts.delete(id);
            deps.updatePowerSaveBlocker();
            try {
              if (fs.existsSync(tempOut)) fs.unlinkSync(tempOut);
            } catch {}
            deps.processPending();
            return;
          }
          deps.activeDownloads.delete(id);
          deps.updatePowerSaveBlocker();
          try {
            if (fs.existsSync(tempOut)) fs.unlinkSync(tempOut);
          } catch {}
          if (mainWindow && !mainWindow.isDestroyed())
            mainWindow.webContents.send('download-error', { id, error: String(e) });
          deps.processPending();
        });
      };

      log.info('[VoltGet] launching native browser-TLS HLS downloader', {
        id,
        url: redactSecrets(nativeUrl),
        hasReferer: !!nativeHeaders['Referer'],
        hasOrigin: !!nativeHeaders['Origin'],
        hasCookie: !!nativeHeaders['Cookie'],
      });
      void downloadHlsNative({
        url: nativeUrl,
        outPath: actualOut,
        tempDir: hlsTempDir,
        headers: nativeHeaders,
        concurrency: Math.min(8, matchedRule?.maxConnections || 6),
        signal: nativeAbort.signal,
        ffmpegPath,
        isFfmpegOk: deps.isFfmpegOk(),
        fetchFn: nativeFetch,
        onLog: text => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('download-log', { id, text });
          }
        },
        onProgress: p => {
          if (deps.pausingIds.has(id) || deps.cancelledIds.has(id)) return;
          const mb = (p.totalBytes / (1024 * 1024)).toFixed(1);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('download-progress', {
              id,
              percent: p.percent,
              total: `${mb} MB (${p.downloadedSegments}/${p.totalSegments})`,
              speed: p.speed,
              eta: '',
              raw: `Browser-TLS HLS: ${p.downloadedSegments}/${p.totalSegments} parça (${p.speed})`,
            });
          }
          deps.onProgress?.({
            id,
            percent: p.percent,
            speed: p.speed,
            title: opts.title || rawFileName,
          });
        },
      })
        .then(res => {
          try {
            fs.rmSync(hlsTempDir, { recursive: true, force: true });
          } catch {}
          if (deps.cancelledIds.has(id)) {
            deps.cancelledIds.delete(id);
            deps.activeDownloads.delete(id);
            deps.activeOpts.delete(id);
            try {
              if (fs.existsSync(res.filePath)) fs.unlinkSync(res.filePath);
            } catch {}
            deps.updatePowerSaveBlocker();
            deps.processPending();
            return;
          }
          resetRetryAttempts(id);
          deps.activeDownloads.delete(id);
          deps.activeOpts.delete(id);
          deps.updatePowerSaveBlocker();
          deps.addDownloadToHistory({
            id,
            url: nativeUrl,
            title: opts.title || path.basename(res.filePath),
            fileName: path.basename(res.filePath),
            filePath: res.filePath,
            fileSize: res.size,
            date: Date.now(),
          });
          deps.onFileCompleted?.(id, res.filePath);
          if (mainWindow && !mainWindow.isDestroyed()) {
            const { payload } = buildFfmpegDonePayload(id, 0, outDir, res.filePath, res.size);
            mainWindow.webContents.send('download-done', payload);
          }
          try {
            const title = 'İndirme tamamlandı (VoltGet)';
            const body = (opts.title || nativeUrl).slice(0, 60);
            if (deps.notify) deps.notify(title, body, { jobId: id });
            else new Notification({ title, body }).show();
          } catch {}
          deps.processPending();
        })
        .catch((err: any) => {
          try {
            fs.rmSync(hlsTempDir, { recursive: true, force: true });
          } catch {}
          if (deps.cancelledIds.has(id)) {
            deps.cancelledIds.delete(id);
            deps.activeDownloads.delete(id);
            deps.activeOpts.delete(id);
            deps.updatePowerSaveBlocker();
            deps.processPending();
            return;
          }
          if (deps.pausingIds.has(id)) {
            deps.pausingIds.delete(id);
            deps.activeDownloads.delete(id);
            deps.activeOpts.delete(id);
            deps.updatePowerSaveBlocker();
            deps.processPending();
            return;
          }
          const msg = String(err?.message || err);
          log.warn('[VoltGet] native HLS failed', {
            id,
            url: redactSecrets(nativeUrl),
            error: msg,
          });
          if (/HTTP\s+(403|404|410)|DRM/i.test(msg) || !deps.isFfmpegOk()) {
            deps.activeDownloads.delete(id);
            deps.activeOpts.delete(id);
            deps.updatePowerSaveBlocker();
            const friendly = /DRM/i.test(msg) ? msg : decodeFfmpegErrorCode(1, msg, nativeUrl);
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('download-error', { id, error: friendly });
              mainWindow.webContents.send('download-done', {
                id,
                code: 1,
                outDir,
                size: 0,
              });
            }
            try {
              if (deps.notify) deps.notify('İndirme hatası', friendly, { jobId: id });
              else new Notification({ title: 'İndirme hatası', body: friendly }).show();
            } catch {}
            deps.processPending();
            return;
          }
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('download-log', {
              id,
              text: `⚠️ Native HLS hatası (${msg.slice(0, 120)}) — FFmpeg motoruna geçiliyor...`,
            });
          }
          runFfmpegFallbackNow();
        });
    };

    // İmzalı veya gizlenmiş HLS manifestlerinde (fastplay.mom, master.txt, /manifests/ vb.)
    // Python yt-dlp'ye takılıp WAF/token harcamadan doğrudan Chrome/Firefox TLS Native HLS ile başla!
    const hasYtDlpSpecialFlags = Boolean(
      opts.clipStart ||
        opts.clipEnd ||
        opts.subtitleLang ||
        opts.subtitleOnly ||
        opts.asAudio ||
        opts.embedThumbnail
    );
    const preferNativeHlsDirectly =
      isHls &&
      !isYouTube &&
      !hasYtDlpSpecialFlags &&
      (/master\.txt|playlist\.txt|index\.txt|\/manifests\/|fastplay|playmix|cdnimages|molystream/i.test(
        finalUrl
      ) ||
        (opts.type === 'm3u8' && isSignedStreamUrl(finalUrl)));

    if (preferNativeHlsDirectly) {
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
        mainWindow.webContents.send('download-started', {
          id,
          opts: { ...opts, url: rawOriginalUrl || finalUrl },
          outDir,
        });
        mainWindow.webContents.send('switch-to-download-tab');
      }
      launchNativeHlsThenFfmpeg(null);
      return;
    }

    log.info('[VoltGet] starting download process', {
      id,
      ytdlp,
      url: redactSecrets(finalUrl),
      pageUrl: redactSecrets(opts.pageUrl || ''),
      type: opts.type || '',
      isHls,
      hasReferer: !!opts.referer,
      impersonate: !!opts.impersonate,
    });
    const proc: ChildProcess = spawnYtDlp(ytdlp, args);

    proc.on('error', (procErr: any) => {
      log.error('[VoltGet] download process emitted error', { error: procErr });
      if (deps.cancelledIds.has(id)) {
        deps.cancelledIds.delete(id);
        deps.activeDownloads.delete(id);
        deps.activeOpts.delete(id);
        deps.updatePowerSaveBlocker();
        deps.processPending();
        return;
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('download-error', {
          id,
          error: `İndirme başlatılamadı: ${procErr.message}`,
        });
      }
    });

    deps.activeDownloads.set(id, {
      pause: async () => {
        try {
          await killProcessTree(proc);
        } catch {}
      },
      kill: async () => {
        try {
          await killProcessTree(proc);
        } catch {}
      },
      stopAndKeep: () => {
        stoppingToKeepIds.add(id);
        try {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('download-log', {
              id,
              text: '⏹️ Kayıt durduruluyor ve şu ana kadar indirilen kısım kaydediliyor...',
            });
          }
          // Önce nazik SIGINT dene (yt-dlp/ffmpeg akışı düzgün sonlandırsın), sonra 2.5 sn sonra zorla kapat
          try {
            proc.stdin?.write('q\n');
          } catch {}
          try {
            proc.kill('SIGINT');
          } catch {
            void killProcessTree(proc);
          }
          setTimeout(() => {
            if (!proc.killed && proc.exitCode === null) {
              try {
                void killProcessTree(proc);
              } catch {}
            }
          }, 2500);
        } catch {}
      },
      resume: async () => {},
    });
    deps.activeOpts.set(id, { ...opts, url: finalUrl });
    deps.updatePowerSaveBlocker();

    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
      mainWindow.webContents.send('download-started', {
        id,
        opts: { ...opts, url: finalUrl },
        outDir,
      });
      mainWindow.webContents.send('switch-to-download-tab');
    }

    let downloadedFilePath = '';
    let ytDlpStderrTail = '';

    proc.stdout?.on('data', (d: Buffer) => {
      if (deps.pausingIds.has(id) || deps.cancelledIds.has(id)) return;
      const text = d.toString();
      const dest = extractDestinationFromOutput(text, outDir);
      if (dest) downloadedFilePath = dest;

      const prog = parseYtDlpProgressLine(
        text.split('\n').find(l => l.includes('[download]')) || text
      );
      if (prog && prog.percent > 0) {
        const title = deps.activeOpts.get(id)?.title || opts?.title || '';
        deps.onProgress?.({ id, percent: prog.percent, speed: prog.speed, title });
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('download-progress', {
            id,
            percent: prog.percent,
            total: prog.total,
            speed: prog.speed,
            eta: prog.eta,
            raw: prog.raw,
            title,
          });
        }
      } else if (
        mainWindow &&
        !mainWindow.isDestroyed() &&
        (text.includes('[download]') ||
          text.includes('[ExtractAudio]') ||
          text.includes('[Merger]'))
      ) {
        mainWindow.webContents.send('download-log', { id, text: text.trim().slice(0, 300) });
      }
    });

    proc.stderr?.on('data', (d: Buffer) => {
      if (deps.pausingIds.has(id) || deps.cancelledIds.has(id)) return;
      const errText = d.toString();
      ytDlpStderrTail = (ytDlpStderrTail + errText).slice(-2000);
      log.error('[yt-dlp error output]', { output: errText.slice(0, 300) });
      if (mainWindow && !mainWindow.isDestroyed())
        mainWindow.webContents.send('download-log', { id, text: errText.trim().slice(0, 400) });
    });

    proc.on('close', code => {
      if (deps.cancelledIds.has(id)) {
        log.info('[VoltGet] download process closed after cancel', { id });
        deps.cancelledIds.delete(id);
        deps.activeDownloads.delete(id);
        deps.activeOpts.delete(id);
        deps.updatePowerSaveBlocker();
        deps.processPending();
        try {
          if (fs.existsSync(tempDir)) {
            const remaining = fs.readdirSync(tempDir);
            if (remaining.length === 0) fs.rmdirSync(tempDir);
          }
        } catch {}
        return;
      }
      if (deps.pausingIds.has(id)) {
        deps.pausingIds.delete(id);
        deps.activeDownloads.delete(id);
        deps.activeOpts.delete(id);
        deps.updatePowerSaveBlocker();
        deps.processPending();
        return;
      }
      if (stoppingToKeepIds.has(id)) {
        stoppingToKeepIds.delete(id);
        deps.activeDownloads.delete(id);
        deps.activeOpts.delete(id);
        // Kaydedilmiş .part veya geçici dosyayı nihai dosya olarak kurtar
        const savedPath = downloadedFilePath;
        const candidates: string[] = [];
        if (savedPath) {
          candidates.push(savedPath, savedPath + '.part');
        }
        try {
          if (fs.existsSync(tempDir)) {
            for (const f of fs.readdirSync(tempDir)) {
              const full = path.join(tempDir, f);
              if (fs.statSync(full).isFile() && /\.(mp4|mkv|ts|webm|m4a|mp3|part)$/i.test(f)) {
                candidates.push(full);
              }
            }
          }
        } catch {}
        let chosen = candidates.find(c => c && fs.existsSync(c) && fs.statSync(c).size > 0) || '';
        if (chosen && chosen.endsWith('.part')) {
          const cleanName = path.basename(chosen).replace(/\.part$/i, '');
          const dest = path.join(outDir, cleanName.includes('.') ? cleanName : `${cleanName}.mp4`);
          try {
            fs.renameSync(chosen, dest);
            chosen = dest;
          } catch {
            try {
              fs.copyFileSync(chosen, dest);
              chosen = dest;
            } catch {}
          }
        } else if (chosen && chosen.startsWith(tempDir)) {
          const dest = path.join(outDir, path.basename(chosen));
          try {
            fs.renameSync(chosen, dest);
            chosen = dest;
          } catch {}
        }
        if (!chosen) {
          const newest = findNewestDownload(outDir, 120000, deps.isTemporaryOrPartialFile);
          if (newest) chosen = newest;
        }
        let statSize = 0;
        if (chosen && fs.existsSync(chosen)) {
          try {
            statSize = fs.statSync(chosen).size;
          } catch {}
          deps.addDownloadToHistory({
            id,
            url: finalUrl,
            title: opts.title || path.basename(chosen),
            fileName: path.basename(chosen),
            filePath: chosen,
            fileSize: statSize,
            date: Date.now(),
          });
        }
        if (mainWindow && !mainWindow.isDestroyed()) {
          const { payload } = buildYtDlpDonePayload(id, 0, outDir, chosen);
          mainWindow.webContents.send('download-done', payload);
        }
        deps.updatePowerSaveBlocker();
        deps.processPending();
        return;
      }
      const failed = (code ?? 1) !== 0;
      // Kısmi dosya uyumsuzluğu (HTTP 416: Requested range not satisfiable) -> --no-continue ile temiz baştan 1 kez tekrar dene
      if (
        failed &&
        !opts.noContinue &&
        /HTTP Error 416|Requested range not satisfiable/i.test(ytDlpStderrTail)
      ) {
        log.info('[VoltGet] yt-dlp hit HTTP 416; retrying cleanly with --no-continue', {
          id,
          url: redactSecrets(finalUrl),
        });
        deps.activeDownloads.delete(id);
        deps.activeOpts.delete(id);
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('download-log', {
            id,
            text: '🔄 Kısmi dosya uyumsuz (HTTP 416) — temiz baştan yeniden başlatılıyor...',
          });
        }
        void doStartDownload(id, { ...opts, url: finalUrl, noContinue: true }).catch(e =>
          log.error('[VoltGet] HTTP 416 retry failed', { error: String(e) })
        );
        return;
      }
      // MDM-tarzı otomatik kurtarma: Cloudflare / 403 bot engelinde --impersonate chrome + generic:impersonate ile 1 kez tekrar dene
      if (failed && !isYouTube && !opts.impersonate && shouldImpersonateRetry(ytDlpStderrTail)) {
        log.info('[VoltGet] yt-dlp hit 403/Cloudflare; retrying with Chrome TLS impersonation', {
          id,
          url: redactSecrets(finalUrl),
        });
        deps.activeDownloads.delete(id);
        deps.activeOpts.delete(id);
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('download-log', {
            id,
            text: '🛡️ Cloudflare / 403 tespit edildi — Chrome TLS kimliğiyle (--impersonate chrome) yeniden deneniyor...',
          });
        }
        void doStartDownload(id, { ...opts, url: finalUrl, impersonate: true }).catch(e =>
          log.error('[VoltGet] impersonate retry failed', { error: String(e) })
        );
        return;
      }
      // MDM-tarzı otomatik kurtarma: YouTube oturumlu çerez reddi -> çerezsiz 1 kez tekrar dene
      if (failed && isYouTube && !opts.noCookies && shouldDropCookiesRetry(true, ytDlpStderrTail)) {
        log.info('[VoltGet] YouTube refused signed-in cookies; retrying without cookies', { id });
        deps.activeDownloads.delete(id);
        deps.activeOpts.delete(id);
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('download-log', {
            id,
            text: '🍪 YouTube oturum çerezini reddetti — gizli modda (çerezsiz) yeniden deneniyor...',
          });
        }
        void doStartDownload(id, { ...opts, url: finalUrl, noCookies: true }).catch(e =>
          log.error('[VoltGet] cookie-less retry failed', { error: String(e) })
        );
        return;
      }
      if (failed && !shouldRunFfmpegFallback(code, isHls)) {
        const scheduled = scheduleRetry(
          id,
          getRetryPolicyFrom(appConfig),
          () => {
            if (deps.cancelledIds.has(id) || deps.pausingIds.has(id)) return;
            deps.activeOpts.set(id, { ...opts, url: finalUrl });
            void doStartDownload(id, opts).catch(e =>
              log.error('[VoltGet] retry failed', { error: String(e) })
            );
          },
          (attempt, max, delayMs) => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('download-log', {
                id,
                text: `🔄 Otomatik yeniden deneme ${attempt}/${max}: ${Math.round(delayMs / 1000)} sn sonra...`,
              });
            }
          }
        );
        if (scheduled) {
          deps.updatePowerSaveBlocker();
          return;
        }
      }
      deps.activeDownloads.delete(id);
      deps.activeOpts.delete(id);

      // Geçici voltget klasörünü temizle
      try {
        if (fs.existsSync(tempDir)) {
          const remaining = fs.readdirSync(tempDir);
          if (remaining.length === 0) fs.rmdirSync(tempDir);
        }
      } catch {}

      // Eğer yt-dlp hata verdiyse ve HLS / doğrudan akış ise önce Browser-TLS Native HLS, gerekirse FFmpeg fallback çalıştır!
      if (shouldRunFfmpegFallback(code, isHls)) {
        launchNativeHlsThenFfmpeg(code);
        return;
      }

      if (code === 0) {
        resetRetryAttempts(id);
        if (!downloadedFilePath || !fs.existsSync(downloadedFilePath)) {
          const newest = findNewestDownload(outDir, 45000, deps.isTemporaryOrPartialFile);
          if (newest) downloadedFilePath = newest;
        }

        let statSize = 0;
        if (downloadedFilePath && fs.existsSync(downloadedFilePath)) {
          if (deps.onFileCompleted) {
            deps.onFileCompleted(id, downloadedFilePath);
          } else {
            maybeVirusScan(downloadedFilePath, !!appConfig.virusScanEnabled, text => {
              if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send('download-log', { id, text });
              }
            });
          }
          try {
            statSize = fs.statSync(downloadedFilePath).size;
          } catch {}
          deps.addDownloadToHistory({
            id,
            url: finalUrl,
            title: opts.title || path.basename(downloadedFilePath),
            fileName: path.basename(downloadedFilePath),
            filePath: downloadedFilePath,
            fileSize: statSize,
            date: Date.now(),
          });
        }
      }

      if (mainWindow && !mainWindow.isDestroyed()) {
        const { payload } = buildYtDlpDonePayload(id, code ?? 1, outDir, downloadedFilePath);
        mainWindow.webContents.send('download-done', payload);
      }
      try {
        const sendNote = (title: string, body: string) => {
          if (deps.notify) {
            deps.notify(title, body, { jobId: id });
          } else {
            new Notification({ title, body }).show();
          }
        };
        if (code === 0)
          sendNote('İndirme tamamlandı (VoltGet)', (opts.title || finalUrl).slice(0, 60));
        else sendNote('İndirme hatası', `Kod ${code} • ${finalUrl.slice(0, 40)}`);
      } catch {}
      deps.updatePowerSaveBlocker();
      deps.processPending();
    });

    proc.on('error', (e: any) => {
      if (deps.cancelledIds.has(id)) {
        deps.cancelledIds.delete(id);
        deps.activeDownloads.delete(id);
        deps.activeOpts.delete(id);
        deps.updatePowerSaveBlocker();
        deps.processPending();
        return;
      }
      deps.activeDownloads.delete(id);
      deps.activeOpts.delete(id);
      deps.updatePowerSaveBlocker();
      if (mainWindow) mainWindow.webContents.send('download-error', { id, error: String(e) });
      deps.processPending();
    });
  }

  return {
    doStartDownload,
  };
}
