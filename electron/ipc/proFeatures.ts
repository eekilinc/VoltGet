import { app, dialog, ipcMain, shell } from 'electron';
import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import { verifyFileChecksum, type ChecksumAlgorithm } from '../utils/checksum.js';
import { extractArchiveFile, findSevenZip } from '../utils/archiveExtract.js';
import {
  buildListBackupPayload,
  mergeListBackup,
  parseIdmOrTextList,
} from '../utils/listBackup.js';
import {
  testDebridAccount,
  unrestrictDebridLink,
  type DebridProvider,
} from '../downloader/debrid.js';
import { grabGallery } from '../downloader/gallery.js';
import { parseMagnetUri, parseTorrentBuffer } from '../downloader/torrent.js';
import type { RssFeedRule } from '../rss.js';

const execFileAsync = promisify(execFile);

async function probeBin(bin: string, args: string[], timeoutMs = 4000): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(bin, args, { timeout: timeoutMs, windowsHide: true });
    return String(stdout || '');
  } catch {
    return null;
  }
}

export interface ProFeaturesIpcDeps {
  getAppConfig: () => any;
  saveAppConfig: (cfg: any) => void;
  loadHistory: () => any[];
  saveHistory: (items: any[]) => void;
  loadQueue: () => any[];
  saveQueue: (items: any[]) => void;
  getDefaultDir: () => string;
  findYtDlp: () => string;
  getFfmpegPath: () => string;
  getExtensionConnectedCount: () => number;
  getExtraBinDirs: () => string[];
  rssManager: {
    getFeeds: () => RssFeedRule[];
    saveFeeds: (feeds: RssFeedRule[]) => RssFeedRule[];
    pollNow: (feedId?: string) => Promise<{ feeds: RssFeedRule[]; totalMatched: number }>;
  };
  remoteServer: {
    start: (
      port?: number
    ) => Promise<{ ok: boolean; port: number; urls: string[]; error?: string }>;
    stop: () => Promise<void>;
    getStatus: () => {
      running: boolean;
      port: number;
      token: string;
      urls: string[];
      rpcEndpoint: string;
    };
  };
}

function getLogFilePath(): string {
  const base =
    process.platform === 'win32'
      ? process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
      : path.join(os.homedir(), '.config');
  return path.join(base, 'voltget', 'voltget.log');
}

