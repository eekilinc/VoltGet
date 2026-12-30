import type { AppConfig } from './config/schema.js';

export interface DownloadOptions {
  url: string;
  mirrors?: string[];
  expectedHash?: string;
  hashAlgorithm?: 'crc32' | 'md5' | 'sha1' | 'sha256' | 'sha512';
  selectedTorrentFiles?: number[];
  useDebrid?: boolean;
  title?: string;
  filename?: string;
  outDir?: string;
  outPath?: string;
  pageUrl?: string;
  rawUrl?: string;
  referer?: string;
  origin?: string;
  userAgent?: string;
  cookie?: string;
  speedLimitKB?: number;
  isHttp?: boolean;
  asAudio?: boolean;
  formatId?: string;
  isAudioOnly?: boolean;
  clipStart?: string;
  clipEnd?: string;
  subtitleLang?: string;
  embedSubtitles?: boolean;
  subtitleOnly?: boolean;
  audioLang?: string;
  container?: 'mp4' | 'mkv' | 'webm';
  embedThumbnail?: boolean;
  allowPlaylist?: boolean;
  isLive?: boolean;
  urlRefreshed?: boolean;
  [key: string]: unknown;
}
export interface Job {
  id: string;
  url: string;
  mirrors?: string[];
  expectedHash?: string;
  computedHash?: string;
  hashVerified?: boolean;
  title: string;
  percent: number;
  speed: string;
  eta: string;
  total: string;
  status: 'downloading' | 'done' | 'error' | 'queued' | 'paused';
  log: string;
  opts?: DownloadOptions;
  filePath?: string;
  fileName?: string;
  deletedFromDisk?: boolean;
  note?: string;
  tags?: string[];
  size?: number;
}
export interface StartResult {
  id: string;
  queued?: boolean;
  position?: number;
  outDir?: string;
  outPath?: string;
  error?: string;
}
export interface OperationResult {
  success: boolean;
  error?: string;
  path?: string;
  zipPath?: string;
  fileName?: string;
}
export interface FileEntry {
  id: string;
  name: string;
  path: string;
  relativePath: string;
  folder: string;
  size: number;
  mtime: number;
  ext: string;
  category: 'video' | 'audio' | 'document' | 'archive' | 'installer' | 'other';
  url?: string;
  exists?: boolean;
  deletedFromDisk?: boolean;
}
export interface ExtensionStatus {
  connected: boolean;
  count: number;
}
export interface InstalledBrowserInfo {
  id: 'chrome' | 'edge' | 'brave' | 'opera' | 'vivaldi' | 'firefox';
  name: string;
  engine: 'chromium' | 'firefox';
  exePath: string;
  extensionsUrl: string;
}
export interface NativeHostStatus {
  installed: boolean;
  manifestDir: string;
  chromiumOriginsCount: number;
  defaultExtensionId?: string;
}
export interface DownloadDone {
  id: string;
  code: number;
  filePath?: string;
  fileName?: string;
  size?: number;
  outDir?: string;
}
export interface MediaFormat {
  id: string;
  ext: string;
  resolution: string;
  height: number;
  filesize: number;
  tbr: number;
  note: string;
  isAudioOnly?: boolean;
  [key: string]: unknown;
}
export interface RemoteZipEntry {
  name: string;
  compressedSize: number;
  uncompressedSize: number;
  compressionMethod: number;
  localHeaderOffset: number;
  crc32: number;
  isDirectory: boolean;
}
export interface GrabbedLink {
  url: string;
  name: string;
  ext: string;
  category: 'video' | 'audio' | 'archive' | 'installer' | 'document' | 'image' | 'other';
  size?: number;
}
export interface LinkGrabResult {
  pageUrl: string;
  pageTitle: string;
  sourceType: 'github' | 'huggingface' | 'directory' | 'webpage';
  items: GrabbedLink[];
}
export interface DownloadStats {
  totalFiles: number;
  totalBytes: number;
  byCategory: Record<string, { count: number; bytes: number }>;
  topDomains: Array<{ domain: string; count: number; bytes: number }>;
  recentDays: Array<{ date: string; count: number; bytes: number }>;
}
export interface RemoteZipInspectResult {
  url: string;
  totalSize: number;
  entries: RemoteZipEntry[];
}
export interface AnalysisResult {
  title: string;
  thumbnail: string;
  duration: number;
  uploader: string;
  formats: MediaFormat[];
  extractor: string;
  isLive?: boolean;
  subtitles?: Array<{ lang: string; name: string; auto?: boolean }>;
  audioLanguages?: Array<{ lang: string; label: string; formatId: string }>;
  [key: string]: unknown;
}
type Listen<T> = (callback: (data: T) => void) => () => void;

