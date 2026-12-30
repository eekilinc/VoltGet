import { ChildProcess, execSync, spawn } from 'child_process';
import { app, BrowserWindow, ipcMain, net, shell, Tray } from 'electron';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  parseInfo as parseInfoMod,
  resolveAnalyzeUrl,
  tryDirectFileEarlyReturn,
  tryHlsEarlyReturn,
} from './analyze.js';
import { registerNativeMessagingHost, syncNativeHostToken } from './app/extensionInstaller.js';
import { isFullscreenAppActive } from './app/fullscreenDnd.js';
import { createMiniWindowController } from './app/miniWindow.js';
import { createNotificationHelper } from './app/notifications.js';
import { createTrayController } from './app/tray.js';
import { createDialogWindowFactory, createMainWindowFactory } from './app/windows.js';
import { parseCliArgs } from './cli.js';
import { categorizeFile } from './categories.js';
import type { AppConfig } from './config/schema.js';
import {
  AppConfigSchema,
  mergeWithDefaults,
  defaultConfig as zodDefaultConfig,
} from './config/schema.js';
import { createConflictManager } from './conflicts.js';
import { isKnownFileHosterUrl, unrestrictDebridLink } from './downloader/debrid.js';
import {
  HttpDownloadController,
  runMultiPartHttpDownload as runMultiPartHttpDownloadMod,
} from './downloader/http.js';
import { createDownloadOrchestrator } from './downloader/orchestrator.js';
import { cancelScheduledRetry, getRetryPolicyFrom } from './downloader/retry.js';
import {
  findAria2c,
  isTorrentOrMagnet,
  parseMagnetUri,
  startAria2TorrentDownload,
} from './downloader/torrent.js';
import { registerAnalyzeIpc } from './ipc/analyze.js';
import { registerDialogIpc } from './ipc/dialog.js';
import { registerExtensionIpc } from './ipc/extension.js';
import { registerFileIpc } from './ipc/files.js';
import { registerMiscIpc } from './ipc/misc.js';
import { registerProFeaturesIpc } from './ipc/proFeatures.js';
import { registerQueueIpc } from './ipc/queue.js';
import { registerToolsIpc } from './ipc/tools.js';
import { registerZipIpc } from './ipc/zip.js';
import { createClipboardWatcher } from './lifecycle.js';
import log from './log/logger.js';
import {
  checkPostDownloadAction as checkPostActionUtil,
  updatePowerSaveBlocker as updatePowerUtil,
} from './power.js';
import { applyProxyEnv, applySessionProxy, getProxyAgent } from './proxy.js';
import { createRssManager } from './rss.js';
import { createScheduler } from './scheduler.js';
import { getExtensionToken } from './security/extensionAuth.js';
import { redactSecrets } from './security/secrets.js';
import { createRemoteServer } from './server/remoteServer.js';
import { createSniffHandler } from './server/sniffHandler.js';
import { createSniffServer } from './server/sniffServer.js';
import { createVideoLookupService } from './server/videoLookup.js';
import { SniffDeduper } from './sniff.js';
import {
  addDownloadToHistory as addHistoryUtil,
  flushQueue,
  loadConfig as loadConfigUtil,
  loadHistory as loadHistoryUtil,
  loadQueue as loadQueueUtil,
  recoverInterruptedQueue,
  removeDownloadFromHistory as removeHistoryUtil,
  saveConfig as saveConfigUtil,
  saveHistory as saveHistoryUtil,
  saveQueue as saveQueueUtil,
  syncHistoryFromQueue as syncHistoryUtil,
} from './store.js';
import { extractArchiveFile, isExtractableArchive } from './utils/archiveExtract.js';
import { checkForUpdates, quitAndInstallUpdate, setupAutoUpdater } from './updater.js';
import {
  ensureBinDirOnPath,
  isValidExecutable as isValidExeUtil,
  parseYtDlpJson as parseYtDlpJsonUtil,
  resolveFfmpegPath as resolveFfmpegUtil,
  resolveYtDlpPath as resolveYtDlpUtil,
} from './utils/binaries.js';
import {
  ensureDir as ensureDirUtil,
  isTemporaryOrPartialFile as isTempUtil,
  scanDownloadedFiles as scanFilesUtil,
} from './utils/files.js';
import {
  isPlayerOrEmbedUrl as isEmbedUtil,
  isStreamUrl as isStreamUtil,
  normalizeToMasterPlaylist as normalizePlaylistUtil,
} from './utils/playlist.js';
import {
  getDefaultDownloadDir as getDefaultDirUtil,
  getAppIconPath as getIconUtil,
  getSiteFolder as getSiteFolderUtil,
} from './utils/sites.js';
import { maybeVirusScan } from './virusscan.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const isDev = !app.isPackaged && process.env.ELECTRON_IS_DEV !== '0';
let mainWindow: BrowserWindow | null = null;
let downloadDialogWindow: BrowserWindow | null = null;
let lastDownloadDialogData: any = null;

function getAppIconPath(): string | undefined {
  return getIconUtil({ cwd: process.cwd(), dirname: __dirname });
}

function normalizeToMasterPlaylist(url: string): string {
  return normalizePlaylistUtil(url);
}

const createDownloadDialogWindow = createDialogWindowFactory({
  getDialogWindow: () => downloadDialogWindow,
  setDialogWindow: (w: any) => {
    downloadDialogWindow = w;
  },
  getLastData: () => lastDownloadDialogData,
  setLastData: (d: any) => {
    lastDownloadDialogData = d;
  },
  getAppIconPath,
  normalizeToMasterPlaylist,
  isDev,
  dirname: __dirname,
});

registerAnalyzeIpc({ normalizeToMasterPlaylist, analyzeUrl });
registerDialogIpc({
  getData: () => lastDownloadDialogData,
  getDialogWindow: () => downloadDialogWindow,
});
const activeDownloads = new Map<string, HttpDownloadController>();
const activeOpts = new Map<string, any>();
const pendingQueue: Array<{ id: string; opts: any }> = [];
const pausedDownloads = new Map<string, any>();
const pausingIds = new Set<string>();
const cancelledIds = new Set<string>();

