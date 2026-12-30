// VoltGet Download Manager - Pro Background Service Worker (Manifest V3)
// Chrome, Edge, Brave, Opera, Vivaldi & Firefox MV3 uyumlu çekirdek

const DESKTOP_HOST = 'http://127.0.0.1:8765';
const DESKTOP_WS = 'ws://127.0.0.1:8765';
const NM_HOST_NAME = 'com.voltget.nm';

const MEDIA_PAT = /\.(m3u8|mpd|mp4|webm|mkv|avi|mp3|m4a|flac|wav|flv|mov)($|\?)/i;
const DOC_PAT = /\.(pdf|doc|docx|xls|xlsx|ppt|pptx|epub|txt|csv)($|\?)/i;
const ARCHIVE_PAT = /\.(zip|rar|7z|gz|tar|iso|torrent)($|\?)/i;
const INSTALLER_PAT = /\.(exe|msi|apk|dmg|pkg|deb|rpm)($|\?)/i;
const ANY_FILE =
  /\.(m3u8|mpd|mp4|webm|mkv|avi|mp3|m4a|flac|wav|flv|mov|zip|rar|7z|gz|tar|iso|exe|msi|apk|dmg|pdf|doc|docx|xls|xlsx|ppt|pptx|epub|torrent)($|\?)/i;
const EXCLUDE =
  /(youtube\.com\/s\/search\/audio|generate_204|google.*\/search|chrome-extension|moz-extension|s\.pinimg|doubleclick|googletag|analytics|collect\?|beacon|\.jpg(\?|$)|image\d+\.jpg|\.png(\?|$)|favicon|\.css(\?|$)|\.js(\?|$)|adservice|ads\.|track|pixel)/i;
const SITE_CDN =
  /(fastplay|playmix|cdnimages|molystream|cehennem|rplayer|rapidrame|closeload|vidmoly|stream\d*|video\d*|hls\d*|master\.(txt|m3u8)|\/manifests?\/|\/hls\/|\/stream\/|\/playlist|\/manifest|googlevideo|manifest\.googlevideo|\.m3u8(\?|$)|\.mpd(\?|$)|videoplayback\?)/i;
const IGNORED_DOWNLOAD_EXTS =
  /\.(js|mjs|cjs|jsx|ts|tsx|css|scss|less|html|htm|xhtml|php|asp|aspx|jsp|json|xml|map|svg|png|jpg|jpeg|gif|webp|ico|woff|woff2|ttf|eot|otf)($|\?)/i;
const IGNORED_MIME = /(javascript|ecmascript|css|html|json|xml|image\/|font\/|text\/plain)/i;
const VIDEO_PORTAL_RE =
  /youtube\.com|youtu\.be|tiktok\.com|instagram\.com|twitter\.com|x\.com|facebook\.com|dailymotion\.com|vimeo\.com/i;

const DEFAULT_SETTINGS = {
  captureEnabled: true,
  interceptDownloads: true,
  showVideoOverlay: true,
  autoClearOnNavigate: false,
  excludedDomains: [],
};

let settingsCache = { ...DEFAULT_SETTINGS };
let socket = null;
let isConnecting = false;
let reconnectDelayMs = 2000;
let reconnectTimer = null;
let keepAliveTimer = null;
let lastDesktopSeenAt = 0;
let lastTokenAutoFetchAt = 0;

const sentUrlCache = new Map();
const interceptedDownloadUrls = new Map();
const altBypassState = { lastAt: 0, urls: new Map() };
const requestHeaderMeta = new Map(); // requestId -> { referer, origin, cookie, userAgent, at }
const sentHeadersByUrl = new Map(); // url -> { referer, origin, cookie, userAgent, at } (MDM #1540)
const tabMaybeMap = new Map(); // tabId -> Array<{ url, frameId, mime, meta, time }>
const tabMediaMap = new Map(); // tabId -> Array<{ url, rawUrl, type, frameId, referer, origin, cookie, userAgent, time }>
const domainMediaMap = new Map(); // domain -> Array<{ url, type, time }>
const tabLastDomainMap = new Map(); // tabId -> domain
const globalMediaHistory = [];
let lastSniffedStream = null;

function cleanDomain(u) {
  try {
    return new URL(u).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return '';
  }
}

function isDomainExcluded(urlOrDomain) {
  const dom = urlOrDomain?.includes('://')
    ? cleanDomain(urlOrDomain)
    : String(urlOrDomain || '')
        .replace(/^www\./i, '')
        .toLowerCase();
  if (!dom) return false;
  const list = Array.isArray(settingsCache.excludedDomains) ? settingsCache.excludedDomains : [];
  return list.some(d => dom === d || dom.endsWith('.' + d));
}

function isDesktopConnected() {
  if (socket && socket.readyState === WebSocket.OPEN) return true;
  return Date.now() - lastDesktopSeenAt < 20000;
}

function markDesktopAlive() {
  lastDesktopSeenAt = Date.now();
  try {
    chrome.storage?.session?.set({ lastDesktopSeenAt });
  } catch {}
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 2000) {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    return await fetch(url, { ...options, ...(ctrl ? { signal: ctrl.signal } : {}) });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function probeDesktop(tokenOverride) {
  const token =
    typeof tokenOverride === 'string'
      ? tokenOverride
      : (await chrome.storage.local.get('pairingToken')).pairingToken || '';
  const hasToken = /^[a-f0-9]{64}$/.test(token);

  // 1. Önce VoltGet açık mı kontrol et (token gerektirmeyen /health)
  let appRunning = false;
  try {
    const h = await fetchWithTimeout(`${DESKTOP_HOST}/health`, { method: 'GET' }, 1800);
    if (h.ok) {
      appRunning = true;
    } else if (h.status === 401 || h.status === 404) {
      // Eski masaüstü sürümü (/health yok ama sunucu ayakta!)
      appRunning = true;
    }
  } catch {
    return { appRunning: false, connected: false, needsPairing: !hasToken, hasToken };
  }

  if (!hasToken) {
    // Sabit eklenti kimliği ile Native Messaging üzerinden sessizce anahtar al
    const autoToken = await tryNativeAutoPair(true);
    if (autoToken) {
      return probeDesktop(autoToken);
    }
    return { appRunning, connected: false, needsPairing: true, hasToken: false };
  }

  // 2. Token ile /status doğrula
  try {
    const r = await fetchWithTimeout(
      `${DESKTOP_HOST}/status`,
      { headers: { Authorization: 'Bearer ' + token } },
      1800
    );
    if (r.ok) {
      markDesktopAlive();
      if (!socket || socket.readyState !== WebSocket.OPEN) {
        void initWebSocket(true);
      }
      return { appRunning: true, connected: true, needsPairing: false, hasToken: true };
    }
    if (r.status === 401) {
      // Eski/geçersiz token — Native Messaging'ten güncel anahtarı otomatik çek
      if (typeof tokenOverride !== 'string') {
        const refreshed = await tryNativeAutoPair(true);
        if (refreshed && refreshed !== token) {
          return probeDesktop(refreshed);
        }
      }
      return { appRunning: true, connected: false, needsPairing: true, hasToken: true };
    }
  } catch {
    return { appRunning: false, connected: false, needsPairing: false, hasToken };
  }

  return { appRunning, connected: isDesktopConnected(), needsPairing: false, hasToken };
}

function broadcastConnectionState(connected) {
  try {
    chrome.runtime.sendMessage({ type: 'connection_changed', connected }, () => {
      void chrome.runtime.lastError;
    });
  } catch {}
}

function notifyContentScriptsSettings() {
  try {
    chrome.tabs.query({}, tabs => {
      if (chrome.runtime.lastError || !Array.isArray(tabs)) return;
      for (const tab of tabs) {
        if (tab.id == null) continue;
        const allowed =
          settingsCache.captureEnabled !== false &&
          settingsCache.showVideoOverlay !== false &&
          !isDomainExcluded(tab.url || '');
        try {
          chrome.tabs.sendMessage(
            tab.id,
            { type: 'settings_updated', overlayEnabled: allowed },
            () => {
              void chrome.runtime.lastError;
            }
          );
        } catch {}
      }
    });
  } catch {}
}

const VOLATILE_QS_KEYS = new Set([
  'verify',
  'token',
  'sig',
  'signature',
  'expires',
  'exp',
  'hdnts',
  'hash',
  'auth',
  'key',
  't',
  '_t',
  'ts',
  'time',
  'rnd',
  'r',
  'cb',
  'cache',
  'range',
  'sq',
  'seq',
  'bytestart',
  'byteend',
  'cpn',
  'cver',
  'lmt',
  'dur',
  'ip',
  'expire',
  'ei',
  'feature',
  'si',
  'pp',
  'index',
  'start_radio',
]);

const MASTER_STREAM_RE = /master\.(txt|m3u8)|manifest\.mpd|\/q\/\d+/i;
const SUB_VARIANT_RE =
  /(?:tracks-[va]\d+|video_\d+|audio_\d+|_aud|_vid|sublist|chunklist|variant|media_\d+|index_\d+|720p|1080p|480p|360p|240p|4k)/i;

function streamPriority(url, type) {
  if (!url) return 0;
  if (MASTER_STREAM_RE.test(url)) return 3;
  if (/(playlist|index)\.m3u8/i.test(url) && !SUB_VARIANT_RE.test(url)) return 3;
  if (SUB_VARIANT_RE.test(url) && /\.(m3u8|txt)($|\?)/i.test(url)) return 1;
  if (type === 'm3u8' || type === 'mpd') return 2;
  return 2;
}

function canonicalMediaKey(url, pageUrl, type) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  try {
    for (const candidate of [raw, pageUrl || '']) {
      if (!candidate) continue;
      const u = new URL(candidate);
      const host = u.hostname.replace(/^www\./i, '').toLowerCase();
      if (host === 'youtube.com' || host === 'm.youtube.com') {
        const v = u.searchParams.get('v');
        if (v) return `yt:${v}`;
        const m = u.pathname.match(/^\/(?:shorts|live|embed)\/([a-zA-Z0-9_-]+)/);
        if (m) return `yt:${m[1]}`;
      }
      if (host === 'youtu.be') {
        const id = u.pathname.split('/').filter(Boolean)[0];
        if (id) return `yt:${id}`;
      }
      if (host === 'x.com' || host === 'twitter.com') {
        const m = u.pathname.match(/\/status\/(\d+)/);
        if (m) return `x:${m[1]}`;
      }
      if (host === 'instagram.com') {
        const m = u.pathname.match(/^\/(?:p|reel|tv)\/([a-zA-Z0-9_-]+)/);
        if (m) return `ig:${m[1]}`;
      }
      if (host === 'tiktok.com') {
        const m = u.pathname.match(/\/video\/(\d+)/);
        if (m) return `tt:${m[1]}`;
      }
    }
  } catch {}

  try {
    const u = new URL(raw);
    const host = u.hostname.replace(/^www\./i, '').toLowerCase();
    const cleanPath = u.pathname.replace(/\/+$/, '');
    const pageKey = (() => {
      try {
        if (!pageUrl) return '';
        const pu = new URL(pageUrl);
        return `${pu.hostname.replace(/^www\./i, '').toLowerCase()}${pu.pathname.replace(/\/+$/, '')}`;
      } catch {
        return '';
      }
    })();

    if (host.endsWith('googlevideo.com')) {
      return pageKey ? `gv:${pageKey}` : `gv:${host}`;
    }

    const isStream =
      type === 'm3u8' ||
      type === 'mpd' ||
      /\.(m3u8|mpd)($|\?)|master\.txt|\/hls\/|\/manifests?\/|\/q\/\d+/i.test(raw);
    if (isStream) {
      const trimmed = cleanPath.split('/').filter(Boolean);
      if (trimmed.length > 0 && /\.(m3u8|mpd|txt)$/i.test(trimmed[trimmed.length - 1])) {
        trimmed.pop();
      }
      while (
        trimmed.length > 1 &&
        /^(?:tracks-[va]\d+|video_\d+|audio_\d+|hls|txt|\d{3,4}p|q|\d+)$/i.test(
          trimmed[trimmed.length - 1]
        )
      ) {
        trimmed.pop();
      }
      const root = `${host}/${trimmed.join('/')}`;
      return pageKey ? `stream:${pageKey}|${root}` : `stream:${root}`;
    }

    const stable = [];
    for (const [k, v] of u.searchParams.entries()) {
      if (!VOLATILE_QS_KEYS.has(k.toLowerCase())) stable.push(`${k}=${v}`);
    }
    stable.sort();
    return `url:${host}${cleanPath}${stable.length ? '?' + stable.join('&') : ''}`;
  } catch {
    return raw.split('?')[0];
  }
}

