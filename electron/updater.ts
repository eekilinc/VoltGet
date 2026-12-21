import { app } from 'electron';
import updaterPkg from 'electron-updater';
import log from './log/logger.js';

const { autoUpdater } = updaterPkg as typeof import('electron-updater');

const GITHUB_OWNER = 'eekilinc';
const GITHUB_REPO = 'VoltGet';
const RELEASES_URL = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;

export interface UpdateProgressInfo {
  percent: number;
  bytesPerSecond: number;
  transferred: number;
  total: number;
}

export interface UpdaterEvents {
  onAvailable?: (info: { version: string; releaseUrl?: string; portable?: boolean }) => void;
  onProgress?: (progress: UpdateProgressInfo) => void;
  onDownloaded?: (info: { version: string }) => void;
  onNotAvailable?: (info: { version: string }) => void;
  onError?: (message: string) => void;
}

export interface UpdateCheckResult {
  status: 'dev' | 'available' | 'uptodate' | 'portable-available' | 'error';
  version?: string;
  currentVersion?: string;
  releaseUrl?: string;
  error?: string;
}

let wired = false;
let currentEvents: UpdaterEvents = {};

export function isPortableBuild(): boolean {
  return Boolean(process.env.PORTABLE_EXECUTABLE_DIR || process.env.PORTABLE_EXECUTABLE_FILE);
}

export function compareVersions(a: string, b: string): number {
  const pa = String(a || '')
    .replace(/^v/i, '')
    .split('.')
    .map(n => parseInt(n, 10) || 0);
  const pb = String(b || '')
    .replace(/^v/i, '')
    .split('.')
    .map(n => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

async function checkGithubLatestFallback(): Promise<UpdateCheckResult> {
  const currentVersion = app.getVersion();
  const res = await fetch(
    `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`,
    {
      headers: { 'User-Agent': `VoltGet/${currentVersion}`, Accept: 'application/vnd.github+json' },
    }
  );
  if (!res.ok) {
    throw new Error(`GitHub API HTTP ${res.status}`);
  }
  const data = (await res.json()) as { tag_name?: string; html_url?: string };
  const latest = String(data?.tag_name || '').replace(/^v/i, '');
  if (!latest) throw new Error('Sürüm bilgisi alınamadı');
  if (compareVersions(latest, currentVersion) > 0) {
    const releaseUrl = data?.html_url || RELEASES_URL;
    currentEvents.onAvailable?.({ version: latest, releaseUrl, portable: isPortableBuild() });
    return {
      status: isPortableBuild() ? 'portable-available' : 'available',
      version: latest,
      currentVersion,
      releaseUrl,
    };
  }
  currentEvents.onNotAvailable?.({ version: currentVersion });
  return { status: 'uptodate', version: currentVersion, currentVersion };
}

export function setupAutoUpdater(events: UpdaterEvents): void {
  currentEvents = events;
  if (wired) return;
  wired = true;
  try {
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.setFeedURL({
      provider: 'github',
      owner: GITHUB_OWNER,
      repo: GITHUB_REPO,
      releaseType: 'release',
    });

    autoUpdater.on('update-available', (info: any) => {
      const version = String(info?.version || '');
      log.info('[VoltGet] update available', { version });
      try {
        currentEvents.onAvailable?.({ version, releaseUrl: RELEASES_URL, portable: false });
      } catch {}
    });

    autoUpdater.on('download-progress', (p: any) => {
      try {
        currentEvents.onProgress?.({
          percent: Number(p?.percent || 0),
          bytesPerSecond: Number(p?.bytesPerSecond || 0),
          transferred: Number(p?.transferred || 0),
          total: Number(p?.total || 0),
        });
      } catch {}
    });

    autoUpdater.on('update-downloaded', (info: any) => {
      const version = String(info?.version || '');
      log.info('[VoltGet] update downloaded', { version });
      try {
        currentEvents.onDownloaded?.({ version });
      } catch {}
    });

    autoUpdater.on('update-not-available', (info: any) => {
      const version = String(info?.version || app.getVersion());
      try {
        currentEvents.onNotAvailable?.({ version });
      } catch {}
    });

    autoUpdater.on('error', (err: Error) => {
      const message = String((err as any)?.message || err);
      log.warn('[VoltGet] update check failed', { message });
      try {
        currentEvents.onError?.(message);
      } catch {}
    });
  } catch (e: any) {
    log.warn('[VoltGet] setupAutoUpdater failed', { message: String(e?.message || e) });
  }
}

export async function checkForUpdates(manual: boolean): Promise<UpdateCheckResult> {
  const currentVersion = app.getVersion();
  if (!app.isPackaged) {
    if (manual) {
      try {
        return await checkGithubLatestFallback();
      } catch (e: any) {
        const msg = String(e?.message || e);
        currentEvents.onError?.(msg);
        return { status: 'error', currentVersion, error: msg };
      }
    }
    return { status: 'dev', currentVersion };
  }

  // Portable sürümde NSIS auto-install çalışmaz; GitHub Releases üzerinden yeni sürümü kontrol et
  if (isPortableBuild()) {
    try {
      return await checkGithubLatestFallback();
    } catch (e: any) {
      const msg = String(e?.message || e);
      currentEvents.onError?.(msg);
      return { status: 'error', currentVersion, error: msg };
    }
  }

  try {
    const res = await autoUpdater.checkForUpdates();
    const latest = String((res as any)?.updateInfo?.version || '');
    if (latest && compareVersions(latest, currentVersion) > 0) {
      return { status: 'available', version: latest, currentVersion, releaseUrl: RELEASES_URL };
    }
    return { status: 'uptodate', version: currentVersion, currentVersion };
  } catch (e: any) {
    const msg = String(e?.message || e);
    log.warn('[VoltGet] electron-updater check failed, trying GitHub fallback', { message: msg });
    // Yedek olarak GitHub API'den sürüm kontrolü yap (ör. 404/latest.yml uyumsuzluğunda kullanıcıya yeni sürüm linki sun)
    try {
      const fb = await checkGithubLatestFallback();
      if (fb.status === 'available' || fb.status === 'portable-available') {
        return { ...fb, status: 'portable-available', error: msg };
      }
      return fb;
    } catch {
      currentEvents.onError?.(msg);
      return { status: 'error', currentVersion, error: msg };
    }
  }
}

export function quitAndInstallUpdate(): void {
  try {
    autoUpdater.quitAndInstall(false, true);
  } catch (e: any) {
    log.error('[VoltGet] quitAndInstall failed', { message: String(e?.message || e) });
  }
}