const scheduler = createScheduler({
  startQueue: () => {
    try {
      const ids = [...pausedDownloads.keys()];
      for (const pid of ids) {
        if (activeDownloads.size >= appConfig.concurrent) break;
        const popts = pausedDownloads.get(pid);
        if (!popts) continue;
        pausedDownloads.delete(pid);
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('download-started', {
            id: pid,
            opts: { ...popts, title: popts.filename || popts.title },
            outDir: popts.outDir,
          });
        }
        if (popts.isHttp) {
          void runMultiPartHttpDownload(pid, popts, popts.outDir, popts.outPath, popts.filename);
        } else {
          void doStartDownload(pid, popts).catch(e =>
            log.error('[VoltGet] scheduler start failed', { error: String(e) })
          );
        }
      }
      processPending();
      showAppNotification('VoltGet Zamanlayıcı', 'Kuyruk başlatıldı');
    } catch {}
  },
  stopQueue: () => {
    try {
      for (const [sid, proc] of activeDownloads.entries()) {
        const sopts = activeOpts.get(sid);
        if (sopts) pausedDownloads.set(sid, sopts);
        pausingIds.add(sid);
        try {
          cancelScheduledRetry(sid);
        } catch {}
        try {
          if (typeof proc.pause === 'function') proc.pause();
          else proc.kill();
        } catch {}
        activeDownloads.delete(sid);
        activeOpts.delete(sid);
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('download-paused', { id: sid });
        }
      }
      updatePowerSaveBlocker();
      processPending();
      showAppNotification('VoltGet Zamanlayıcı', 'Kuyruk durduruldu');
    } catch {}
  },
  log: text => log.info(text),
});

function isValidExecutable(p: string): boolean {
  return isValidExeUtil(p);
}

function resolveYtDlpPath(): string {
  return resolveYtDlpUtil({ dirname: __dirname });
}

let ytDlpPath = resolveYtDlpPath();
ensureBinDirOnPath(ytDlpPath);

function resolveFfmpegPath(): string {
  return resolveFfmpegUtil({ dirname: __dirname });
}
const ffmpegPath = resolveFfmpegPath();
ensureBinDirOnPath(ffmpegPath);
let cachedFfmpegOk: boolean | null = null;
function isFfmpegOk(): boolean {
  if (cachedFfmpegOk !== null) return cachedFfmpegOk;
  try {
    execSync(`"${ffmpegPath}" -version`, { stdio: 'ignore', windowsHide: true });
    cachedFfmpegOk = true;
  } catch {
    cachedFfmpegOk = false;
  }
  return cachedFfmpegOk;
}
function loadConfig(): AppConfig {
  const raw = loadConfigUtil();
  const validated = mergeWithDefaults(raw);
  return validated as unknown as AppConfig;
}
function saveConfig(c: AppConfig) {
  const validated = AppConfigSchema.safeParse(c);
  if (!validated.success) {
    log.error('[VoltGet] Invalid config', { message: validated.error.message });
    return;
  }
  saveConfigUtil(validated.data);
}
let appConfig = { ...zodDefaultConfig } as AppConfig;

const conflictManager = createConflictManager({
  send: (channel: string, data: any) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, data);
  },
  getPolicy: () => appConfig.fileConflictAction || 'rename',
  onRememberChoice: (decision: any) => {
    appConfig = { ...appConfig, fileConflictAction: decision };
    saveConfig(appConfig);
  },
});

ipcMain.handle(
  'resolve-file-conflict',
  async (_e, payload: { conflictId: string; decision: string; remember?: boolean }) => {
    return conflictManager.resolveConflictDecision(
      payload?.conflictId,
      (payload?.decision as any) || 'rename',
      !!payload?.remember
    );
  }
);

function getDefaultDownloadDir() {
  try {
    const c = loadConfig();
    if (
      c.customOutDir &&
      !c.customOutDir.toLowerCase().endsWith('flexplorer') &&
      fs.existsSync(c.customOutDir)
    ) {
      return c.customOutDir;
    }
  } catch {}
  return getDefaultDirUtil(appConfig.customOutDir);
}
function ensureDir(dir: string) {
  return ensureDirUtil(dir);
}
function getSiteFolder(base: string, url: string, filename?: string) {
  return getSiteFolderUtil(
    base,
    url,
    { siteFolders: appConfig.siteFolders, categoryFolders: appConfig.categoryFolders },
    filename
  );
}

function updatePowerSaveBlocker() {
  return updatePowerUtil(activeDownloads.size, () => checkPostDownloadAction());
}

function checkPostDownloadAction() {
  return checkPostActionUtil(
    activeDownloads.size,
    pendingQueue.length + pausedDownloads.size,
    appConfig.postDownloadAction || 'none',
    (title, body) => showAppNotification(title, body)
  );
}
function saveQueue(jobs: Array<{ id: string; opts: any }>) {
  return saveQueueUtil(jobs);
}
function loadQueue(): Array<{ id: string; opts: any }> {
  return loadQueueUtil();
}

interface DownloadHistoryItem {
  id: string;
  url: string;
  title: string;
  fileName: string;
  filePath: string;
  fileSize: number;
  date: number;
  category: 'video' | 'audio' | 'document' | 'archive' | 'installer' | 'other';
}

function loadHistory(): DownloadHistoryItem[] {
  return loadHistoryUtil() as unknown as DownloadHistoryItem[];
}

function addDownloadToHistory(
  item: Partial<DownloadHistoryItem> & { id: string; filePath: string }
) {
  return addHistoryUtil(item);
}

function removeDownloadFromHistory(idOrPath: string) {
  return removeHistoryUtil(idOrPath);
}

function syncHistoryFromQueue() {
  return syncHistoryUtil();
}

let tray: Tray | null = null;
let isQuitting = false;

const createTray = createTrayController({
  getTray: () => tray,
  setTray: (t: Tray) => {
    tray = t;
  },
  getMainWindow: () => mainWindow,
  getAppIconPath,
  getConfig: () => appConfig,
  saveConfig: (c: any) => {
    appConfig = c;
    saveConfig(c);
  },
  getIsQuitting: () => isQuitting,
  setIsQuitting: (v: boolean) => {
    isQuitting = v;
  },
  onToggleMiniMode: () => {
    const visible = miniWindow.toggle();
    appConfig = { ...appConfig, miniModeEnabled: visible };
    saveConfig(appConfig);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('config-changed', appConfig);
    }
    return visible;
  },
  isMiniModeVisible: () => miniWindow.isVisible(),
});

const createWindow = createMainWindowFactory({
  getMainWindow: () => mainWindow,
  setMainWindow: (w: any) => {
    mainWindow = w;
  },
  getAppIconPath,
  getConfig: () => appConfig,
  getIsQuitting: () => isQuitting,
  broadcastExtensionStatus,
  isDev,
  dirname: __dirname,
});