function isChunkOrSegment(url) {
  if (!url || typeof url !== 'string') return true;
  if (
    url.includes('range=') ||
    url.includes('bytestart=') ||
    url.includes('byteend=') ||
    url.includes('sq=') ||
    url.includes('seq=') ||
    url.includes('segment-') ||
    url.includes('init=') ||
    url.includes('frag=')
  ) {
    return true;
  }
  if (
    /\.(ts|m4s|cmfv|cmfa|fmp4|vtt|srt|woff2?)($|\?)/i.test(url) ||
    /\/(?:seg|chunk|part|frag|media)[-_]?\d+/i.test(url) ||
    /\/init\.(?:mp4|m4s)($|\?)/i.test(url) ||
    /(?:trickplay|storyboard|preroll|vmap|vast|i-?frames?)/i.test(url)
  ) {
    return true;
  }
  if (url.includes('/s/search/audio/') || url.includes('generate_204')) return true;
  return false;
}

function shouldSend(url, pageUrl, type) {
  if (!url || isChunkOrSegment(url)) return false;
  const key = canonicalMediaKey(url, pageUrl, type);
  const prio = streamPriority(url, type);
  const prev = sentUrlCache.get(key);
  const now = Date.now();
  // Aynı kanonik medya 5 dakika içinde tekrar gönderilmesin (ancak alt-varyanttan master'a yükseltme her zaman geçer!)
  if (prev && now - prev.at < 300_000 && prio <= prev.prio) return false;
  sentUrlCache.delete(key);
  sentUrlCache.set(key, { at: now, prio });
  if (sentUrlCache.size > 500) {
    const firstKey = sentUrlCache.keys().next().value;
    if (firstKey) sentUrlCache.delete(firstKey);
  }
  return true;
}

function detectType(url) {
  if (!url) return 'file';
  if (
    url.includes('/q/') ||
    url.includes('master.txt') ||
    url.includes('.m3u8') ||
    url.includes('/hls/')
  )
    return 'm3u8';
  if (url.includes('.mpd')) return 'mpd';
  if (url.includes('videoplayback') || url.includes('googlevideo')) return 'mp4';
  const clean = url.split('?')[0].split('#')[0];
  const lastPart = clean.split('/').pop() || '';
  const m = lastPart.match(/\.([a-z0-9]{2,5})$/i);
  if (m) return m[1].toLowerCase();
  return 'file';
}

function normalizeToMasterPlaylist(url) {
  if (!url || typeof url !== 'string') return url;
  // İmzalı/token'lı manifest URL'lerini (verify=, token=, sig=, expires=, key=) ASLA bozma!
  if (/[?&](?:verify|token|sig|signature|expires|exp|hdnts|hash|auth)=/i.test(url)) {
    return url;
  }
  if (/molystream\.org\/embed\/([a-zA-Z0-9_-]+)($|\?)/i.test(url)) {
    return url.replace(
      /molystream\.org\/embed\/([a-zA-Z0-9_-]+)($|\?)/i,
      'https://dbx.molystream.org/embed/$1/q/1'
    );
  }
  if (/\/(?:txt\/)?[a-zA-Z0-9_.-]*sublist[a-zA-Z0-9_.-]*\.(txt|m3u8)/i.test(url)) {
    return url.replace(
      /\/(?:txt\/)?[a-zA-Z0-9_.-]*sublist[a-zA-Z0-9_.-]*\.(txt|m3u8).*/i,
      '/master.$1'
    );
  }
  if (/\/(?:tracks-[va]\d+|video_\d+|audio_\d+)\/[^/]+\.m3u8/i.test(url)) {
    return url.replace(/\/(?:tracks-[va]\d+|video_\d+|audio_\d+)\/[^/]+\.m3u8.*/i, '/master.m3u8');
  }
  return url;
}

async function loadSettings() {
  try {
    const stored = await chrome.storage.local.get(DEFAULT_SETTINGS);
    settingsCache = {
      captureEnabled: stored.captureEnabled !== false,
      interceptDownloads: stored.interceptDownloads !== false,
      showVideoOverlay: stored.showVideoOverlay !== false,
      autoClearOnNavigate: !!stored.autoClearOnNavigate,
      excludedDomains: Array.isArray(stored.excludedDomains) ? stored.excludedDomains : [],
    };
    if (chrome.storage?.session) {
      const s = await chrome.storage.session.get('lastDesktopSeenAt');
      if (typeof s.lastDesktopSeenAt === 'number' && s.lastDesktopSeenAt > lastDesktopSeenAt) {
        lastDesktopSeenAt = s.lastDesktopSeenAt;
      }
    }
  } catch {}
  return settingsCache;
}

async function persistTabMedia(tabId, list) {
  try {
    if (chrome.storage?.session) {
      await chrome.storage.session.set({ [`tabMedia_${tabId}`]: list });
    }
  } catch {}
}

async function getTabMedia(tabId) {
  if (tabMediaMap.has(tabId)) return tabMediaMap.get(tabId);
  try {
    if (chrome.storage?.session) {
      const key = `tabMedia_${tabId}`;
      const res = await chrome.storage.session.get(key);
      if (Array.isArray(res[key])) {
        tabMediaMap.set(tabId, res[key]);
        return res[key];
      }
    }
  } catch {}
  return [];
}

