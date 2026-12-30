import { type BrowserWindow } from 'electron';
import { type WebSocketServer, WebSocket } from 'ws';
import { shouldIgnoreSniffUrl, type SniffDeduper } from '../sniff.js';
import {
  normalizeToMasterPlaylist,
  isMasterPlaylistUrl,
  isStreamUrl,
  isPlayerOrEmbedUrl,
} from '../utils/playlist.js';
import { canonicalMediaKey, streamPriority } from '../utils/sniffDedup.js';
import {
  isGenericDownload as isGenericSniffDownload,
  buildInitialDialogData,
  pickAnalyzeTarget,
  mergeAnalyzedIntoDialog,
  withTimeout,
} from '../sniff-handler.js';
import log from '../log/logger.js';

export interface SniffHandlerDeps {
  getMainWindow: () => BrowserWindow | null;
  getWss: () => WebSocketServer | null;
  sniffDeduper: SniffDeduper;
  recentStreamsByPage: Map<string, string>;
  createDownloadDialogWindow: (data: any) => void;
  getDownloadDialogWindow: () => BrowserWindow | null;
  setLastDownloadDialogData: (data: any) => void;
  analyzeUrl: (url: string) => Promise<any>;
  isFullscreenDndActive?: () => Promise<boolean> | boolean;
  shouldShowStartDialog?: () => boolean;
  onSilentEnqueue?: (data: any) => Promise<void> | void;
}