const notificationHelper = createNotificationHelper({
  getMainWindow: () => mainWindow,
  getAppIconPath,
  createWindow,
});

const miniWindow = createMiniWindowController({
  onOpenMain: () => notificationHelper.focusMainWindow({ switchToDownloads: true }),
  onClosed: () => {
    appConfig = { ...appConfig, miniModeEnabled: false };
    saveConfig(appConfig);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('config-changed', appConfig);
    }
  },
});

const miniProgressMap = new Map<string, { percent: number; speed: string; title: string }>();
function syncMiniWindowState() {
  if (!miniWindow.isVisible()) return;
  const activeCount = activeDownloads.size;
  if (activeCount === 0) {
    miniProgressMap.clear();
    miniWindow.update({ activeCount: 0, percent: 0, speed: '', title: '' });
    return;
  }
  let sumPercent = 0;
  let lastSpeed = '';
  let lastTitle = '';
  for (const id of activeDownloads.keys()) {
    const p = miniProgressMap.get(id);
    if (p) {
      sumPercent += p.percent;
      if (p.speed) lastSpeed = p.speed;
      if (p.title) lastTitle = p.title;
    } else {
      const o = activeOpts.get(id);
      if (o?.title) lastTitle = o.title;
    }
  }
  miniWindow.update({
    activeCount,
    percent: sumPercent / activeCount,
    speed: lastSpeed,
    title: lastTitle || `${activeCount} indirme`,
  });
}

function showAppNotification(title: string, body: string, opts?: { jobId?: string }) {
  if (appConfig.fullscreenDnd) {
    void isFullscreenAppActive().then(dnd => {
      if (!dnd) notificationHelper.showNotification(title, body, opts);
    });
    return;
  }
  return notificationHelper.showNotification(title, body, opts);
}

const videoLookupService = createVideoLookupService({
  analyzeUrl: (u: string) => analyzeUrl(u),
});

const sniffController = createSniffServer({
  getToken: getExtensionToken,
  handleIncomingSniff: (data: any) => handleIncomingSniff(data),
  handleVideoLookup: async (data: any) => {
    return videoLookupService.lookup(data.url);
  },
  handleQuickDownload: async (data: any) => {
    // Kullanıcı "İndirme başlamadan önce kayıt penceresini göster" ayarını açık tuttuysa
    // doğrudan varsayılan klasöre indirmek yerine seçili kalite/ayarlarla kayıt penceresini aç!
    if (appConfig.showStartDownloadDialog !== false && !data.skipDialog) {
      createDownloadDialogWindow({
        ...data,
        url: data.url,
        rawUrl: data.rawUrl || data.url,
        pageUrl: data.pageUrl || data.url,
        selectedFormatId: data.formatId,
        userInitiated: true,
        showDialog: true,
      });
      return { id: 'dialog', openedDialog: true };
    }

    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const opts = {
      url: data.url,
      rawUrl: data.rawUrl || data.url,
      pageUrl: data.pageUrl,
      referer: data.referer || undefined,
      origin: data.origin || undefined,
      userAgent: data.userAgent || undefined,
      title: data.title || undefined,
      filename: data.filename || undefined,
      cookie: data.cookie || undefined,
      formatId: data.formatId,
      asAudio: data.asAudio,
      isAudioOnly: data.isAudioOnly,
      subtitleLang: data.subtitleLang,
      embedSubtitles: data.embedSubtitles,
      subtitleOnly: data.subtitleOnly,
      audioLang: data.audioLang,
      container: data.container,
      clipStart: data.clipStart,
      clipEnd: data.clipEnd,
      embedThumbnail: data.embedThumbnail,
      allowPlaylist: data.allowPlaylist,
      isLive: data.isLive,
      outDir: getDefaultDownloadDir(),
    };
    if (!canStart()) {
      pendingQueue.push({ id, opts });
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('download-queued', {
          id,
          opts,
          position: pendingQueue.length,
        });
      }
      return { id, queued: true, position: pendingQueue.length };
    }
    void doStartDownload(id, opts).catch(e =>
      log.error('[VoltGet] quick download failed', { error: String(e) })
    );
    return { id, started: true };
  },
  handleGrabPage: data => {
    notificationHelper.focusMainWindow({ switchToDownloads: true });
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('open-link-grabber', data);
    }
  },
  getMainWindow: () => mainWindow,
  onFocusApp: () => notificationHelper.focusMainWindow({ switchToDownloads: true }),
});
function getExtensionConnectedCount(): number {
  return sniffController.getExtensionConnectedCount();
}
function broadcastExtensionStatus() {
  return sniffController.broadcastExtensionStatus();
}
function startSniffServer() {
  return sniffController.startSniffServer();
}
function getSniffServer() {
  return sniffController.getServer();
}
function getWss() {
  return sniffController.getWss();
}

function isStreamUrl(url: string): boolean {
  return isStreamUtil(url);
}

function isPlayerOrEmbedUrl(url: string): boolean {
  return isEmbedUtil(url);
}

const recentStreamsByPage = new Map<string, string>();
const sniffDeduper = new SniffDeduper();

const sniffHandler = createSniffHandler({
  getMainWindow: () => mainWindow,
  getWss: () => getWss(),
  sniffDeduper,
  recentStreamsByPage,
  createDownloadDialogWindow,
  getDownloadDialogWindow: () => downloadDialogWindow,
  setLastDownloadDialogData: (d: any) => {
    lastDownloadDialogData = d;
  },
  analyzeUrl,
  isFullscreenDndActive: async () => {
    if (!appConfig.fullscreenDnd) return false;
    return isFullscreenAppActive();
  },
  shouldShowStartDialog: () => appConfig.showStartDownloadDialog !== false,
  onSilentEnqueue: async (data: any) => {
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const opts = {
      url: data.url,
      rawUrl: data.rawUrl || data.url,
      pageUrl: data.pageUrl,
      referer: data.referer || undefined,
      origin: data.origin || undefined,
      userAgent: data.userAgent || undefined,
      type: data.type || undefined,
      title: data.title || data.filename,
      filename: data.filename,
      cookie: data.cookie,
      asAudio: data.asAudio,
      formatId: data.formatId,
      isHttp: !!data.isGenericDownload,
      outDir: getDefaultDownloadDir(),
    };
    if (!canStart()) {
      pendingQueue.push({ id, opts });
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('download-queued', { id, opts, position: pendingQueue.length });
      }
    } else {
      void doStartDownload(id, opts).catch(e =>
        log.error('[VoltGet] DND silent download failed', { error: String(e) })
      );
    }
  },
});