function recordTabMedia(tabId, entry) {
  if (typeof tabId !== 'number' || tabId < 0) return;
  const list = tabMediaMap.get(tabId) || [];
  const inKey = canonicalMediaKey(entry.url, entry.pageUrl, entry.type);
  const idx = list.findIndex(
    x => x.url === entry.url || canonicalMediaKey(x.url, x.pageUrl, x.type) === inKey
  );
  if (idx === -1) {
    const next = [entry, ...list].slice(0, 25);
    tabMediaMap.set(tabId, next);
    void persistTabMedia(tabId, next);
    void updateBadgeForTab(tabId);
  } else {
    const prev = list[idx];
    const prevPrio = streamPriority(prev.url, prev.type);
    const inPrio = streamPriority(entry.url, entry.type);
    const keepPrevUrl = prevPrio > inPrio;
    // Her zaman en taze başlıklar (onSendHeaders Referer/Origin/Cookie/UA) ile güncelle; master'ı alt-varyantla ezme
    const merged = {
      ...prev,
      ...(keepPrevUrl ? {} : entry),
      url: keepPrevUrl ? prev.url : entry.url,
      rawUrl: keepPrevUrl ? prev.rawUrl : entry.rawUrl,
      referer: entry.referer || prev.referer,
      origin: entry.origin || prev.origin,
      cookie: entry.cookie || prev.cookie,
      userAgent: entry.userAgent || prev.userAgent,
      time: entry.time || prev.time,
    };
    const next = [merged, ...list.filter((_, i) => i !== idx)].slice(0, 25);
    tabMediaMap.set(tabId, next);
    void persistTabMedia(tabId, next);
  }
}

async function updateBadgeForTab(tabId) {
  try {
    if (!chrome.action?.setBadgeText) return;
    if (!settingsCache.captureEnabled) {
      await chrome.action.setBadgeText({ text: 'OFF', tabId });
      await chrome.action.setBadgeBackgroundColor({ color: '#64748b', tabId });
      return;
    }
    const list = typeof tabId === 'number' && tabId >= 0 ? await getTabMedia(tabId) : [];
    const connected = isDesktopConnected();
    if (list.length > 0) {
      await chrome.action.setBadgeText({ text: String(Math.min(99, list.length)), tabId });
      await chrome.action.setBadgeBackgroundColor({
        color: connected ? '#2563eb' : '#d97706',
        tabId,
      });
    } else if (!connected) {
      await chrome.action.setBadgeText({ text: '!', tabId });
      await chrome.action.setBadgeBackgroundColor({ color: '#dc2626', tabId });
    } else {
      await chrome.action.setBadgeText({ text: '', tabId });
    }
  } catch {}
}

async function refreshActiveTabBadge() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id != null) await updateBadgeForTab(tab.id);
  } catch {}
}

// Native Messaging üzerinden sıfır-adım otomatik eşleştirme (2 sn timeout korumalı)
async function tryNativeAutoPair(force = false) {
  if (!chrome.runtime?.sendNativeMessage) return null;
  if (!force && Date.now() - lastTokenAutoFetchAt < 10000) return null;
  lastTokenAutoFetchAt = Date.now();
  return new Promise(resolve => {
    let settled = false;
    const finish = val => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(val);
    };
    const timer = setTimeout(() => finish(null), 2000);
    try {
      chrome.runtime.sendNativeMessage(NM_HOST_NAME, { type: 'get-token' }, async res => {
        if (chrome.runtime.lastError || !res?.token || !/^[a-f0-9]{64}$/.test(res.token)) {
          finish(null);
          return;
        }
        try {
          await chrome.storage.local.set({ pairingToken: res.token });
        } catch {}
        finish(res.token);
      });
    } catch {
      finish(null);
    }
  });
}

function scheduleReconnect() {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void initWebSocket(false);
  }, reconnectDelayMs);
  reconnectDelayMs = Math.min(10000, Math.round(reconnectDelayMs * 1.4));
}

async function initWebSocket(forceReset = false) {
  if (forceReset && socket) {
    try {
      socket.onclose = null;
      socket.onerror = null;
      socket.close();
    } catch {}
    socket = null;
    isConnecting = false;
  }
  if (
    socket &&
    (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)
  ) {
    return;
  }
  if (isConnecting) return;
  isConnecting = true;
  try {
    let { pairingToken = '' } = await chrome.storage.local.get('pairingToken');
    if (!/^[a-f0-9]{64}$/.test(pairingToken)) {
      const autoToken = await tryNativeAutoPair(false);
      if (autoToken) {
        pairingToken = autoToken;
      } else {
        isConnecting = false;
        void refreshActiveTabBadge();
        return;
      }
    }

    const ws = new WebSocket(DESKTOP_WS, ['voltget', 'token.' + pairingToken]);
    socket = ws;

    ws.onopen = () => {
      if (socket !== ws) return;
      isConnecting = false;
      reconnectDelayMs = 2000;
      markDesktopAlive();
      if (keepAliveTimer) clearInterval(keepAliveTimer);
      keepAliveTimer = setInterval(() => {
        if (socket && socket.readyState === WebSocket.OPEN) {
          markDesktopAlive();
          socket.send(JSON.stringify({ type: 'ping' }));
        }
      }, 15000);
      void refreshActiveTabBadge();
      broadcastConnectionState(true);
    };
    ws.onmessage = ev => {
      markDesktopAlive();
      try {
        const msg = JSON.parse(ev.data);
        if (msg?.type === 'pong') return;
      } catch {}
    };
    ws.onclose = () => {
      if (socket === ws) {
        if (keepAliveTimer) clearInterval(keepAliveTimer);
        socket = null;
        isConnecting = false;
        void refreshActiveTabBadge();
        broadcastConnectionState(false);
        scheduleReconnect();
      }
    };
    ws.onerror = () => {
      try {
        ws.close();
      } catch {}
    };
  } catch {
    isConnecting = false;
    scheduleReconnect();
  }
}

// Top-level MV3 alarm dinleyicisi (Service Worker uyandığında güvenle yakalar)
if (chrome.alarms?.onAlarm) {
  chrome.alarms.onAlarm.addListener(alarm => {
    if (alarm?.name === 'voltget-keepalive') {
      void loadSettings().then(() => {
        void initWebSocket(false);
        void refreshActiveTabBadge();
      });
    }
  });
}

function ensureKeepAliveAlarm() {
  try {
    chrome.alarms?.create('voltget-keepalive', { periodInMinutes: 1 });
  } catch {}
}

chrome.storage.local.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' });
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  let settingsChanged = false;
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (changes[key]) {
      settingsCache[key] = changes[key].newValue;
      settingsChanged = true;
    }
  }
  if (settingsChanged) {
    void refreshActiveTabBadge();
    notifyContentScriptsSettings();
  }
  if (changes.pairingToken) {
    reconnectDelayMs = 2000;
    void initWebSocket(true);
  }
});

// Sekme olayları ve autoClearOnNavigate
chrome.tabs.onActivated.addListener(({ tabId }) => {
  void updateBadgeForTab(tabId);
});

chrome.tabs.onRemoved.addListener(tabId => {
  tabMediaMap.delete(tabId);
  tabMaybeMap.delete(tabId);
  tabLastDomainMap.delete(tabId);
  try {
    chrome.storage?.session?.remove(`tabMedia_${tabId}`);
  } catch {}
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  // Her sayfa yenileme (F5) veya yeni sayfaya geçişte eski/süresi dolmuş token'lı akışları hemen temizle!
  if (changeInfo.status === 'loading') {
    tabMediaMap.delete(tabId);
    tabMaybeMap.delete(tabId);
    try {
      chrome.storage?.session?.remove(`tabMedia_${tabId}`);
    } catch {}
    if (changeInfo.url) {
      const newDom = cleanDomain(changeInfo.url);
      const prevDom = tabLastDomainMap.get(tabId);
      if (prevDom && newDom && prevDom !== newDom && settingsCache.autoClearOnNavigate) {
        try {
          const { items = [] } = await chrome.storage.local.get('items');
          const kept = items.filter(
            i => cleanDomain(i.pageUrl) !== prevDom && cleanDomain(i.tabUrl || '') !== prevDom
          );
          await chrome.storage.local.set({ items: kept });
        } catch {}
      }
      if (newDom) tabLastDomainMap.set(tabId, newDom);
    }
    void updateBadgeForTab(tabId);
  } else if (changeInfo.status === 'complete' && tab?.id != null) {
    void updateBadgeForTab(tab.id);
  }
});