export function createSniffHandler(deps: SniffHandlerDeps) {
  // Arka plan yakalamalarında aynı akışın/varyantın tekrar tekrar UI'a yayınlanmasını engeller
  const recentBroadcast = new Map<string, { url: string; prio: number; at: number }>();

  async function handleIncomingSniff(data: any): Promise<void> {
    if (data && data.url) {
      if (!data.rawUrl) data.rawUrl = data.url;
      data.url = normalizeToMasterPlaylist(data.url);
    }
    const sniffId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const sniffData = { ...data, sniffId, time: new Date().toLocaleTimeString() };

    // 1. Gerçek medya akışını hafızaya al
    deps.sniffDeduper.remember(sniffData.url, sniffData.pageUrl);
    if (sniffData.url && isStreamUrl(sniffData.url)) {
      const isMaster = isMasterPlaylistUrl(sniffData.url);
      const existingLatest = deps.recentStreamsByPage.get('latest');
      if (isMaster || !existingLatest || !isMasterPlaylistUrl(existingLatest)) {
        deps.recentStreamsByPage.set('latest', sniffData.url);
      }
      if (sniffData.pageUrl) {
        const existingPage = deps.recentStreamsByPage.get(sniffData.pageUrl);
        if (isMaster || !existingPage || !isMasterPlaylistUrl(existingPage)) {
          deps.recentStreamsByPage.set(sniffData.pageUrl, sniffData.url);
        }
        try {
          const u = new URL(sniffData.pageUrl);
          const cleanHost = u.hostname.replace(/^www\./i, '').toLowerCase();
          const existingHost = deps.recentStreamsByPage.get(cleanHost);
          if (isMaster || !existingHost || !isMasterPlaylistUrl(existingHost)) {
            deps.recentStreamsByPage.set(cleanHost, sniffData.url);
            deps.recentStreamsByPage.set(u.hostname, sniffData.url);
          }
        } catch {}
      }
      if (sniffData.url) {
        try {
          const u = new URL(sniffData.url);
          const cleanHost = u.hostname.replace(/^www\./i, '').toLowerCase();
          const existingHost = deps.recentStreamsByPage.get(cleanHost);
          if (isMaster || !existingHost || !isMasterPlaylistUrl(existingHost)) {
            deps.recentStreamsByPage.set(cleanHost, sniffData.url);
          }
        } catch {}
      }
    }

    // 2. Arka plan yakalamalarında kanonik tekilleştirme: aynı akışın alt-varyantı veya 2 dk içindeki tekrarı UI'ı kirletmesin
    const isManual = !!(data.userInitiated || data.isGenericDownload);
    let shouldBroadcast = true;
    if (!isManual && sniffData.url) {
      const key = canonicalMediaKey(sniffData.url, sniffData.pageUrl, sniffData.type);
      const prio = streamPriority(sniffData.url, sniffData.type);
      const prev = recentBroadcast.get(key);
      const now = Date.now();
      if (prev && now - prev.at < 180_000) {
        if (prio < prev.prio) {
          shouldBroadcast = false;
        } else if (prio === prev.prio && prev.url === sniffData.url) {
          shouldBroadcast = false;
        }
      }
      if (shouldBroadcast) {
        recentBroadcast.delete(key);
        recentBroadcast.set(key, { url: sniffData.url, prio, at: now });
        if (recentBroadcast.size > 300) {
          const oldest = recentBroadcast.keys().next().value;
          if (oldest) recentBroadcast.delete(oldest);
        }
      }
    }

    if (shouldBroadcast) {
      const curWss = deps.getWss();
      if (curWss) {
        curWss.clients.forEach((client: WebSocket) => {
          if (client.readyState === WebSocket.OPEN) {
            client.send(JSON.stringify({ type: 'sniffed-url', data: sniffData }));
          }
        });
      }
      const mainWindow = deps.getMainWindow();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('sniffed-url', sniffData);
      }
    }

    // 3. IDM Davranışı: Kullanıcı video butonuna bastıysa veya tarayıcıda indirme başladıysa dialog aç
    if (data.userInitiated || data.isGenericDownload) {
      let resolvedUrl = data.url;
      const isVideoPortal =
        /youtube\.com|youtu\.be|tiktok\.com|instagram\.com|twitter\.com|x\.com|facebook\.com|dailymotion\.com|vimeo\.com|reddit\.com|linkedin\.com/i.test(
          data.pageUrl || ''
        ) || /youtube\.com|youtu\.be|googlevideo\.com/i.test(resolvedUrl || '');
      // Eğer eklenti zaten videonun kendi tekil URL'sini (explicitVideoUrl / watch?v= / status/ / reel/) çözdüyse onu koru!
      const alreadyResolvedVideo =
        Boolean(data.resolvedVideoUrl) ||
        /youtube\.com\/(?:watch\?v=|shorts\/|live\/)|youtu\.be\/[a-zA-Z0-9_-]+|(?:x|twitter)\.com\/[^/]+\/status\/\d+|instagram\.com\/(?:p|reel|tv)\/|tiktok\.com\/.*\/video\/\d+|reddit\.com\/r\/[^/]+\/comments\//i.test(
          resolvedUrl || ''
        );
      if (
        isVideoPortal &&
        !alreadyResolvedVideo &&
        data.pageUrl &&
        /youtube\.com|youtu\.be|tiktok\.com|instagram\.com|twitter\.com|x\.com|facebook\.com|dailymotion\.com|vimeo\.com|reddit\.com|linkedin\.com/i.test(
          data.pageUrl
        )
      ) {
        resolvedUrl = data.pageUrl;
        data.url = data.pageUrl;
      } else if (resolvedUrl && isPlayerOrEmbedUrl(resolvedUrl)) {
        const matched =
          deps.sniffDeduper.resolve(data.pageUrl, data.url) ||
          deps.recentStreamsByPage.get(data.pageUrl) ||
          deps.recentStreamsByPage.get(data.url) ||
          deps.recentStreamsByPage.get('latest');
        if (matched && isStreamUrl(matched)) {
          log.info('[VoltGet] mapped embed/player page to real stream:', { matched });
          resolvedUrl = matched;
          data.url = matched;
        }
      }

      // Web scripti veya stillerini indirme penceresinde açma
      if (shouldIgnoreSniffUrl(resolvedUrl, data.filename)) {
        log.info('[VoltGet] Ignored web script in sniff handler:', { resolvedUrl });
        return;
      }

      // Kullanıcı "Doğrudan indir (başlatma penceresini gösterme)" seçtiyse sormadan hemen başlat
      if (deps.shouldShowStartDialog && !deps.shouldShowStartDialog() && deps.onSilentEnqueue) {
        log.info('[VoltGet] showStartDownloadDialog disabled; starting download directly', {
          resolvedUrl,
        });
        await deps.onSilentEnqueue({ ...data, url: resolvedUrl });
        return;
      }

      // Tam Ekran Rahatsız Etme (DND): otomatik yakalanan indirmelerde pencere fırlatma, sessizce kuyruğa al
      if (!data.userInitiated && deps.isFullscreenDndActive) {
        try {
          const dnd = await deps.isFullscreenDndActive();
          if (dnd && deps.onSilentEnqueue) {
            log.info('[VoltGet] Fullscreen DND active; silently enqueueing download', {
              resolvedUrl,
            });
            await deps.onSilentEnqueue({ ...data, url: resolvedUrl });
            return;
          }
        } catch {}
      }

      const isGen = isGenericSniffDownload(resolvedUrl, data.filename, {
        isGenericDownload: data.isGenericDownload,
        type: data.type,
      });

      const initialData = buildInitialDialogData(data, resolvedUrl, isGen);

      // Doğrudan indirme penceresini ekrana fırlat
      deps.createDownloadDialogWindow(initialData);

      // Arka planda kaliteleri analiz et ve pencereye ilet
      if (!isGen && !resolvedUrl.endsWith('.pdf')) {
        const { target, waitTime } = pickAnalyzeTarget(resolvedUrl, data.pageUrl);

        withTimeout(deps.analyzeUrl(target), waitTime)
          .then((res: any) => {
            const analyzed = mergeAnalyzedIntoDialog(initialData, res, data.asAudio);
            deps.setLastDownloadDialogData(analyzed);
            const dialogWin = deps.getDownloadDialogWindow();
            if (dialogWin && !dialogWin.isDestroyed()) {
              dialogWin.webContents.send('show-download-dialog', analyzed);
            }
          })
          .catch(err => {
            log.warn('[VoltGet] analyze warning/timeout, using default formats:', {
              error: err?.message || err,
            });
            const fallback = {
              ...initialData,
              loading: false,
              formats: initialData.formats,
            };
            deps.setLastDownloadDialogData(fallback);
            const dialogWin = deps.getDownloadDialogWindow();
            if (dialogWin && !dialogWin.isDestroyed()) {
              dialogWin.webContents.send('show-download-dialog', fallback);
            }
          });
      }
    }
  }

  return {
    handleIncomingSniff,
  };
}