async function handleIncomingSniff(data: any) {
  return sniffHandler.handleIncomingSniff(data);
}

app.setName('VoltGet');
if (process.platform === 'win32') {
  app.setAppUserModelId('com.voltget.app');
}
try {
  if (app.isPackaged) {
    app.setAsDefaultProtocolClient('voltget');
  }
} catch {}

const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  log.info('[VoltGet] Another instance is already running. Focusing existing window...');
  app.quit();
} else {
  const enqueueCliDownload = (argv: string[]) => {
    const cmd = parseCliArgs(argv);
    if (!cmd) return;
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const opts = {
      url: cmd.url,
      outDir: cmd.outDir || getDefaultDownloadDir(),
      filename: cmd.filename,
      expectedHash: cmd.expectedHash,
      referer: cmd.referer,
      title: cmd.filename || cmd.url.split('/').pop()?.split('?')[0] || 'CLI İndirme',
    };
    if (!canStart()) {
      pendingQueue.push({ id, opts });
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('download-queued', {
          id,
          opts,
          position: pendingQueue.length,
        });
      }
    } else {
      void doStartDownload(id, opts).catch(e =>
        log.error('[VoltGet] CLI download failed', { error: String(e) })
      );
    }
  };

  app.on('second-instance', (_event, argv) => {
    notificationHelper.focusMainWindow({ switchToDownloads: true });
    enqueueCliDownload(argv);
  });

  const clipboardWatcher = createClipboardWatcher({
    getEnabled: () => appConfig.clipboardWatcher,
    onUrl: url => {
      if (mainWindow && !mainWindow.isDestroyed())
        mainWindow.webContents.send('clipboard-url-detected', { url });
    },
  });
  function startClipboardWatcher() {
    clipboardWatcher.start();
  }

  app.whenReady().then(() => {
    appConfig = loadConfig();
    // Migrate existing plaintext credentials only after OS encryption is available.
    saveConfig(appConfig);
    ensureDir(getDefaultDownloadDir());
    try {
      const recovered = recoverInterruptedQueue();
      for (const job of recovered) {
        if (job?.status === 'paused' && job?.id && job?.opts && !pausedDownloads.has(job.id)) {
          pausedDownloads.set(job.id, job.opts);
        }
      }
      if (recovered.length)
        log.info(`[VoltGet] Queue recovered: ${recovered.length} jobs (interrupted -> paused)`);
    } catch (e) {
      log.error('[VoltGet] Queue recovery failed', { error: e });
    }
    try {
      app.setLoginItemSettings({
        openAtLogin: !!appConfig.openAtLogin,
        openAsHidden: !!appConfig.startMinimized,
        path: process.execPath,
        args: appConfig.startMinimized ? ['--hidden'] : [],
      });
    } catch {}
    startSniffServer();
    try {
      const token = getExtensionToken();
      syncNativeHostToken(app.getPath('userData'), token);
      // Tüm kurulu Chromium tarayıcıları (sabit eklenti ID'siyle) ve Firefox için Native Messaging'i sessizce kaydet
      const nmRes = registerNativeMessagingHost({
        userDataDir: app.getPath('userData'),
        appExePath: process.execPath,
        nmHostJsPath: path.join(__dirname, 'nm_host.js'),
        token,
      });
      if (nmRes.success && nmRes.registeredBrowsers.length > 0) {
        log.info('[VoltGet] Native Messaging auto-registered', {
          browsers: nmRes.registeredBrowsers.join(', '),
        });
      }
    } catch {}

    // Register IPC handlers before creating window
    registerMiscIpc({
      loadConfig,
      saveConfig,
      getConfigRef: () => appConfig,
      setConfigRef: (c: any) => {
        appConfig = c;
      },
      ensureDir,
      getDefaultDir: getDefaultDownloadDir,
      getAppIconPath,
      activeDownloads,
      activeOpts,
      pendingQueue,
      pausedDownloads,
      pausingIds,
      canStart,
      processPending,
      doStartDownload,
      runMultiPart: runMultiPartHttpDownload,
      getSiteFolder,
      normalizeToMasterPlaylist,
      updatePowerSaveBlocker,
      loadQueue,
      saveQueue,
      getMainWindow: () => mainWindow,
      onSchedulerChanged: () => {
        try {
          scheduler.reschedule(appConfig.scheduler || ({ enabled: false } as any));
        } catch {}
      },
    });

    try {
      applyProxyEnv(appConfig.proxy as any);
    } catch {}
    try {
      applySessionProxy(appConfig.proxy as any);
    } catch {}
    try {
      scheduler.reschedule(appConfig.scheduler || ({ enabled: false } as any));
    } catch {}
    try {
      setupAutoUpdater({
        onAvailable: info => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('update-available', info);
          }
        },
        onProgress: progress => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('update-progress', progress);
          }
        },
        onNotAvailable: info => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('update-not-available', info);
          }
        },
        onError: message => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('update-error', { message });
          }
        },
        onDownloaded: info => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('update-downloaded', info);
          }
          showAppNotification(
            'VoltGet Güncellemesi Hazır',
            `v${info.version} indirildi. Kurmak için uygulamayı yeniden başlatın.`
          );
        },
      });
      if (app.isPackaged && appConfig.appAutoUpdate !== false) {
        setTimeout(() => {
          if (net.isOnline()) {
            void checkForUpdates(false);
          } else {
            log.info('[Updater] Çevrimdışı ortam — açılış güncelleme kontrolü atlandı');
          }
        }, 4000);
      }
    } catch {}

    ipcMain.handle('check-for-updates', async () => checkForUpdates(true));
    ipcMain.handle('quit-and-install', async () => {
      // KRİTİK: before-quit event.preventDefault() yapıp NSIS kurulumunu iptal etmesin diye kuyruğu önce kaydet!
      isQuitting = true;
      try {
        await flushQueue();
      } catch {}
      queueFlushedForQuit = true;
      try {
        miniWindow.hide();
      } catch {}
      try {
        getWss()?.close();
        getSniffServer()?.close();
      } catch {}
      setImmediate(() => quitAndInstallUpdate());
      return true;
    });
    ipcMain.handle('toggle-mini-mode', async (_e, force?: boolean) => {
      const visible = miniWindow.toggle(force);
      appConfig = { ...appConfig, miniModeEnabled: visible };
      saveConfig(appConfig);
      syncMiniWindowState();
      return { visible };
    });
    ipcMain.handle('get-mini-mode-state', async () => ({
      visible: miniWindow.isVisible(),
    }));

    createWindow();
    createTray();
    if (appConfig.miniModeEnabled) {
      miniWindow.show();
      syncMiniWindowState();
    }
    setInterval(syncMiniWindowState, 700);
    startClipboardWatcher();
    rssManager.start();
    if (appConfig.remoteServer?.enabled) {
      void remoteServer.start(appConfig.remoteServer.port || 6800);
    }
    setTimeout(() => enqueueCliDownload(process.argv), 1200);
  });

  app.on('window-all-closed', () => {
    if (!appConfig.closeToTray) {
      try {
        getWss()?.close();
        getSniffServer()?.close();
      } catch {}
      if (process.platform !== 'darwin') app.quit();
    }
  });
  let queueFlushedForQuit = false;
  app.on('before-quit', event => {
    isQuitting = true;
    rssManager.stop();
    void remoteServer.stop();
    if (!queueFlushedForQuit) {
      event.preventDefault();
      void flushQueue()
        .then(() => {
          queueFlushedForQuit = true;
          app.quit();
        })
        .catch(error => {
          isQuitting = false;
          log.error('[VoltGet] Queue could not be saved before quit', { error });
          showAppNotification(
            'VoltGet',
            'Kuyruk kaydedilemedi. Disk erişimini kontrol edip yeniden deneyin.'
          );
        });
      return;
    }
    try {
      getWss()?.close();
      getSniffServer()?.close();
    } catch {}
  });
}