/** The only renderer-to-main capabilities exposed by the preload. */
export interface DesktopApi {
  analyzeUrl(url: string): Promise<AnalysisResult>;
  startDownload(opts: DownloadOptions): Promise<StartResult>;
  directDownload(opts: DownloadOptions): Promise<StartResult>;
  httpDownload(opts: DownloadOptions): Promise<StartResult>;
  retryDownload(opts: DownloadOptions): Promise<StartResult>;
  queueDownload(opts: DownloadOptions): Promise<StartResult>;
  resumeDownload(payload: string | { id: string; opts?: DownloadOptions }): Promise<StartResult>;
  cancelDownload(id: string): Promise<boolean>;
  pauseDownload(id: string): Promise<boolean>;
  stopAndKeepDownload(id: string): Promise<{ success: boolean; error?: string }>;
  refreshDownloadUrl(payload: {
    id: string;
    newUrl: string;
    cookie?: string;
    opts?: DownloadOptions;
  }): Promise<StartResult>;
  inspectRemoteZip(url: string): Promise<RemoteZipInspectResult>;
  downloadRemoteZipEntries(payload: {
    url: string;
    entries: RemoteZipEntry[];
    outDir?: string;
  }): Promise<{
    success: boolean;
    count: number;
    files: Array<{ name: string; filePath: string; size: number }>;
  }>;
  grabLinksFromUrl(url: string): Promise<LinkGrabResult>;
  verifyZipIntegrity(filePath: string): Promise<{
    ok: boolean;
    entryCount: number;
    verifiedCount: number;
    failedEntries: string[];
    error?: string;
  }>;
  previewPartialDownload(payload: {
    id: string;
    outDir?: string;
    outPath?: string;
    filePath?: string;
  }): Promise<{ success: boolean; path?: string; error?: string }>;
  getDownloadStats(): Promise<DownloadStats>;
  exportSettings(): Promise<{ canceled: boolean; filePath?: string }>;
  importSettings(): Promise<{ canceled: boolean; config?: AppConfig }>;
  verifyChecksum(payload: {
    filePath: string;
    expected: string;
    algorithm?: 'crc32' | 'md5' | 'sha1' | 'sha256' | 'sha512';
  }): Promise<{
    ok: boolean;
    matched: boolean;
    algorithm: string;
    expected: string;
    actual: string;
    error?: string;
  }>;
  extractArchive(payload: {
    archivePath: string;
    targetDir?: string;
    deleteArchive?: boolean;
  }): Promise<{
    ok: boolean;
    extractedDir?: string;
    toolUsed?: string;
    usedPassword?: boolean;
    error?: string;
  }>;
  importIdmList(): Promise<{
    canceled: boolean;
    filePath?: string;
    items: Array<{
      url: string;
      referer?: string;
      cookie?: string;
      userAgent?: string;
      filename?: string;
    }>;
  }>;
  exportListBackup(): Promise<{
    canceled: boolean;
    filePath?: string;
    historyCount?: number;
    queueCount?: number;
  }>;
  importListBackup(): Promise<{
    canceled: boolean;
    addedHistory?: number;
    addedQueue?: number;
  }>;
  runDiagnostics(): Promise<{
    appVersion: string;
    platform: string;
    ytdlpPath: string;
    ytdlpVersion: string;
    ytdlpImpersonate: boolean;
    ffmpegOk: boolean;
    ffmpegPath: string;
    sevenZipPath: string;
    aria2Path: string;
    galleryDlOk: boolean;
    extensionConnected: boolean;
    proxyMode: string;
    remoteServer: {
      running: boolean;
      port: number;
      token: string;
      urls: string[];
      rpcEndpoint: string;
    };
    logPath: string;
    logTail: string;
  }>;
  clearDiagnosticsLog(): Promise<{ ok: boolean; error?: string }>;
  openLogFolder(): Promise<{ ok: boolean; error?: string }>;
  testDebrid(payload: {
    provider: 'realdebrid' | 'alldebrid' | 'premiumize' | 'torbox';
    apiKey: string;
  }): Promise<{
    ok: boolean;
    username?: string;
    plan?: string;
    expiresAt?: string;
    error?: string;
  }>;
  unrestrictDebrid(payload: { url: string; password?: string }): Promise<{
    ok: boolean;
    url?: string;
    filename?: string;
    fileSize?: number;
    host?: string;
    error?: string;
  }>;
  grabGallery(url: string): Promise<{
    ok: boolean;
    source: 'gallery-dl' | 'builtin';
    title: string;
    items: Array<{ url: string; filename: string; kind: 'image' | 'video' }>;
    error?: string;
  }>;
  getRssFeeds(): Promise<any[]>;
  saveRssFeeds(feeds: any[]): Promise<any[]>;
  pollRssNow(feedId?: string): Promise<{ feeds: any[]; totalMatched: number }>;
  getRemoteStatus(): Promise<{
    running: boolean;
    port: number;
    token: string;
    urls: string[];
    rpcEndpoint: string;
  }>;
  toggleRemoteServer(payload: { enabled: boolean; port?: number }): Promise<{
    running: boolean;
    port: number;
    token: string;
    urls: string[];
    rpcEndpoint: string;
    error?: string;
  }>;
  inspectTorrent(source: string): Promise<any>;
  selectTorrentFile(): Promise<string | null>;
  onOpenLinkGrabber: Listen<{ url: string; filterCategory?: string }>;
  toggleMiniMode(show?: boolean): Promise<{ visible: boolean }>;
  getMiniModeState(): Promise<{ visible: boolean }>;
  pauseAllDownloads(): Promise<number>;
  resumeAllDownloads(): Promise<number>;
  selectFolder(): Promise<string | null>;
  openFolder(dir: string): Promise<void>;
  getDefaultDir(): Promise<string>;
  getAppVersion(): Promise<string>;
  listFiles(mode?: string, customDir?: string): Promise<FileEntry[]>;
  openFile(filePath: string): Promise<string>;
  showInFolder(filePath: string): Promise<boolean>;
  deleteFile(payload: {
    filePath?: string;
    deleteFromDisk: boolean;
    id?: string;
  }): Promise<OperationResult>;
  checkFileExists(filePath: string): Promise<boolean>;
  computeFileHash(
    filePath: string,
    algorithm?: 'md5' | 'sha256' | 'sha1'
  ): Promise<OperationResult & { hash?: string; algorithm?: string }>;
  removeFromHistory(idOrPath: string): Promise<boolean>;
  getConfig(): Promise<AppConfig>;
  setConfig(patch: Partial<AppConfig>): Promise<AppConfig>;
  setSpeedLimit(limitKB: number): Promise<{ success: boolean; speedLimitKB: number }>;
  setPostDownloadAction(action: AppConfig['postDownloadAction']): Promise<{ success: boolean }>;
  getDownloadDialogData(): Promise<unknown>;
  getYtDlpStatus(): Promise<{
    binExists: boolean;
    pathExists: boolean;
    ytDlpPath: string;
    ffmpegOk: boolean;
    ffmpegPath: string;
    ffmpegHint: string;
    ytdlpVer: string;
    config: AppConfig;
  }>;
  checkYtDlpUpdate(): Promise<{
    latest?: string;
    current?: string;
    error?: string;
    updateAvailable?: boolean;
  }>;
  downloadYtDlp(): Promise<unknown>;
  sniffedUrl(data: unknown): Promise<boolean>;
  getQueue(): Promise<Job[]>;
  saveQueue(jobs: Job[]): Promise<void>;
  exportQueue(jobs: Job[]): Promise<{ canceled: boolean; filePath?: string; count?: number }>;
  importQueue(): Promise<{
    canceled: boolean;
    jobs: Array<{ url: string; title: string; opts: DownloadOptions }>;
  }>;
  openExtensionFolder(browser?: string): Promise<OperationResult>;
  exportExtensionZip(browser?: string): Promise<OperationResult>;
  copyExtensionToken(): Promise<boolean>;
  getExtensionPath(browser?: string): Promise<{ path: string; exists: boolean }>;
  detectInstalledBrowsers(): Promise<InstalledBrowserInfo[]>;
  launchBrowserExtensions(
    browserId?: string,
    opts?: { openFolder?: boolean }
  ): Promise<{
    success: boolean;
    error?: string;
    browser?: InstalledBrowserInfo;
    extDir?: string;
  }>;
  registerNativeHost(payload?: { chromiumExtensionIds?: string[] }): Promise<{
    success: boolean;
    registeredBrowsers: string[];
    manifestDir: string;
    error?: string;
  }>;
  getNativeHostStatus(): Promise<NativeHostStatus>;
  getExtensionStatus(): Promise<ExtensionStatus>;
  getDiskSpace(
    dirPath?: string
  ): Promise<{ free: string; total: string; freeBytes: number; totalBytes: number }>;
  readClipboard(): Promise<string>;
  minimizeDialog(): Promise<void>;
  closeDialog(): Promise<void>;
  resolveFileConflict(payload: {
    conflictId: string;
    decision: string;
    remember?: boolean;
  }): Promise<boolean>;
  openExternal(url: string): Promise<boolean>;
  onProgress: Listen<{
    id: string;
    percent: number;
    speed: string;
    eta: string;
    total: string;
    raw?: string;
  }>;
  onLog: Listen<{ id: string; text: string }>;
  onDone: Listen<DownloadDone>;
  onError: Listen<{ id: string; error: string }>;
  onQueued: Listen<{ id: string; opts: DownloadOptions; position?: number }>;
  onStarted: Listen<{ id: string; opts: DownloadOptions; outDir?: string }>;
  onCanceled: Listen<{ id: string }>;
  onPaused: Listen<{ id: string }>;
  onSniffed: Listen<unknown>;
  onShowDownloadDialog: Listen<unknown>;
  onOpenSniffItem: Listen<unknown>;
  onSwitchToSniffTab: Listen<unknown>;
  onSwitchToDownloadTab: Listen<unknown>;
  onSwitchToSettingsTab: Listen<unknown>;
  onExtensionStatus: Listen<ExtensionStatus>;
  onClipboardUrl: Listen<{ url: string }>;
  checkForUpdates(): Promise<{
    status: string;
    version?: string;
    currentVersion?: string;
    releaseUrl?: string;
    error?: string;
  }>;
  quitAndInstall(): Promise<boolean>;
  onUpdateAvailable: Listen<{ version: string; releaseUrl?: string; portable?: boolean }>;
  onUpdateProgress: Listen<{
    percent: number;
    bytesPerSecond: number;
    transferred: number;
    total: number;
  }>;
  onUpdateNotAvailable: Listen<{ version: string }>;
  onUpdateError: Listen<{ message: string }>;
  onUpdateDownloaded: Listen<{ version: string }>;
  onConfigChanged: Listen<unknown>;
  onFileConflict: Listen<{
    conflictId: string;
    fileName: string;
    outPath: string;
    existingSize: number;
  }>;
}