export function registerProFeaturesIpc(deps: ProFeaturesIpcDeps) {
  // 1. Checksum doğrulama (CRC32, MD5, SHA-1, SHA-256, SHA-512)
  ipcMain.handle(
    'verify-checksum',
    async (_e, payload: { filePath: string; expected: string; algorithm?: ChecksumAlgorithm }) => {
      try {
        if (!payload?.filePath) throw new Error('Dosya yolu eksik');
        return await verifyFileChecksum(
          payload.filePath,
          payload.expected || '',
          payload.algorithm
        );
      } catch (err: any) {
        return {
          ok: false,
          matched: false,
          algorithm: payload?.algorithm || 'sha256',
          expected: payload?.expected || '',
          actual: '',
          error: String(err?.message || err),
        };
      }
    }
  );

  // 2. Arşiv çıkarma (ZIP / 7z / RAR / TAR + parola listesi + opsiyonel Çöp Kutusu)
  ipcMain.handle(
    'extract-archive',
    async (_e, payload: { archivePath: string; targetDir?: string; deleteArchive?: boolean }) => {
      const cfg = deps.getAppConfig();
      const passwords = Array.isArray(cfg.archivePasswords) ? cfg.archivePasswords : [];
      return extractArchiveFile({
        archivePath: payload.archivePath,
        targetDir: payload.targetDir,
        passwords,
        deleteArchive:
          payload.deleteArchive !== undefined
            ? payload.deleteArchive
            : !!cfg.archiveDeleteAfterExtract,
        trashFile: p => shell.trashItem(p),
      });
    }
  );

  // 3. IDM (.ef2) ve düz metin link listesi içe aktarma
  ipcMain.handle('import-idm-list', async () => {
    const r = await dialog.showOpenDialog({
      title: 'IDM (.ef2) veya Link Listesi İçe Aktar',
      properties: ['openFile'],
      filters: [
        { name: 'IDM & Link Listeleri', extensions: ['ef2', 'txt'] },
        { name: 'Tüm Dosyalar', extensions: ['*'] },
      ],
    });
    if (r.canceled || !r.filePaths.length) return { canceled: true, items: [] };
    const content = fs.readFileSync(r.filePaths[0], 'utf8');
    const items = parseIdmOrTextList(content);
    return { canceled: false, filePath: r.filePaths[0], items };
  });

  // 4. Tam indirme listesi yedekleme & geri yükleme (geçmiş + kuyruk + kategoriler + site kuralları + RSS)
  ipcMain.handle('export-list-backup', async () => {
    const r = await dialog.showSaveDialog({
      title: 'VoltGet Tam Liste Yedeğini Kaydet',
      defaultPath: `voltget-backup-${new Date().toISOString().slice(0, 10)}.json`,
      filters: [{ name: 'VoltGet Yedek', extensions: ['json'] }],
    });
    if (r.canceled || !r.filePath) return { canceled: true };
    const cfg = deps.getAppConfig();
    const payload = buildListBackupPayload({
      appVersion: app.getVersion(),
      history: deps.loadHistory(),
      queue: deps.loadQueue(),
      customCategories: cfg.customCategories,
      siteRules: cfg.siteRules,
      rssFeeds: deps.rssManager.getFeeds(),
    });
    fs.writeFileSync(r.filePath, JSON.stringify(payload, null, 2), 'utf8');
    return {
      canceled: false,
      filePath: r.filePath,
      historyCount: payload.history.length,
      queueCount: payload.queue.length,
    };
  });

  ipcMain.handle('import-list-backup', async () => {
    const r = await dialog.showOpenDialog({
      title: 'VoltGet Liste Yedeğini Geri Yükle',
      properties: ['openFile'],
      filters: [{ name: 'VoltGet Yedek', extensions: ['json'] }],
    });
    if (r.canceled || !r.filePaths.length) return { canceled: true };
    const parsed = JSON.parse(fs.readFileSync(r.filePaths[0], 'utf8'));
    const merged = mergeListBackup(parsed, deps.loadHistory(), deps.loadQueue());
    deps.saveHistory(merged.history);
    deps.saveQueue(merged.queue);
    const cfg = deps.getAppConfig();
    const nextCfg = { ...cfg };
    if (Array.isArray(parsed.customCategories) && parsed.customCategories.length) {
      const names = new Set((cfg.customCategories || []).map((c: any) => c.name));
      nextCfg.customCategories = [
        ...(cfg.customCategories || []),
        ...parsed.customCategories.filter((c: any) => c?.name && !names.has(c.name)),
      ];
    }
    if (Array.isArray(parsed.siteRules) && parsed.siteRules.length) {
      const pats = new Set((cfg.siteRules || []).map((s: any) => s.pattern));
      nextCfg.siteRules = [
        ...(cfg.siteRules || []),
        ...parsed.siteRules.filter((s: any) => s?.pattern && !pats.has(s.pattern)),
      ];
    }
    deps.saveAppConfig(nextCfg);
    if (Array.isArray(parsed.rssFeeds) && parsed.rssFeeds.length) {
      const existing = deps.rssManager.getFeeds();
      const urls = new Set(existing.map(f => f.url));
      deps.rssManager.saveFeeds([
        ...existing,
        ...parsed.rssFeeds.filter((f: any) => f?.url && !urls.has(f.url)),
      ]);
    }
    return {
      canceled: false,
      addedHistory: merged.addedHistory,
      addedQueue: merged.addedQueue,
    };
  });

  // 5. Tek Tık Bağlantı & Araç Teşhisi + Log görüntüleyici (tamamen asenkron, UI dondurmaz)
  ipcMain.handle('run-diagnostics', async () => {
    const cfg = deps.getAppConfig();
    const ytdlpPath = deps.findYtDlp();
    const ffmpegPath = deps.getFfmpegPath();
    const aria2Name = process.platform === 'win32' ? 'aria2c.exe' : 'aria2c';
    const localAria2 = deps
      .getExtraBinDirs()
      .map(d => path.join(d, aria2Name))
      .find(p => fs.existsSync(p));

    const [ytVerOut, ytTargetsOut, ffOut, aria2Out, galleryOut] = await Promise.all([
      probeBin(ytdlpPath, ['--version'], 5000),
      probeBin(ytdlpPath, ['--list-impersonate-targets'], 5000),
      probeBin(ffmpegPath, ['-version'], 4000),
      localAria2 ? Promise.resolve(localAria2) : probeBin(aria2Name, ['--version'], 3000),
      probeBin('gallery-dl', ['--version'], 3000),
    ]);

    const ytdlpVersion = (ytVerOut || '').trim();
    const ytdlpImpersonate = Boolean(
      ytTargetsOut && /curl_cffi\s*$/m.test(ytTargetsOut) && !/unavailable/i.test(ytTargetsOut)
    );
    const ffmpegOk = ffOut !== null;
    const sevenZipPath = findSevenZip();
    const aria2Path = localAria2 || (aria2Out !== null ? aria2Name : '');
    const galleryDlOk = galleryOut !== null;
    const logPath = getLogFilePath();
    let logTail = '';
    try {
      if (fs.existsSync(logPath)) {
        const lines = (await fs.promises.readFile(logPath, 'utf8')).split(/\r?\n/);
        logTail = lines.slice(-120).join('\n');
      }
    } catch {}

    return {
      appVersion: app.getVersion(),
      platform: `${process.platform} ${process.arch}`,
      ytdlpPath,
      ytdlpVersion,
      ytdlpImpersonate,
      ffmpegOk,
      ffmpegPath,
      sevenZipPath: sevenZipPath || '',
      aria2Path,
      galleryDlOk,
      extensionConnected: deps.getExtensionConnectedCount() > 0,
      proxyMode: cfg.proxy?.mode || 'system',
      remoteServer: deps.remoteServer.getStatus(),
      logPath,
      logTail,
    };
  });

  ipcMain.handle('clear-diagnostics-log', async () => {
    const logPath = getLogFilePath();
    try {
      if (fs.existsSync(logPath)) fs.writeFileSync(logPath, '', 'utf8');
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: String(e?.message || e) };
    }
  });

  ipcMain.handle('open-log-folder', async () => {
    const logPath = getLogFilePath();
    try {
      if (fs.existsSync(logPath)) shell.showItemInFolder(logPath);
      else await shell.openPath(path.dirname(logPath));
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: String(e?.message || e) };
    }
  });

  // 6. Debrid (Real-Debrid / AllDebrid / Premiumize / TorBox)
  ipcMain.handle(
    'test-debrid',
    async (_e, payload: { provider: DebridProvider; apiKey: string }) => {
      return testDebridAccount(payload);
    }
  );

  ipcMain.handle('unrestrict-debrid', async (_e, payload: { url: string; password?: string }) => {
    const cfg = deps.getAppConfig();
    if (!cfg.debrid?.apiKey) return { ok: false, error: 'Debrid API anahtarı ayarlı değil' };
    return unrestrictDebridLink({
      provider: cfg.debrid.provider || 'realdebrid',
      apiKey: cfg.debrid.apiKey,
      url: payload.url,
      password: payload.password,
    });
  });

  // 7. Galeri İndirici (gallery-dl + yerleşik yüksek çözünürlük tarayıcı)
  ipcMain.handle('grab-gallery', async (_e, url: string) => {
    return grabGallery(url);
  });

  // 8. RSS / Atom Besleme Takibi
  ipcMain.handle('get-rss-feeds', async () => deps.rssManager.getFeeds());
  ipcMain.handle('save-rss-feeds', async (_e, feeds: RssFeedRule[]) =>
    deps.rssManager.saveFeeds(feeds)
  );
  ipcMain.handle('poll-rss-now', async (_e, feedId?: string) => deps.rssManager.pollNow(feedId));

  // 9. LAN Web Arayüzü + aria2 JSON-RPC Sunucusu
  ipcMain.handle('get-remote-status', async () => deps.remoteServer.getStatus());
  ipcMain.handle(
    'toggle-remote-server',
    async (_e, payload: { enabled: boolean; port?: number }) => {
      const cfg = deps.getAppConfig();
      const port = payload.port || cfg.remoteServer?.port || 6800;
      if (payload.enabled) {
        const res = await deps.remoteServer.start(port);
        if (res.ok) {
          deps.saveAppConfig({ ...cfg, remoteServer: { enabled: true, port: res.port } });
        }
        return { ...deps.remoteServer.getStatus(), error: res.error };
      } else {
        await deps.remoteServer.stop();
        deps.saveAppConfig({ ...cfg, remoteServer: { enabled: false, port } });
        return deps.remoteServer.getStatus();
      }
    }
  );

  // 10. BitTorrent / Magnet inceleme
  ipcMain.handle('inspect-torrent', async (_e, source: string) => {
    try {
      const aria2Name = process.platform === 'win32' ? 'aria2c.exe' : 'aria2c';
      const hasLocalAria2 = deps
        .getExtraBinDirs()
        .some(d => fs.existsSync(path.join(d, aria2Name)));
      const aria2Installed =
        hasLocalAria2 || (await probeBin(aria2Name, ['--version'], 2500)) !== null;
      if (/^magnet:\?/i.test(source.trim())) {
        const m = parseMagnetUri(source);
        return {
          ok: true,
          kind: 'magnet',
          name: m.name,
          infoHash: m.infoHash,
          trackers: m.trackers,
          files: [],
          aria2Installed,
        };
      }
      let buf: Buffer;
      if (/^https?:\/\//i.test(source.trim())) {
        const r = await fetch(source.trim());
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        buf = Buffer.from(await r.arrayBuffer());
      } else {
        buf = fs.readFileSync(source);
      }
      const meta = parseTorrentBuffer(buf);
      return {
        ok: true,
        kind: 'torrent',
        ...meta,
        aria2Installed,
      };
    } catch (e: any) {
      return { ok: false, error: String(e?.message || e) };
    }
  });

  ipcMain.handle('select-torrent-file', async () => {
    const res = await dialog.showOpenDialog({
      title: '.torrent Dosyası Seç',
      properties: ['openFile'],
      filters: [{ name: 'Torrent Dosyaları', extensions: ['torrent'] }],
    });
    if (res.canceled || !res.filePaths[0]) return null;
    return res.filePaths[0];
  });
}