function findYtDlp(): string {
  if (isValidExecutable(ytDlpPath)) return ytDlpPath;
  const refreshed = resolveYtDlpPath();
  if (isValidExecutable(refreshed)) {
    ytDlpPath = refreshed;
    return refreshed;
  }
  return 'yt-dlp';
}
function parseYtDlpJson(out: string): any {
  return parseYtDlpJsonUtil(out);
}

// Standalone analiz fonksiyonu (IPC handler ve sniff server içinden çağrılabilir)
async function analyzeUrl(url: string): Promise<any> {
  let normUrl = normalizeToMasterPlaylist(url);
  normUrl = resolveAnalyzeUrl(
    normUrl,
    sniffDeduper,
    recentStreamsByPage,
    isPlayerOrEmbedUrl,
    isStreamUrl
  );

  const hls = tryHlsEarlyReturn(normUrl);
  if (hls) return hls;

  // Debrid (AllDebrid / Real-Debrid / Premiumize / TorBox): Turbobit, Rapidgator, 1fichier vb. hoster linklerini analiz aşamasında hemen çöz!
  const isYouTube = /youtube\.com|youtu\.be/i.test(normUrl);
  const isSocial =
    /tiktok\.com|instagram\.com|twitter\.com|x\.com|facebook\.com|reddit\.com|vimeo\.com|twitch\.tv/i.test(
      normUrl
    );
  if (
    !isYouTube &&
    !isSocial &&
    appConfig.debrid?.enabled &&
    appConfig.debrid?.apiKey &&
    isKnownFileHosterUrl(normUrl)
  ) {
    const provider = appConfig.debrid.provider || 'realdebrid';
    const unlocked = await unrestrictDebridLink({
      provider,
      apiKey: appConfig.debrid.apiKey,
      url: normUrl,
    });
    if (unlocked.ok && unlocked.url) {
      log.info('[VoltGet] analyzeUrl unlocked via Debrid', {
        provider,
        host: unlocked.host,
        filename: unlocked.filename,
      });
      const fname = unlocked.filename || normUrl.split('/').pop()?.split('?')[0] || 'Dosya';
      const ext = fname.includes('.') ? fname.split('.').pop() || 'bin' : 'bin';
      return {
        title: fname,
        thumbnail: '',
        duration: 0,
        uploader: `${provider.toUpperCase()} (${unlocked.host || 'Debrid'})`,
        extractor: provider,
        debridUrl: unlocked.url,
        debridProvider: provider,
        formats: [
          {
            id: 'debrid-direct',
            ext,
            resolution: `⚡ ${provider.toUpperCase()} Doğrudan İndirme`,
            height: 0,
            filesize: unlocked.fileSize || 0,
            tbr: 0,
            note: 'Çok parçalı yüksek hız',
            isAudioOnly: false,
          },
        ],
      };
    }
    log.warn('[VoltGet] analyzeUrl Debrid unlock failed for file hoster', {
      provider,
      url: redactSecrets(normUrl),
      error: unlocked.error,
    });
    throw new Error(`${provider.toUpperCase()} çözülemedi: ${unlocked.error || 'Bilinmeyen hata'}`);
  }

  const direct = tryDirectFileEarlyReturn(normUrl);
  if (direct) return direct;

  const ytdlp = findYtDlp();
  const runAnalyzeOnce = (impersonate: boolean): Promise<any> => {
    const args = [
      '--dump-json',
      '--no-playlist',
      '--js-runtimes',
      'node',
      '--remote-components',
      'ejs:github',
      '--no-warnings',
    ];
    if (impersonate) {
      args.push('--impersonate', 'chrome', '--extractor-args', 'generic:impersonate');
    } else if (!isYouTube) {
      args.push(
        '--add-header',
        'User-Agent:Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36'
      );
    }
    args.push(normUrl);
    return new Promise((resolve, reject) => {
      let proc: ChildProcess;
      try {
        proc = spawn(ytdlp, args, { shell: false, windowsHide: true });
      } catch (e: any) {
        log.warn('[VoltGet] analyzeUrl primary spawn failed, trying fallback', {
          message: e.message,
        });
        proc = spawn('yt-dlp', args, { shell: false, windowsHide: true });
      }
      let out = '',
        err = '';
      proc.stdout?.on('data', (d: Buffer) => (out += d.toString('utf-8')));
      proc.stderr?.on('data', (d: Buffer) => (err += d.toString('utf-8')));
      proc.on('close', code => {
        if (code === 0) {
          try {
            resolve(parseInfoMod(parseYtDlpJson(out)));
          } catch (e: any) {
            reject(
              `JSON parse hatası: ${e.message}\nÇıktı: ${out.slice(0, 800)}\nHata: ${err.slice(0, 800)}`
            );
          }
        } else {
          reject(redactSecrets(err.slice(0, 1500) || `yt-dlp çıkış kodu ${code}`));
        }
      });
      proc.on('error', (e: any) => reject(`yt-dlp çalıştırılamadı: ${e.message}\nYol: ${ytdlp}`));
    });
  };

  try {
    return await runAnalyzeOnce(false);
  } catch (firstErr: any) {
    let finalErr: unknown = firstErr;
    const errText = String(firstErr || '');
    if (
      !isYouTube &&
      /impersonat|cloudflare|HTTP Error 403|403:\s*Forbidden|bot check/i.test(errText)
    ) {
      try {
        return await runAnalyzeOnce(true);
      } catch (impErr) {
        finalErr = impErr;
      }
    }
    // Bilinmeyen dosya barındırıcı (AllDebrid'in 80+ hostundan biri) yt-dlp'de başarısız olduysa Debrid ile çözmeyi dene!
    if (!isYouTube && !isSocial && appConfig.debrid?.enabled && appConfig.debrid?.apiKey) {
      const provider = appConfig.debrid.provider || 'realdebrid';
      const unlocked = await unrestrictDebridLink({
        provider,
        apiKey: appConfig.debrid.apiKey,
        url: normUrl,
      }).catch(() => null);
      if (unlocked?.ok && unlocked.url) {
        const fname = unlocked.filename || normUrl.split('/').pop()?.split('?')[0] || 'Dosya';
        const ext = fname.includes('.') ? fname.split('.').pop() || 'bin' : 'bin';
        return {
          title: fname,
          thumbnail: '',
          duration: 0,
          uploader: `${provider.toUpperCase()} (${unlocked.host || 'Debrid'})`,
          extractor: provider,
          debridUrl: unlocked.url,
          debridProvider: provider,
          formats: [
            {
              id: 'debrid-direct',
              ext,
              resolution: `⚡ ${provider.toUpperCase()} Doğrudan İndirme`,
              height: 0,
              filesize: unlocked.fileSize || 0,
              tbr: 0,
              note: 'Çok parçalı yüksek hız',
              isAudioOnly: false,
            },
          ],
        };
      }
    }
    throw finalErr;
  }
}