async function sendToVoltGet(data, opts = {}) {
  if (!data?.url) return { ok: false, reason: 'missing_url' };
  const rawUrl = data.rawUrl || data.url;
  data.url = normalizeToMasterPlaylist(data.url);
  const userInitiated = !!opts.userInitiated || !!data.userInitiated;

  if (!userInitiated) {
    if (!settingsCache.captureEnabled) return { ok: false, reason: 'paused' };
    if (isDomainExcluded(data.pageUrl || data.url)) return { ok: false, reason: 'excluded' };
    if (!opts.force && !shouldSend(data.url, data.pageUrl, data.type))
      return { ok: false, reason: 'deduped' };
  }

  let cookieHeader = typeof data.cookie === 'string' && data.cookie ? data.cookie : '';
  if (!cookieHeader) {
    try {
      const isYouTube =
        (data.url && /youtube\.com|youtu\.be|googlevideo\.com/i.test(data.url)) ||
        (data.pageUrl && /youtube\.com|youtu\.be/i.test(data.pageUrl));
      if (!isYouTube) {
        const cookies = await chrome.cookies.getAll({ domain: new URL(data.url).hostname });
        if (cookies?.length) {
          cookieHeader = cookies.map(c => `${c.name}=${c.value}`).join('; ');
        } else if (data.pageUrl) {
          const pageCookies = await chrome.cookies.getAll({ url: data.pageUrl });
          if (pageCookies?.length) {
            cookieHeader = pageCookies.map(c => `${c.name}=${c.value}`).join('; ');
          }
        }
      }
    } catch {}
  }

  const safePageUrl =
    typeof data.pageUrl === 'string' && /^https?:\/\//i.test(data.pageUrl) ? data.pageUrl : '';
  const safeReferer =
    typeof data.referer === 'string' && /^https?:\/\//i.test(data.referer)
      ? data.referer
      : undefined;
  const safeOrigin =
    typeof data.origin === 'string' && /^https?:\/\//i.test(data.origin) ? data.origin : undefined;
  const safeUserAgent =
    typeof data.userAgent === 'string' && data.userAgent.trim()
      ? data.userAgent.trim()
      : typeof navigator !== 'undefined' && navigator.userAgent
        ? navigator.userAgent
        : undefined;
  const payload = {
    url: data.url,
    rawUrl: typeof rawUrl === 'string' && /^https?:\/\//i.test(rawUrl) ? rawUrl : undefined,
    pageUrl: safePageUrl,
    referer: safeReferer,
    origin: safeOrigin,
    userAgent: safeUserAgent,
    title: typeof data.title === 'string' ? data.title : undefined,
    filename: typeof data.filename === 'string' ? data.filename : undefined,
    type: typeof data.type === 'string' ? data.type : detectType(data.url),
    fileSize: typeof data.fileSize === 'number' ? data.fileSize : undefined,
    asAudio: !!data.asAudio,
    isGenericDownload: !!data.isGenericDownload,
    cookie: cookieHeader,
    userInitiated,
    showDialog: !!data.showDialog,
  };

  let { pairingToken = '' } = await chrome.storage.local.get('pairingToken');
  if (!/^[a-f0-9]{64}$/.test(pairingToken)) {
    const autoToken = await tryNativeAutoPair(userInitiated);
    if (autoToken) pairingToken = autoToken;
  }

  let sent = false;
  let failReason = 'offline';

  // Kullanıcı tetikli indirmelerde ÖNCE HTTP POST /sniff (sunucudan gerçek 200 OK onayı al!)
  // Arka plan yakalamalarında ÖNCE WebSocket (düşük gecikme)
  const tryHttpPost = async () => {
    if (!/^[a-f0-9]{64}$/.test(pairingToken)) return false;
    try {
      const response = await fetchWithTimeout(
        `${DESKTOP_HOST}/sniff`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer ' + pairingToken,
          },
          body: JSON.stringify(payload),
        },
        4000
      );
      if (response.ok) {
        markDesktopAlive();
        void initWebSocket(false);
        return true;
      }
      if (response.status === 401) {
        failReason = 'unauthorized';
        const refreshed = await tryNativeAutoPair(true);
        if (refreshed) {
          const retry = await fetchWithTimeout(
            `${DESKTOP_HOST}/sniff`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + refreshed },
              body: JSON.stringify(payload),
            },
            4000
          );
          if (retry.ok) {
            markDesktopAlive();
            void initWebSocket(true);
            return true;
          }
        }
      } else {
        failReason = 'rejected';
      }
    } catch {
      failReason = 'offline';
    }
    return false;
  };

  const tryWsSend = () => {
    if (socket && socket.readyState === WebSocket.OPEN) {
      try {
        socket.send(JSON.stringify({ type: 'sniffed-url', data: payload }));
        markDesktopAlive();
        return true;
      } catch {}
    }
    return false;
  };

  if (userInitiated) {
    sent = await tryHttpPost();
    if (!sent && failReason !== 'unauthorized') {
      sent = tryWsSend();
    }
  } else {
    sent = tryWsSend();
    if (!sent) {
      sent = await tryHttpPost();
    }
  }

  if (!sent && !/^[a-f0-9]{64}$/.test(pairingToken)) {
    const probe = await probeDesktop('');
    failReason = probe.appRunning ? 'unauthorized' : 'offline';
  }

  // 3. Yedek: Native Messaging
  if (!sent && chrome.runtime?.sendNativeMessage) {
    try {
      const res = await new Promise(resolve => {
        const t = setTimeout(() => resolve(null), 2000);
        chrome.runtime.sendNativeMessage(
          NM_HOST_NAME,
          { type: 'download-request', data: payload, token: pairingToken },
          response => {
            clearTimeout(t);
            if (chrome.runtime.lastError) resolve(null);
            else resolve(response);
          }
        );
      });
      if (res?.success) {
        sent = true;
        markDesktopAlive();
      }
    } catch {}
  }

  try {
    const { items = [] } = await chrome.storage.local.get('items');
    const inKey = canonicalMediaKey(payload.url, payload.pageUrl, payload.type);
    const inPrio = streamPriority(payload.url, payload.type);
    const existingIdx = items.findIndex(
      x =>
        x.url === payload.url || canonicalMediaKey(x.url, x.pageUrl || x.tabUrl, x.type) === inKey
    );
    let itemToStore = {
      ...payload,
      time: new Date().toLocaleTimeString(),
      tabUrl: data.pageUrl,
    };
    if (existingIdx !== -1) {
      const prev = items[existingIdx];
      const prevPrio = streamPriority(prev.url, prev.type);
      if (prevPrio > inPrio) {
        itemToStore = {
          ...prev,
          referer: payload.referer || prev.referer,
          origin: payload.origin || prev.origin,
          cookie: payload.cookie || prev.cookie,
          userAgent: payload.userAgent || prev.userAgent,
          time: new Date().toLocaleTimeString(),
        };
      }
      items.splice(existingIdx, 1);
    }
    items.unshift(itemToStore);
    await chrome.storage.local.set({ items: items.slice(0, 80) });
  } catch {}

  return { ok: sent, reason: sent ? 'sent' : failReason };
}

async function openOrFocusDesktopApp() {
  const { pairingToken = '' } = await chrome.storage.local.get('pairingToken');
  if (/^[a-f0-9]{64}$/.test(pairingToken)) {
    try {
      const r = await fetchWithTimeout(
        `${DESKTOP_HOST}/focus`,
        {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + pairingToken },
        },
        2000
      );
      if (r.ok) {
        markDesktopAlive();
        return { ok: true, method: 'http' };
      }
      // Eski masaüstü sürümünde /focus yoksa /status ile açık olduğunu doğrula
      const s = await fetchWithTimeout(
        `${DESKTOP_HOST}/status`,
        { headers: { Authorization: 'Bearer ' + pairingToken } },
        1500
      );
      if (s.ok) {
        markDesktopAlive();
        return { ok: true, method: 'status' };
      }
    } catch {}
  }
  if (chrome.runtime?.sendNativeMessage) {
    const nmRes = await new Promise(resolve => {
      const t = setTimeout(() => resolve(null), 2000);
      try {
        chrome.runtime.sendNativeMessage(NM_HOST_NAME, { type: 'focus-app' }, res => {
          clearTimeout(t);
          if (chrome.runtime.lastError) resolve(null);
          else resolve(res);
        });
      } catch {
        clearTimeout(t);
        resolve(null);
      }
    });
    if (nmRes?.success) return { ok: true, method: 'native' };
  }
  return { ok: false, protocolUrl: 'voltget://focus' };
}

function recordSniffedNetworkMedia(details, detectedType, headerMeta, isMediaFlag) {
  const rawUrl = details.url;
  const normalizedUrl = normalizeToMasterPlaylist(rawUrl);
  const urlMeta = sentHeadersByUrl.get(rawUrl) || sentHeadersByUrl.get(normalizedUrl);
  const effectiveMeta = headerMeta || urlMeta;
  const referer = effectiveMeta?.referer || details.initiator || '';
  const origin =
    effectiveMeta?.origin ||
    (() => {
      try {
        return referer ? new URL(referer).origin : '';
      } catch {
        return '';
      }
    })();
  const cookie = effectiveMeta?.cookie || '';
  const userAgent =
    effectiveMeta?.userAgent ||
    (typeof navigator !== 'undefined' && navigator.userAgent ? navigator.userAgent : '');
  const frameId = typeof details.frameId === 'number' ? details.frameId : 0;
  const mediaEntry = {
    url: normalizedUrl,
    rawUrl,
    type: detectedType,
    frameId,
    referer,
    origin,
    cookie,
    userAgent,
    time: Date.now(),
  };

  if (isMediaFlag) {
    lastSniffedStream = mediaEntry;
    const existingIdx = globalMediaHistory.findIndex(x => x.url === normalizedUrl);
    if (existingIdx !== -1) {
      globalMediaHistory[existingIdx] = mediaEntry;
    } else {
      globalMediaHistory.unshift(mediaEntry);
      if (globalMediaHistory.length > 40) globalMediaHistory.pop();
    }
  }

  if (details.tabId >= 0) {
    recordTabMedia(details.tabId, mediaEntry);
  }

  if (details.initiator && isMediaFlag) {
    const initDom = cleanDomain(details.initiator);
    if (initDom) {
      const idlist = domainMediaMap.get(initDom) || [];
      if (!idlist.some(x => x.url === normalizedUrl)) {
        domainMediaMap.set(initDom, [mediaEntry, ...idlist].slice(0, 20));
      }
    }
  }

  if (details.tabId >= 0) {
    chrome.tabs.get(details.tabId, tab => {
      if (chrome.runtime.lastError) return;
      const pageUrl = tab?.url || '';
      if (isDomainExcluded(pageUrl)) return;
      const dom = cleanDomain(pageUrl);
      if (dom && isMediaFlag) {
        const dlist = domainMediaMap.get(dom) || [];
        if (!dlist.some(x => x.url === normalizedUrl)) {
          domainMediaMap.set(dom, [mediaEntry, ...dlist].slice(0, 20));
        }
      }
      const targetUrl = VIDEO_PORTAL_RE.test(pageUrl) ? pageUrl : normalizedUrl;
      void sendToVoltGet(
        {
          url: targetUrl,
          rawUrl,
          referer,
          origin,
          cookie,
          userAgent,
          type: detectedType,
          pageUrl,
          title: tab?.title || '',
        },
        { userInitiated: false }
      );
    });
  }
}