// queue helpers
function canStart() {
  return activeDownloads.size < appConfig.concurrent;
}
function processPending() {
  if (!canStart() || pendingQueue.length === 0) return;
  const next = pendingQueue.shift()!;
  void doStartDownload(next.id, next.opts).catch(e =>
    log.error('[VoltGet] start failed', { error: String(e) })
  );
}

function handleFileCompleted(jobId: string, fp: string) {
  if (!fp || !fs.existsSync(fp)) return;
  maybeVirusScan(fp, !!appConfig.virusScanEnabled, text => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('download-log', { id: jobId, text });
    }
  });
  if (appConfig.autoExtractArchives && isExtractableArchive(fp)) {
    void extractArchiveFile({
      archivePath: fp,
      passwords: appConfig.archivePasswords || [],
      deleteArchive: !!appConfig.archiveDeleteAfterExtract,
      trashFile: p => shell.trashItem(p),
    }).then(res => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('download-log', {
          id: jobId,
          text: res.ok
            ? `📦 Arşiv otomatik çıkarıldı (${res.toolUsed}): ${res.extractedDir}`
            : `⚠️ Arşiv otomatik çıkarılamadı: ${res.error}`,
        });
      }
    });
  }
}

function sendDownloadEvent(channel: string, data: any) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, data);
  }
  if (
    downloadDialogWindow &&
    !downloadDialogWindow.isDestroyed() &&
    channel !== 'switch-to-download-tab'
  ) {
    downloadDialogWindow.webContents.send(channel, data);
  }
}

const orchestrator = createDownloadOrchestrator({
  getAppConfig: () => appConfig,
  getMainWindow: () => mainWindow,
  getDialogWindow: () => downloadDialogWindow,
  activeDownloads,
  activeOpts,
  pendingQueue,
  pausedDownloads,
  pausingIds,
  cancelledIds,
  sniffDeduper,
  recentStreamsByPage,
  resolveConflictPath: (p: string) => conflictManager.resolveConflictPath(p),
  getDefaultDir: getDefaultDownloadDir,
  getSiteFolder,
  ensureDir,
  updatePowerSaveBlocker,
  processPending,
  addDownloadToHistory,
  runMultiPartHttpDownload,
  findYtDlp,
  getFfmpegPath: () => ffmpegPath,
  isFfmpegOk,
  isTemporaryOrPartialFile,
  onFileCompleted: handleFileCompleted,
  notify: (title: string, body: string, opts?: { jobId?: string }) => {
    showAppNotification(title, body, opts);
  },
  onProgress: info => {
    miniProgressMap.set(info.id, {
      percent: info.percent,
      speed: info.speed,
      title: info.title,
    });
  },
});

function getExtraBinDirs(): string[] {
  const dirs: string[] = [];
  try {
    dirs.push(path.join(path.dirname(app.getPath('exe')), 'bin'));
    dirs.push(path.join(process.resourcesPath || '', 'bin'));
  } catch {}
  dirs.push(path.join(__dirname, '..', '..', 'bin'));
  return dirs.filter(Boolean);
}

async function doStartDownload(id: string, opts: any) {
  // 1. BitTorrent / Magnet akışı (aria2c motoru)
  if (opts?.url && isTorrentOrMagnet(String(opts.url))) {
    const aria2Path = findAria2c(getExtraBinDirs());
    const outDir = opts.outDir || getDefaultDownloadDir();
    ensureDir(outDir);
    const title =
      opts.title ||
      (/^magnet:\?/i.test(opts.url)
        ? parseMagnetUri(opts.url).name
        : path.basename(opts.url, '.torrent'));
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('download-started', {
        id,
        opts: { ...opts, title },
        outDir,
      });
      mainWindow.webContents.send('switch-to-download-tab');
    }
    if (!aria2Path) {
      const msg =
        'BitTorrent / Magnet indirmek için aria2c bulunamadı. Kurulum: winget install aria2.aria2';
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('download-error', { id, error: msg });
        mainWindow.webContents.send('download-done', { id, code: 1, outDir, size: 0 });
      }
      processPending();
      return;
    }
    activeOpts.set(id, { ...opts, title, outDir });
    updatePowerSaveBlocker();
    const ctrl = startAria2TorrentDownload({
      aria2Path,
      source: String(opts.url),
      outDir,
      selectedIndices: Array.isArray(opts.selectedTorrentFiles)
        ? opts.selectedTorrentFiles
        : undefined,
      speedLimitKB: opts.speedLimitKB ?? appConfig.speedLimitKB,
      onProgress: p => {
        miniProgressMap.set(id, { percent: p.percent, speed: p.speed, title });
        sendDownloadEvent('download-progress', { id, ...p, title });
      },
      onLog: text => {
        sendDownloadEvent('download-log', { id, text });
      },
      onDone: code => {
        activeDownloads.delete(id);
        activeOpts.delete(id);
        miniProgressMap.delete(id);
        updatePowerSaveBlocker();
        if (code === 0) {
          addDownloadToHistory({
            id,
            url: opts.url,
            title,
            fileName: title,
            filePath: outDir,
            fileSize: 0,
            date: Date.now(),
          });
          // İndirilen torrent içeriğinde arşiv/dosya varsa ortak tamamlama kancasını (virüs tarama + oto-arşiv çıkarma) çalıştır
          if (appConfig.autoExtractArchives || appConfig.virusScanEnabled) {
            try {
              const now = Date.now();
              const scanDirs = [outDir];
              const subDir = path.join(outDir, title);
              if (fs.existsSync(subDir) && fs.statSync(subDir).isDirectory()) {
                scanDirs.push(subDir);
              }
              for (const dir of scanDirs) {
                for (const entry of fs.readdirSync(dir)) {
                  const full = path.join(dir, entry);
                  try {
                    const st = fs.statSync(full);
                    if (
                      st.isFile() &&
                      now - st.mtimeMs < 120_000 &&
                      !isTemporaryOrPartialFile(entry)
                    ) {
                      handleFileCompleted(id, full);
                    }
                  } catch {}
                }
              }
            } catch {}
          }
          showAppNotification('Torrent tamamlandı (VoltGet)', title.slice(0, 60), { jobId: id });
        } else if (!cancelledIds.has(id) && !pausingIds.has(id)) {
          showAppNotification('Torrent hatası', `${title.slice(0, 40)} (kod ${code})`, {
            jobId: id,
          });
        }
        cancelledIds.delete(id);
        pausingIds.delete(id);
        sendDownloadEvent('download-done', {
          id,
          code,
          outDir,
          filePath: code === 0 ? outDir : undefined,
          fileName: title,
          size: 0,
        });
        processPending();
      },
    });
    activeDownloads.set(id, ctrl);
    return;
  }

  // 2. Debrid (Real-Debrid / AllDebrid / Premiumize / TorBox) otomatik link çözümü
  if (
    opts?.url &&
    /^https?:\/\//i.test(opts.url) &&
    !/youtube\.com|youtu\.be|tiktok\.com|instagram\.com/i.test(opts.url) &&
    (opts.useDebrid || (appConfig.debrid?.enabled && isKnownFileHosterUrl(opts.url))) &&
    appConfig.debrid?.apiKey
  ) {
    const provider = appConfig.debrid.provider || 'realdebrid';
    try {
      const unlocked = await unrestrictDebridLink({
        provider,
        apiKey: appConfig.debrid.apiKey,
        url: opts.url,
      });
      if (unlocked.ok && unlocked.url) {
        log.info('[VoltGet] Debrid unrestricted link', {
          provider,
          host: unlocked.host,
          filename: unlocked.filename,
        });
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('download-log', {
            id,
            text: `⚡ ${provider.toUpperCase()} ile çözüldü: ${unlocked.filename || unlocked.host || 'Doğrudan bağlantı'}`,
          });
        }
        opts = {
          ...opts,
          url: unlocked.url,
          filename: opts.filename || unlocked.filename,
          title: opts.title || unlocked.filename,
          isHttp: true,
        };
      } else {
        log.warn('[VoltGet] Debrid unlock failed', {
          provider,
          url: redactSecrets(opts.url),
          error: unlocked.error,
        });
        // Bilinen bir dosya barındırıcı (Turbobit/Rapidgator/1fichier vb.) ise yt-dlp'ye düşmek yerine gerçek Debrid hatasını göster!
        if (isKnownFileHosterUrl(opts.url) || opts.useDebrid) {
          const errMsg = `${provider.toUpperCase()} linki çözemedi: ${unlocked.error || 'Bilinmeyen hata'}`;
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('download-started', {
              id,
              opts: { ...opts, title: opts.title || opts.url },
              outDir: opts.outDir || getDefaultDownloadDir(),
            });
            mainWindow.webContents.send('download-error', { id, error: errMsg });
            mainWindow.webContents.send('download-done', {
              id,
              code: 1,
              outDir: opts.outDir || getDefaultDownloadDir(),
              size: 0,
            });
          }
          showAppNotification('Debrid Hatası', errMsg, { jobId: id });
          processPending();
          return;
        }
      }
    } catch (e: any) {
      log.warn('[VoltGet] Debrid exception', { provider, error: String(e?.message || e) });
    }
  }

  return orchestrator.doStartDownload(id, opts);
}

const rssManager = createRssManager({
  storageDir: (() => {
    try {
      return app.getPath('userData');
    } catch {
      return process.cwd();
    }
  })(),
  onEnqueue: entry => {
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const opts = {
      url: entry.url,
      title: entry.title,
      outDir: entry.outDir || getDefaultDownloadDir(),
    };
    if (!canStart()) {
      pendingQueue.push({ id, opts });
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('download-queued', {
          id,
          opts,
          position: pendingQueue.length,
        });
      }
    } else {
      void doStartDownload(id, opts).catch(e =>
        log.error('[VoltGet] RSS enqueue failed', { error: String(e) })
      );
    }
  },
});

const remoteServer = createRemoteServer({
  getToken: () => getExtensionToken().slice(0, 24),
  getAppVersion: () => app.getVersion(),
  getJobs: () => {
    const stored = loadQueue();
    return stored.slice(0, 80).map((j: any) => ({
      id: String(j.id || ''),
      url: String(j.url || ''),
      title: String(j.title || j.fileName || j.url || ''),
      status: String(j.status || 'done'),
      percent: Number(j.percent || 0),
      speed: String(j.speed || ''),
      total: String(j.total || ''),
      filePath: j.filePath,
    }));
  },
  onAddUri: async (url, extra) => {
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const opts = {
      url,
      outDir: extra?.outDir || getDefaultDownloadDir(),
      filename: extra?.filename,
      title: extra?.filename || url.split('/').pop()?.split('?')[0] || 'Uzaktan İndirme',
    };
    if (!canStart()) {
      pendingQueue.push({ id, opts });
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('download-queued', {
          id,
          opts,
          position: pendingQueue.length,
        });
      }
    } else {
      void doStartDownload(id, opts).catch(e =>
        log.error('[VoltGet] Remote add failed', { error: String(e) })
      );
    }
    return id;
  },
  onPause: async id => {
    const dl = activeDownloads.get(id);
    if (dl) {
      pausingIds.add(id);
      await dl.pause();
    }
  },
  onResume: async id => {
    const saved = pausedDownloads.get(id);
    if (saved) {
      pausedDownloads.delete(id);
      await doStartDownload(id, saved);
    }
  },
  onCancel: async id => {
    const dl = activeDownloads.get(id);
    if (dl) {
      cancelledIds.add(id);
      await dl.kill();
    }
  },
});