// MDM tekniği: text/plain veya octet-stream manifest adaylarının ilk 4 KB'ını okuyup #EXTM3U / <MPD doğrula
async function sniffManifestKind(url) {
  let reader = null;
  try {
    const r = await fetchWithTimeout(url, { credentials: 'include' }, 4500);
    if (!r.ok) return '';
    if (!r.body || !r.body.getReader) {
      const txt = (await r.text())
        .slice(0, 4096)
        .replace(/^\uFEFF/, '')
        .trimStart();
      if (txt.startsWith('#EXTM3U')) return 'm3u8';
      if (/<MPD[\s>]/i.test(txt)) return 'mpd';
      return '';
    }
    reader = r.body.getReader();
    const dec = new TextDecoder();
    let text = '';
    while (text.length < 4096) {
      const { done, value } = await reader.read();
      if (done) break;
      text += dec.decode(value, { stream: true });
    }
    const clean = text.replace(/^\uFEFF/, '').trimStart();
    if (clean.startsWith('#EXTM3U')) {
      // MDM fix-hls-preview-and-master: hover önizleme (#EXT-X-I-FRAMES-ONLY) listelerini asıl video sayma
      if (/#EXT-X-I-FRAMES-ONLY/i.test(clean)) return '';
      return 'm3u8';
    }
    if (/<MPD[\s>]/i.test(clean)) return 'mpd';
    return '';
  } catch {
    return '';
  } finally {
    if (reader) {
      try {
        await reader.cancel();
      } catch {}
    }
  }
}

async function sniffTabMaybeManifests(tabId, preferredFrameId) {
  if (typeof tabId !== 'number' || tabId < 0) return;
  const list = tabMaybeMap.get(tabId);
  if (!list || !list.length) return;
  const candidates = list.slice(0, 8);
  tabMaybeMap.set(tabId, list.slice(8));
  // Önce tıklanan iframe'in adaylarını kontrol et
  candidates.sort((a, b) => {
    const am = a.frameId === preferredFrameId ? 0 : 1;
    const bm = b.frameId === preferredFrameId ? 0 : 1;
    return am - bm;
  });
  await Promise.all(
    candidates.map(async cand => {
      const kind = await sniffManifestKind(cand.url);
      if (kind) {
        recordSniffedNetworkMedia(
          { url: cand.url, tabId, frameId: cand.frameId, initiator: cand.initiator },
          kind,
          cand.meta,
          true
        );
      }
    })
  );
}

// 1. MDM tekniği: onSendHeaders ile tarayıcının tam gönderdiği Referer, Origin, Cookie (partitioned dahil!) ve User-Agent'ı yakala
try {
  const onSendHeaders = details => {
    if (!settingsCache.captureEnabled) return;
    if (!details.requestId || !Array.isArray(details.requestHeaders)) return;
    let referer = '';
    let origin = '';
    let cookie = '';
    let userAgent = '';
    for (const h of details.requestHeaders) {
      const n = (h.name || '').toLowerCase();
      if (n === 'referer') referer = h.value || '';
      else if (n === 'origin') origin = h.value || '';
      else if (n === 'cookie') cookie = h.value || '';
      else if (n === 'user-agent') userAgent = h.value || '';
    }
    if (referer || origin || cookie || userAgent) {
      const entry = {
        referer,
        origin,
        cookie,
        userAgent,
        at: Date.now(),
      };
      requestHeaderMeta.delete(details.requestId);
      requestHeaderMeta.set(details.requestId, entry);
      if (requestHeaderMeta.size > 512) {
        const firstKey = requestHeaderMeta.keys().next().value;
        if (firstKey) requestHeaderMeta.delete(firstKey);
      }
      if (details.url) {
        sentHeadersByUrl.delete(details.url);
        sentHeadersByUrl.set(details.url, entry);
        if (sentHeadersByUrl.size > 256) {
          const firstUrl = sentHeadersByUrl.keys().next().value;
          if (firstUrl) sentHeadersByUrl.delete(firstUrl);
        }
      }
    }
  };
  const headerHook = chrome.webRequest.onSendHeaders || chrome.webRequest.onBeforeSendHeaders;
  try {
    headerHook.addListener(onSendHeaders, { urls: ['<all_urls>'] }, [
      'requestHeaders',
      'extraHeaders',
    ]);
  } catch {
    headerHook.addListener(onSendHeaders, { urls: ['<all_urls>'] }, ['requestHeaders']);
  }
} catch {}

// 2. Doğrudan dosya (belge/arşiv/kurulum) isteklerini URL'den yakala;
// Medya akışlarını (HLS/DASH/MP4) ise onSendHeaders + 200 OK yanıtı geldikten SONRA onHeadersReceived içinde yakala
// (böylece gerçek Referer, Origin, Cookie ve User-Agent başlıkları her zaman eksiksiz eşleşir!).
chrome.webRequest.onBeforeRequest.addListener(
  details => {
    if (!settingsCache.captureEnabled) return;
    const url = details.url;
    if (!url || url.length < 20) return;
    if (isChunkOrSegment(url)) return;
    if (EXCLUDE.test(url)) return;
    if (['stylesheet', 'image', 'font', 'ping', 'script'].includes(details.type)) return;

    const isFile = DOC_PAT.test(url) || ARCHIVE_PAT.test(url) || INSTALLER_PAT.test(url);
    if (!isFile) return;
    // KRİTİK: master.txt / playlist.txt / fastplay / manifests gibi gizli HLS akışları .txt yüzünden
    // onBeforeRequest'te (onSendHeaders'tan ÖNCE!) yakalanmamalı — onHeadersReceived'e bırak!
    if (
      SITE_CDN.test(url) ||
      MEDIA_PAT.test(url) ||
      /(?:master|playlist|index|manifest|sublist)[^/]*\.txt($|\?)/i.test(url)
    ) {
      return;
    }

    const detectedType = detectType(url);
    recordSniffedNetworkMedia(
      details,
      detectedType,
      requestHeaderMeta.get(details.requestId),
      false
    );
  },
  { urls: ['<all_urls>'] }
);

// 3. Başarılı (200-299) medya akışı yakalama: URL deseni + MIME Content-Type + gizli text/plain (.txt) manifest adayları
// Bu aşamada onSendHeaders zaten çalışmış olduğundan requestHeaderMeta GERÇEK Referer/Origin/Cookie/UA taşır!
try {
  chrome.webRequest.onHeadersReceived.addListener(
    details => {
      if (!settingsCache.captureEnabled) return;
      if (!details.url || details.url.length < 20) return;
      if (details.statusCode < 200 || details.statusCode >= 300) return;
      if (isChunkOrSegment(details.url) || EXCLUDE.test(details.url)) return;
      if (['stylesheet', 'image', 'font', 'ping', 'script'].includes(details.type)) return;
      if (/\/video\/\d+/i.test(details.url) && !MEDIA_PAT.test(details.url)) return;

      const meta = requestHeaderMeta.get(details.requestId);
      let contentType = '';
      let contentLength = 0;
      for (const h of details.responseHeaders || []) {
        const n = (h.name || '').toLowerCase();
        if (n === 'content-type') contentType = (h.value || '').toLowerCase();
        else if (n === 'content-length') contentLength = parseInt(h.value || '0', 10) || 0;
      }

      const urlIsMedia = MEDIA_PAT.test(details.url) || SITE_CDN.test(details.url);
      let detectedType = '';

      if (
        contentType.includes('application/vnd.apple.mpegurl') ||
        contentType.includes('application/x-mpegurl') ||
        contentType.includes('audio/mpegurl') ||
        contentType.includes('audio/x-mpegurl')
      ) {
        detectedType = 'm3u8';
      } else if (contentType.includes('application/dash+xml')) {
        detectedType = 'mpd';
      } else if (
        (contentType.includes('video/mp4') ||
          contentType.includes('video/webm') ||
          contentType.includes('video/x-matroska')) &&
        (contentLength === 0 || contentLength > 300_000)
      ) {
        detectedType = contentType.includes('webm')
          ? 'webm'
          : contentType.includes('matroska')
            ? 'mkv'
            : 'mp4';
      } else if (urlIsMedia && !contentType.includes('text/html')) {
        detectedType = detectType(normalizeToMasterPlaylist(details.url));
      } else if (
        details.tabId >= 0 &&
        (details.type === 'xmlhttprequest' || details.type === 'other') &&
        (contentType.includes('text/plain') ||
          contentType.includes('application/octet-stream') ||
          contentType.includes('text/xml')) &&
        contentLength > 0 &&
        contentLength < 512_000 &&
        details.statusCode !== 206
      ) {
        const existing = tabMaybeMap.get(details.tabId) || [];
        if (!existing.some(m => m.url === details.url)) {
          tabMaybeMap.set(
            details.tabId,
            [
              {
                url: details.url,
                frameId: typeof details.frameId === 'number' ? details.frameId : 0,
                mime: contentType,
                initiator: details.initiator || '',
                meta,
                time: Date.now(),
              },
              ...existing,
            ].slice(0, 15)
          );
        }
        return;
      }

      if (!detectedType) return;
      recordSniffedNetworkMedia(details, detectedType, meta, true);
    },
    { urls: ['<all_urls>'] },
    ['responseHeaders']
  );
} catch {}

function pickBestStreamFromList(list, preferredFrameId) {
  if (!list || !list.length) return null;
  if (typeof preferredFrameId === 'number' && preferredFrameId > 0) {
    const frameList = list.filter(x => x.frameId === preferredFrameId);
    if (frameList.length > 0) {
      const frameBest = pickBestStreamFromList(frameList, -1);
      if (frameBest) return frameBest;
    }
  }
  const PREVIEW_RE = /(?:iframe|trickplay|preview|thumb|sprite|storyboard|teaser|preroll)/i;
  const realList = list.filter(x => !PREVIEW_RE.test(x.url || ''));
  const pool = realList.length > 0 ? realList : list;

  const master = pool.find(x => /master\.(txt|m3u8)|manifest\.mpd|\/q\/\d+/i.test(x.url));
  if (master) return master;
  const mimeM3u8 = pool.find(x => x.type === 'm3u8' && !/(?:_aud|audio|tracks-a)/i.test(x.url));
  if (mimeM3u8) return mimeM3u8;
  const mainPlaylist = pool.find(
    x => /(playlist|index)\.m3u8/i.test(x.url) && !/(?:video|audio|_vid|_aud|tracks-v)/i.test(x.url)
  );
  if (mainPlaylist) return mainPlaylist;
  const mp4 = pool.find(
    x =>
      (x.type === 'mp4' || /\.mp4($|\?)/i.test(x.url)) && !/frag|segment|part|f[0-9]+/i.test(x.url)
  );
  if (mp4) return mp4;
  const anyM3u8 = pool.find(
    x =>
      (x.type === 'm3u8' || x.url.includes('.m3u8') || x.url.includes('/q/')) &&
      !/(?:_aud|audio)/i.test(x.url)
  );
  if (anyM3u8) return anyM3u8;
  return pool[0];
}

// Mesajlaşma (Content script + Popup) — tüm async handler'lar güvenli try/catch ile sarılı
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'get_content_settings') {
    (async () => {
      try {
        await loadSettings();
        const pageUrl = msg.pageUrl || sender?.tab?.url || '';
        const overlayEnabled =
          settingsCache.captureEnabled !== false &&
          settingsCache.showVideoOverlay !== false &&
          !isDomainExcluded(pageUrl);
        sendResponse({ overlayEnabled });
      } catch {
        sendResponse({ overlayEnabled: true });
      }
    })();
    return true;
  }

  if (msg?.type === 'get_state') {
    (async () => {
      try {
        await loadSettings();
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        const curDomain = cleanDomain(tab?.url || '');
        const probe = await probeDesktop();
        sendResponse({
          appRunning: probe.appRunning,
          connected: probe.connected,
          needsPairing: probe.needsPairing,
          hasToken: probe.hasToken,
          settings: settingsCache,
          currentDomain: curDomain,
          domainExcluded: isDomainExcluded(curDomain),
        });
      } catch {
        sendResponse({
          appRunning: false,
          connected: false,
          needsPairing: true,
          hasToken: false,
          settings: settingsCache,
          currentDomain: '',
          domainExcluded: false,
        });
      }
    })();
    return true;
  }

  if (msg?.type === 'reconnect_ws') {
    (async () => {
      try {
        if (typeof msg.token === 'string' && /^[a-f0-9]{64}$/.test(msg.token)) {
          await chrome.storage.local.set({ pairingToken: msg.token });
        }
        reconnectDelayMs = 2000;
        const probe = await probeDesktop(msg.token);
        if (probe.connected) {
          await initWebSocket(true);
        }
        sendResponse(probe);
      } catch {
        sendResponse({ appRunning: false, connected: false, needsPairing: true });
      }
    })();
    return true;
  }

  if (msg?.type === 'auto_pair') {
    (async () => {
      try {
        const token = await tryNativeAutoPair(true);
        if (token) {
          reconnectDelayMs = 2000;
          await initWebSocket(true);
          const probe = await probeDesktop(token);
          sendResponse({ ok: probe.connected, ...probe });
        } else {
          sendResponse({ ok: false });
        }
      } catch {
        sendResponse({ ok: false });
      }
    })();
    return true;
  }

  if (msg?.type === 'open_desktop_app') {
    openOrFocusDesktopApp()
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false, protocolUrl: 'voltget://focus' }));
    return true;
  }

  if (msg?.type === 'update_settings') {
    (async () => {
      try {
        const patch = msg.patch || {};
        const next = { ...settingsCache, ...patch };
        settingsCache = next;
        await chrome.storage.local.set(patch);
        await refreshActiveTabBadge();
        notifyContentScriptsSettings();
        sendResponse({ ok: true, settings: next });
      } catch {
        sendResponse({ ok: false, settings: settingsCache });
      }
    })();
    return true;
  }

  if (msg?.type === 'toggle_domain_exclude') {
    (async () => {
      try {
        const dom = cleanDomain(msg.domain?.includes('://') ? msg.domain : `https://${msg.domain}`);
        if (!dom) {
          sendResponse({ ok: false });
          return;
        }
        const list = new Set(settingsCache.excludedDomains || []);
        let excluded = false;
        if (list.has(dom)) {
          list.delete(dom);
          excluded = false;
        } else {
          list.add(dom);
          excluded = true;
        }
        const nextList = [...list];
        settingsCache.excludedDomains = nextList;
        await chrome.storage.local.set({ excludedDomains: nextList });
        notifyContentScriptsSettings();
        sendResponse({ ok: true, excluded, excludedDomains: nextList });
      } catch {
        sendResponse({ ok: false });
      }
    })();
    return true;
  }

  if (msg?.type === 'batch_download') {
    (async () => {
      try {
        const entries = Array.isArray(msg.items) ? msg.items : [];
        let sentCount = 0;
        let lastReason = 'offline';
        for (const it of entries) {
          const itemToSend = {
            ...it,
            userInitiated: true,
            showDialog: false,
          };
          if (it.pageUrl && VIDEO_PORTAL_RE.test(it.pageUrl)) {
            itemToSend.url = it.pageUrl;
          }
          const res = await sendToVoltGet(itemToSend, { force: true, userInitiated: true });
          if (res.ok) sentCount++;
          else if (res.reason) lastReason = res.reason;
        }
        sendResponse({ ok: sentCount > 0, sentCount, total: entries.length, reason: lastReason });
      } catch {
        sendResponse({ ok: false, sentCount: 0, total: 0, reason: 'offline' });
      }
    })();
    return true;
  }

  if (msg?.type === 'get_best_stream') {
    (async () => {
      try {
        const tabId = sender?.tab?.id;
        const frameId = typeof sender?.frameId === 'number' ? sender.frameId : -1;
        const pageUrl = msg.pageUrl || sender?.tab?.url || '';
        const dom = cleanDomain(pageUrl);
        let candidate = null;
        if (tabId != null) {
          let list = await getTabMedia(tabId);
          candidate = pickBestStreamFromList(list, frameId);
          if (!candidate) {
            await sniffTabMaybeManifests(tabId, frameId);
            list = await getTabMedia(tabId);
            candidate = pickBestStreamFromList(list, frameId);
          }
        }
        if (!candidate && dom && domainMediaMap.has(dom)) {
          candidate = pickBestStreamFromList(domainMediaMap.get(dom), frameId);
        }
        if (!candidate && globalMediaHistory.length) {
          candidate = pickBestStreamFromList(globalMediaHistory, frameId);
        }
        if (!candidate && lastSniffedStream && Date.now() - lastSniffedStream.time < 300000) {
          candidate = lastSniffedStream;
        }
        if (candidate?.url) {
          candidate = { ...candidate, url: normalizeToMasterPlaylist(candidate.url) };
        }
        sendResponse(candidate || null);
      } catch {
        sendResponse(null);
      }
    })();
    return true;
  }

  if (msg?.type === 'sniffed') {
    const cleanUrl = normalizeToMasterPlaylist(msg.data?.url);
    const cleanData = { ...msg.data, url: cleanUrl };
    if (sender?.tab?.id != null) {
      recordTabMedia(sender.tab.id, { url: cleanUrl, type: cleanData.type, time: Date.now() });
    }
    void sendToVoltGet(cleanData, { userInitiated: false });
    return false;
  }

  if (msg?.type === 'alt_bypass') {
    const now = Date.now();
    altBypassState.lastAt = now;
    if (typeof msg.url === 'string' && msg.url) {
      altBypassState.urls.set(msg.url.split('#')[0], now);
      if (altBypassState.urls.size > 40) {
        const firstKey = altBypassState.urls.keys().next().value;
        if (firstKey) altBypassState.urls.delete(firstKey);
      }
    }
    sendResponse({ ok: true });
    return false;
  }

  if (msg?.type === 'get_overlay_prefs') {
    (async () => {
      try {
        const dom = cleanDomain(msg.domain || sender?.tab?.url || '');
        const key = dom ? `overlayPos_${dom}` : '';
        const res = await chrome.storage.local.get(
          key ? [key, 'hideOverlayInFullscreen'] : ['hideOverlayInFullscreen']
        );
        sendResponse({
          corner: (key && res[key]) || 'outside-top-right',
          hideInFullscreen: !!res.hideOverlayInFullscreen,
        });
      } catch {
        sendResponse({ corner: 'outside-top-right', hideInFullscreen: false });
      }
    })();
    return true;
  }

  if (msg?.type === 'set_overlay_prefs') {
    (async () => {
      try {
        const patch = {};
        const dom = cleanDomain(msg.domain || sender?.tab?.url || '');
        if (dom && typeof msg.corner === 'string') {
          patch[`overlayPos_${dom}`] = msg.corner;
        }
        if (typeof msg.hideInFullscreen === 'boolean') {
          patch.hideOverlayInFullscreen = msg.hideInFullscreen;
        }
        if (Object.keys(patch).length > 0) {
          await chrome.storage.local.set(patch);
        }
        sendResponse({ ok: true });
      } catch {
        sendResponse({ ok: false });
      }
    })();
    return true;
  }

  if (msg?.type === 'video_lookup') {
    (async () => {
      try {
        let token = (await chrome.storage.local.get('pairingToken')).pairingToken || '';
        if (!token) token = (await tryNativeAutoPair(false)) || '';
        if (!token) {
          sendResponse({ ok: false, reason: 'unauthorized' });
          return;
        }
        const targetUrl = normalizeToMasterPlaylist(msg.url || '');
        if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
          sendResponse({ ok: false, reason: 'invalid_url' });
          return;
        }
        const r = await fetchWithTimeout(
          `${DESKTOP_HOST}/video-lookup`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer ' + token,
            },
            body: JSON.stringify({
              url: targetUrl,
              pageUrl: msg.pageUrl || sender?.tab?.url || '',
              title: msg.title || '',
            }),
          },
          28000
        );
        if (r.status === 401) {
          sendResponse({ ok: false, reason: 'unauthorized' });
          return;
        }
        if (!r.ok) {
          sendResponse({ ok: false, reason: 'error' });
          return;
        }
        markDesktopAlive();
        const json = await r.json();
        sendResponse(json);
      } catch {
        sendResponse({ ok: false, reason: 'offline' });
      }
    })();
    return true;
  }

  if (msg?.type === 'quick_download') {
    (async () => {
      try {
        let token = (await chrome.storage.local.get('pairingToken')).pairingToken || '';
        if (!token) token = (await tryNativeAutoPair(false)) || '';
        if (!token) {
          sendResponse({ ok: false, reason: 'unauthorized' });
          return;
        }
        const payload = { ...(msg.data || {}) };
        const isVideoPortal =
          VIDEO_PORTAL_RE.test(payload.pageUrl || '') ||
          VIDEO_PORTAL_RE.test(payload.url || '') ||
          (payload.url && payload.url.includes('googlevideo.com'));
        const isDirectMedia =
          /\.(m3u8|mpd|mp4|webm|mkv|avi|mp3|m4a)($|\?)/i.test(payload.url || '') ||
          (payload.url || '').includes('master.txt') ||
          (payload.url || '').includes('/q/');
        const tabId = sender?.tab?.id;
        const frameId = typeof sender?.frameId === 'number' ? sender.frameId : -1;
        const dom = cleanDomain(payload.pageUrl || sender?.tab?.url || '');
        const findCapturedMeta = async targetUrl => {
          const allLists = [];
          if (tabId != null) allLists.push(await getTabMedia(tabId));
          if (dom && domainMediaMap.has(dom)) allLists.push(domainMediaMap.get(dom));
          allLists.push(globalMediaHistory);
          if (targetUrl) {
            for (const list of allLists) {
              const exact = (list || []).find(x => x.url === targetUrl || x.rawUrl === targetUrl);
              if (exact) return exact;
            }
          }
          return null;
        };
        if (!isVideoPortal && !isDirectMedia) {
          let candidate = null;
          if (tabId != null) {
            candidate = pickBestStreamFromList(await getTabMedia(tabId), frameId);
            if (!candidate) {
              await sniffTabMaybeManifests(tabId, frameId);
              candidate = pickBestStreamFromList(await getTabMedia(tabId), frameId);
            }
          }
          if (!candidate && dom && domainMediaMap.has(dom)) {
            candidate = pickBestStreamFromList(domainMediaMap.get(dom), frameId);
          }
          if (!candidate && lastSniffedStream && Date.now() - lastSniffedStream.time < 300000) {
            candidate = lastSniffedStream;
          }
          if (candidate?.url) {
            payload.rawUrl = candidate.rawUrl || candidate.url;
            payload.url = candidate.url;
            if (candidate.type && !payload.type) payload.type = candidate.type;
            if (candidate.referer && !payload.referer) payload.referer = candidate.referer;
            if (candidate.origin && !payload.origin) payload.origin = candidate.origin;
            if (candidate.cookie && !payload.cookie) payload.cookie = candidate.cookie;
            if (candidate.userAgent && !payload.userAgent) payload.userAgent = candidate.userAgent;
          }
        } else if (!isVideoPortal && payload.url && (!payload.referer || !payload.cookie)) {
          const exact = await findCapturedMeta(payload.url);
          if (exact) {
            if (exact.rawUrl && !payload.rawUrl) payload.rawUrl = exact.rawUrl;
            if (exact.type && !payload.type) payload.type = exact.type;
            if (exact.referer && !payload.referer) payload.referer = exact.referer;
            if (exact.origin && !payload.origin) payload.origin = exact.origin;
            if (exact.cookie && !payload.cookie) payload.cookie = exact.cookie;
            if (exact.userAgent && !payload.userAgent) payload.userAgent = exact.userAgent;
          }
        }
        payload.rawUrl = payload.rawUrl || payload.url || '';
        payload.url = normalizeToMasterPlaylist(payload.url || '');
        if (!payload.userAgent && typeof navigator !== 'undefined' && navigator.userAgent) {
          payload.userAgent = navigator.userAgent;
        }
        if (!payload.cookie) {
          try {
            if (chrome.cookies?.getAll) {
              const cookieTargets = [payload.url, payload.pageUrl].filter(
                u => typeof u === 'string' && /^https?:\/\//i.test(u)
              );
              for (const cookieTarget of cookieTargets) {
                const cookies = await chrome.cookies.getAll({ url: cookieTarget });
                if (Array.isArray(cookies) && cookies.length > 0) {
                  payload.cookie = cookies.map(c => `${c.name}=${c.value}`).join('; ');
                  break;
                }
              }
            }
          } catch {}
        }
        const r = await fetchWithTimeout(
          `${DESKTOP_HOST}/quick-download`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer ' + token,
            },
            body: JSON.stringify(payload),
          },
          6000
        );
        if (r.status === 401) {
          sendResponse({ ok: false, reason: 'unauthorized' });
          return;
        }
        if (!r.ok) {
          sendResponse({ ok: false, reason: 'error' });
          return;
        }
        markDesktopAlive();
        const json = await r.json();
        sendResponse({ ok: true, ...json });
      } catch {
        sendResponse({ ok: false, reason: 'offline' });
      }
    })();
    return true;
  }

  if (msg?.type === 'user_request_download') {
    (async () => {
      try {
        const downloadData = { ...msg.data };
        const isVideoPortal =
          VIDEO_PORTAL_RE.test(downloadData.pageUrl || '') ||
          VIDEO_PORTAL_RE.test(downloadData.url || '') ||
          (downloadData.url && downloadData.url.includes('googlevideo.com'));
        if (isVideoPortal && !downloadData.resolvedVideoUrl) {
          if (downloadData.pageUrl && VIDEO_PORTAL_RE.test(downloadData.pageUrl)) {
            downloadData.url = downloadData.pageUrl;
          } else if (sender?.tab?.url && VIDEO_PORTAL_RE.test(sender.tab.url)) {
            downloadData.url = sender.tab.url;
            downloadData.pageUrl = sender.tab.url;
          }
        }

        const isDirectMedia =
          /\.(m3u8|mpd|mp4|webm|mkv|avi|mp3|m4a)($|\?)/i.test(downloadData.url || '') ||
          (downloadData.url || '').includes('master.txt') ||
          (downloadData.url || '').includes('/q/');
        const tabId = sender?.tab?.id;
        const dom = cleanDomain(downloadData.pageUrl || '');
        if (!isVideoPortal && !isDirectMedia) {
          let candidate = null;
          if (tabId != null) {
            candidate = pickBestStreamFromList(await getTabMedia(tabId));
          }
          if (!candidate && dom && domainMediaMap.has(dom)) {
            candidate = pickBestStreamFromList(domainMediaMap.get(dom));
          }
          if (!candidate && globalMediaHistory.length) {
            candidate = pickBestStreamFromList(globalMediaHistory);
          }
          if (!candidate && lastSniffedStream && Date.now() - lastSniffedStream.time < 300000) {
            candidate = lastSniffedStream;
          }
          if (candidate) {
            downloadData.rawUrl = candidate.rawUrl || candidate.url;
            downloadData.url = normalizeToMasterPlaylist(candidate.url);
            downloadData.type = candidate.type || 'm3u8';
            if (candidate.referer && !downloadData.referer)
              downloadData.referer = candidate.referer;
            if (candidate.origin && !downloadData.origin) downloadData.origin = candidate.origin;
            if (candidate.cookie && !downloadData.cookie) downloadData.cookie = candidate.cookie;
            if (candidate.userAgent && !downloadData.userAgent)
              downloadData.userAgent = candidate.userAgent;
          }
        } else if (
          !isVideoPortal &&
          downloadData.url &&
          (!downloadData.referer || !downloadData.cookie)
        ) {
          const pool = [
            ...(tabId != null ? await getTabMedia(tabId) : []),
            ...(dom && domainMediaMap.has(dom) ? domainMediaMap.get(dom) : []),
            ...globalMediaHistory,
          ];
          const exact = pool.find(x => x.url === downloadData.url || x.rawUrl === downloadData.url);
          if (exact) {
            if (exact.rawUrl && !downloadData.rawUrl) downloadData.rawUrl = exact.rawUrl;
            if (exact.type && !downloadData.type) downloadData.type = exact.type;
            if (exact.referer && !downloadData.referer) downloadData.referer = exact.referer;
            if (exact.origin && !downloadData.origin) downloadData.origin = exact.origin;
            if (exact.cookie && !downloadData.cookie) downloadData.cookie = exact.cookie;
            if (exact.userAgent && !downloadData.userAgent)
              downloadData.userAgent = exact.userAgent;
          }
        }
        const res = await sendToVoltGet(downloadData, { force: true, userInitiated: true });
        sendResponse(res);
      } catch {
        sendResponse({ ok: false, reason: 'offline' });
      }
    })();
    return true;
  }

  return false;
});

function registerContextMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'voltget-link',
      title: 'VoltGet ile indir',
      contexts: ['link', 'video', 'audio', 'image'],
    });
    chrome.contextMenus.create({
      id: 'voltget-page',
      title: 'Bu sayfadaki medyayı VoltGet ile indir',
      contexts: ['page'],
    });
    chrome.contextMenus.create({
      id: 'voltget-grab-all',
      title: 'Sayfadaki tüm dosyaları tara (Link Grabber)',
      contexts: ['page'],
    });
    chrome.contextMenus.create({
      id: 'voltget-grab-images',
      title: 'Sayfadaki tüm görselleri VoltGet ile indir',
      contexts: ['page'],
    });
  });
}

chrome.runtime.onInstalled.addListener(() => {
  registerContextMenus();
  ensureKeepAliveAlarm();
  void loadSettings().then(() => void initWebSocket(false));
});

if (chrome.runtime.onStartup) {
  chrome.runtime.onStartup.addListener(() => {
    ensureKeepAliveAlarm();
    void loadSettings().then(() => void initWebSocket(false));
  });
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'voltget-grab-all' || info.menuItemId === 'voltget-grab-images') {
    const pageUrl = tab?.url || info.pageUrl || '';
    if (!pageUrl || !/^https?:\/\//i.test(pageUrl)) return;
    void (async () => {
      try {
        let token = (await chrome.storage.local.get('pairingToken')).pairingToken || '';
        if (!token) token = (await tryNativeAutoPair(true)) || '';
        if (!token) return;
        await fetchWithTimeout(
          `${DESKTOP_HOST}/grab-page`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer ' + token,
            },
            body: JSON.stringify({
              url: pageUrl,
              filterCategory: info.menuItemId === 'voltget-grab-images' ? 'image' : 'all',
            }),
          },
          4000
        );
      } catch {}
    })();
    return;
  }
  const url = info.srcUrl || info.linkUrl || info.pageUrl || tab?.url;
  if (!url) return;
  void sendToVoltGet(
    {
      url,
      type: detectType(url),
      pageUrl: tab?.url || info.pageUrl || '',
      title: tab?.title || '',
      showDialog: true,
    },
    { force: true, userInitiated: true }
  );
});