registerQueueIpc({
  activeDownloads,
  activeOpts,
  pendingQueue,
  pausedDownloads,
  pausingIds,
  cancelledIds,
  canStart,
  processPending,
  doStartDownload,
  runMultiPart: runMultiPartHttpDownload,
  getSiteFolder,
  getDefaultDir: getDefaultDownloadDir,
  updatePowerSaveBlocker,
  send: (ch, data) => {
    sendDownloadEvent(ch, data);
  },
  cancelScheduledRetry,
});

function isTemporaryOrPartialFile(name: string): boolean {
  return isTempUtil(name);
}

function scanDownloadedFiles(dir: string, baseDir: string): any[] {
  return scanFilesUtil(dir, baseDir);
}

registerFileIpc({
  scanFiles: scanDownloadedFiles,
  ensureDir,
  getDefaultDir: getDefaultDownloadDir,
  syncHistory: syncHistoryFromQueue,
  loadHistory,
  loadQueue,
  saveQueue,
  removeFromHistory: removeDownloadFromHistory,
  getCategory: (ext: string) => categorizeFile(ext),
});

registerToolsIpc({
  getYtDlpPath: () => ytDlpPath,
  setYtDlpPath: (p: string) => {
    ytDlpPath = p;
  },
  findYtDlp,
  getFfmpegPath: () => ffmpegPath,
  ensureDir,
  isValidExecutable,
  loadConfig,
  appDirname: __dirname,
  isPackaged: app.isPackaged,
  exeDir: (() => {
    try {
      return path.dirname(app.getPath('exe'));
    } catch {
      return '';
    }
  })(),
});

registerExtensionIpc({
  getExtensionDir,
  ensureDir,
  getDefaultDir: getDefaultDownloadDir,
  getExtensionConnectedCount,
  getNmHostJsPath: () => path.join(__dirname, 'nm_host.js'),
});

registerZipIpc({
  getAppConfig: () => appConfig,
  saveAppConfig: (cfg: any) => {
    appConfig = mergeWithDefaults(cfg) as unknown as AppConfig;
    saveConfig(appConfig);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('config-changed', appConfig);
    }
  },
  getDefaultDir: getDefaultDownloadDir,
  getProxyAgent: () => getProxyAgent(appConfig.proxy as any),
  addDownloadToHistory,
  loadHistory,
});

registerProFeaturesIpc({
  getAppConfig: () => appConfig,
  saveAppConfig: (cfg: any) => {
    appConfig = mergeWithDefaults(cfg) as unknown as AppConfig;
    saveConfig(appConfig);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('config-changed', appConfig);
    }
  },
  loadHistory,
  saveHistory: (items: any[]) => saveHistoryUtil(items),
  loadQueue,
  saveQueue,
  getDefaultDir: getDefaultDownloadDir,
  findYtDlp,
  getFfmpegPath: () => ffmpegPath,
  getExtensionConnectedCount,
  getExtraBinDirs,
  rssManager,
  remoteServer,
});

function getExtensionDir(targetBrowser?: string): string {
  const isFirefox = (targetBrowser || '').toLowerCase().includes('firefox');
  const folderName = isFirefox ? 'extension-firefox' : 'extension';
  const diskCandidates = [
    path.join(process.resourcesPath, folderName),
    path.join(path.dirname(app.getPath('exe')), 'resources', folderName),
    path.join(path.dirname(app.getPath('exe')), folderName),
    path.join(__dirname, '../../' + folderName),
    path.join(__dirname, '../' + folderName),
    path.join(process.cwd(), folderName),
  ];
  for (const p of diskCandidates) {
    if (!p.includes('.asar') && fs.existsSync(p) && fs.existsSync(path.join(p, 'manifest.json'))) {
      return p;
    }
  }
  const appPathExt = path.join(app.getAppPath(), folderName);
  const userDir = path.join(app.getPath('userData'), folderName);
  if (fs.existsSync(path.join(appPathExt, 'manifest.json'))) {
    if (appPathExt.includes('.asar')) {
      try {
        ensureDir(userDir);
        fs.cpSync(appPathExt, userDir, { recursive: true, force: true });
        return userDir;
      } catch (e) {
        log.error('[VoltGet] asar eklenti çıkartma hatası', { error: e });
      }
    } else {
      return appPathExt;
    }
  }
  if (fs.existsSync(path.join(userDir, 'manifest.json'))) {
    return userDir;
  }
  return diskCandidates[0] || userDir;
}

function httpDeps() {
  return {
    activeDownloads,
    activeOpts,
    pausingIds,
    cancelledIds,
    getSpeedLimitKB: () => appConfig.speedLimitKB,
    getPartsCount: () => appConfig.partsCount || 8,
    getRetryPolicy: () => getRetryPolicyFrom(appConfig),
    getProxyAgent: () => getProxyAgent(appConfig.proxy as any),
    getRequestTimeoutMs: () => appConfig.requestTimeoutMs || 30000,
    onFileCompleted: handleFileCompleted,
    resolveConflictPath: (p: string) => conflictManager.resolveConflictPath(p),
    updatePowerSaveBlocker,
    processPending,
    addToHistory: (item: any) => addDownloadToHistory(item),
    ensureDir,
    send: (channel: string, data: any) => {
      if (channel === 'download-progress' && data?.id) {
        miniProgressMap.set(data.id, {
          percent: Number(data.percent || 0),
          speed: String(data.speed || ''),
          title: String(data.title || activeOpts.get(data.id)?.title || ''),
        });
      } else if (
        (channel === 'download-done' ||
          channel === 'download-canceled' ||
          channel === 'download-error' ||
          channel === 'download-paused') &&
        data?.id
      ) {
        miniProgressMap.delete(data.id);
      }
      sendDownloadEvent(channel, data);
    },
    notify: (title: string, body: string, jobId?: string) => {
      showAppNotification(title, body, jobId ? { jobId } : undefined);
    },
  };
}

async function runMultiPartHttpDownload(
  id: string,
  opts: any,
  outDir: string,
  outPath: string,
  filename: string
) {
  return runMultiPartHttpDownloadMod(httpDeps(), id, opts, outDir, outPath, filename);
}