// Güvenli Tarayıcı İndirme Devralma (Yalnızca VoltGet bağlı ve yakalama açıkken!)
function isAltBypassed(url) {
  const now = Date.now();
  if (now - altBypassState.lastAt < 5000) return true;
  const clean = (url || '').split('#')[0];
  const at = altBypassState.urls.get(clean);
  if (at && now - at < 8000) return true;
  return false;
}

function shouldInterceptDownload(url, referrer) {
  if (!settingsCache.captureEnabled || !settingsCache.interceptDownloads) return false;
  if (isAltBypassed(url)) return false;
  if (!isDesktopConnected()) return false;
  if (isDomainExcluded(referrer || url)) return false;
  if (
    !url ||
    url.startsWith('blob:') ||
    url.startsWith('data:') ||
    url.startsWith('chrome') ||
    url.startsWith('edge') ||
    url.startsWith('moz-extension')
  ) {
    return false;
  }
  if (EXCLUDE.test(url) || IGNORED_DOWNLOAD_EXTS.test(url)) return false;
  return true;
}

function notifyVoltGetGenericDownload(item, rawName) {
  const url = item.finalUrl || item.url;
  const lastTime = interceptedDownloadUrls.get(url) || 0;
  if (Date.now() - lastTime < 3500) return;
  interceptedDownloadUrls.set(url, Date.now());

  const type = detectType(rawName) || detectType(url) || 'file';
  void sendToVoltGet(
    {
      url,
      filename: rawName,
      title: rawName,
      fileSize: item.fileSize || 0,
      type,
      pageUrl: item.referrer || '',
      isGenericDownload: true,
      showDialog: true,
    },
    { force: true, userInitiated: true }
  );
}

chrome.downloads.onCreated.addListener(item => {
  try {
    const url = item.finalUrl || item.url;
    if (!shouldInterceptDownload(url, item.referrer)) return;

    const cleanUrl = url.split('?')[0];
    if (ANY_FILE.test(cleanUrl) && !IGNORED_DOWNLOAD_EXTS.test(cleanUrl)) {
      chrome.downloads.cancel(item.id, () => {
        if (chrome.runtime.lastError) return;
        chrome.downloads.erase({ id: item.id }, () => {});
      });
      const rawName = decodeURIComponent(cleanUrl.split('/').pop() || 'indirilen_dosya');
      notifyVoltGetGenericDownload(item, rawName);
    }
  } catch {}
});

if (chrome.downloads.onDeterminingFilename) {
  chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
    const done = arg => {
      if (typeof suggest === 'function') {
        try {
          if (arg) suggest(arg);
          else suggest();
        } catch {}
      }
    };
    try {
      const url = item.finalUrl || item.url;
      if (!shouldInterceptDownload(url, item.referrer)) {
        done();
        return;
      }

      const rawName = item.filename
        ? item.filename.split(/[\\/]/).pop()
        : decodeURIComponent(url.split('/').pop()?.split('?')[0] || 'indirilen_dosya');
      const mime = (item.mime || '').toLowerCase();

      if (IGNORED_DOWNLOAD_EXTS.test(rawName) || IGNORED_MIME.test(mime)) {
        done({ filename: item.filename });
        return;
      }

      const isDocOrArchive = ANY_FILE.test(url) || ANY_FILE.test(rawName);
      const isBinary =
        mime &&
        (mime.includes('octet-stream') ||
          mime.includes('application/zip') ||
          mime.includes('application/x-') ||
          mime.includes('application/pdf')) &&
        !IGNORED_MIME.test(mime);

      if (isDocOrArchive || isBinary) {
        chrome.downloads.cancel(item.id, () => {
          if (chrome.runtime.lastError) return;
          chrome.downloads.erase({ id: item.id }, () => {});
        });
        done({ filename: rawName });
        notifyVoltGetGenericDownload(item, rawName);
        return;
      }

      done({ filename: item.filename });
    } catch {
      done();
    }
  });
}

// İlk kurulum ve tarayıcı açılışında sıfır-adım otomatik eşleştirme
if (chrome.runtime?.onInstalled) {
  chrome.runtime.onInstalled.addListener(() => {
    void loadSettings().then(async () => {
      await tryNativeAutoPair(true);
      void initWebSocket(true);
      void refreshActiveTabBadge();
    });
  });
}
if (chrome.runtime?.onStartup) {
  chrome.runtime.onStartup.addListener(() => {
    void loadSettings().then(async () => {
      await tryNativeAutoPair(false);
      void initWebSocket(true);
      void refreshActiveTabBadge();
    });
  });
}

// İlk başlatma — senkron WebSocket tetiklemesi + ayar yüklemesi
ensureKeepAliveAlarm();
void loadSettings().then(() => {
  void initWebSocket(false);
  void refreshActiveTabBadge();
});
