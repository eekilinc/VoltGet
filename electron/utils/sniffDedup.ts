const VOLATILE_QUERY_KEYS = new Set([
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
  'mh',
  'mip',
  'mm',
  'mn',
  'ms',
  'mv',
  'mvi',
  'pl',
  'initcwndbps',
  'sp',
  'sv',
  'sr',
  'se',
  'skoid',
  'sktid',
  'skt',
  'ske',
  'sks',
  'skv',
  'jwt',
  'feature',
  'si',
  'pp',
  'index',
  'start_radio',
]);

const MASTER_RE = /master\.(txt|m3u8)|manifest\.mpd|\/q\/\d+/i;
const SUB_VARIANT_RE =
  /(?:tracks-[va]\d+|video_\d+|audio_\d+|_aud|_vid|sublist|chunklist|variant|media_\d+|index_\d+|720p|1080p|480p|360p|240p|4k)/i;

export function isMasterStreamUrl(url: string): boolean {
  if (!url) return false;
  if (MASTER_RE.test(url)) return true;
  if (/(playlist|index)\.m3u8/i.test(url) && !SUB_VARIANT_RE.test(url)) return true;
  return false;
}

export function isSubVariantStreamUrl(url: string): boolean {
  if (!url) return false;
  if (MASTER_RE.test(url)) return false;
  return SUB_VARIANT_RE.test(url) && /\.(m3u8|txt)($|\?)/i.test(url);
}

export function isHlsOrDashUrl(url: string, type?: string): boolean {
  if (type === 'm3u8' || type === 'mpd') return true;
  return /\.(m3u8|mpd)($|\?)|master\.txt|\/hls\/|\/manifests?\/|\/q\/\d+/i.test(url || '');
}

export function streamPriority(url: string, type?: string): number {
  if (isMasterStreamUrl(url)) return 3;
  if (isSubVariantStreamUrl(url)) return 1;
  if (isHlsOrDashUrl(url, type)) return 2;
  return 2;
}

function cleanPageKey(pageUrl?: string): string {
  if (!pageUrl) return '';
  try {
    const u = new URL(pageUrl);
    const host = u.hostname.replace(/^www\./i, '').toLowerCase();
    // YouTube tekil video ID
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
    return `${host}${u.pathname.replace(/\/+$/, '')}`;
  } catch {
    return '';
  }
}

/**
 * Aynı video/dosyanın değişen token, zaman damgası, kalite varyantı veya chunk sorgularını
 * tek bir kanonik anahtarda birleştirir.
 */
export function canonicalMediaKey(url: string, pageUrl?: string, type?: string): string {
  const raw = String(url || '').trim();
  if (!raw) return '';

  // 1. Video portalları (YouTube, X/Twitter, Instagram, TikTok) tekil gönderi/video kimliği
  try {
    const combined = [raw, pageUrl || ''];
    for (const candidate of combined) {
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

  // 2. HLS / DASH akışları: aynı sayfa + aynı akış kökü/host'u altındaki master + 720p/1080p/audio varyantlarını birleştir
  try {
    const u = new URL(raw);
    const host = u.hostname.replace(/^www\./i, '').toLowerCase();
    const cleanPath = u.pathname.replace(/\/+$/, '');

    if (host.endsWith('googlevideo.com')) {
      const pk = cleanPageKey(pageUrl);
      return pk ? `gv:${pk}` : `gv:${host}`;
    }

    if (isHlsOrDashUrl(raw, type)) {
      const parts = cleanPath.split('/').filter(Boolean);
      // Varyant/alt-liste dizinini kırp (ör. /manifests/Mu4w.../1080p/index.m3u8 -> /manifests/Mu4w...)
      const trimmed = [...parts];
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
      const streamRoot = `${host}/${trimmed.join('/')}`;
      const pk = cleanPageKey(pageUrl);
      // Aynı sayfada aynı akış host/kökünden gelen tüm varyantlar tek satırda birleşir
      return pk ? `stream:${pk}|${streamRoot}` : `stream:${streamRoot}`;
    }

    // 3. Doğrudan medya / dosya URL'leri: oynak token parametrelerini at, kararlı parametreleri koru
    const stableParams: string[] = [];
    for (const [k, v] of u.searchParams.entries()) {
      if (!VOLATILE_QUERY_KEYS.has(k.toLowerCase())) {
        stableParams.push(`${k}=${v}`);
      }
    }
    stableParams.sort();
    const qs = stableParams.length ? `?${stableParams.join('&')}` : '';
    return `url:${host}${cleanPath}${qs}`;
  } catch {
    return raw.split('?')[0];
  }
}

export interface DedupableSniffItem {
  url: string;
  rawUrl?: string;
  type?: string;
  pageUrl?: string;
  referer?: string;
  origin?: string;
  cookie?: string;
  userAgent?: string;
  time?: string;
  filename?: string;
  sniffId?: string;
  hits?: number;
}

/**
 * Listeye yeni yakalanan öğeyi kanonik anahtarla ekler veya mevcut kaydı yerinde günceller:
 * - Mevcut kayıt master playlist ise alt-varyant (720p/audio) onun URL'sini bozamaz.
 * - Yeni kayıt master playlist ise eski alt-varyant kaydını yerinde yükseltir.
 * - Aynı akış taze ?verify= token ile tekrar geldiğinde satır çoğaltmaz, URL ve başlıkları tazeler.
 */
export function mergeSniffItem<T extends DedupableSniffItem>(
  list: T[],
  incoming: T,
  maxItems = 80
): { items: T[]; isNew: boolean; upgraded: boolean } {
  const inKey = canonicalMediaKey(incoming.url, incoming.pageUrl, incoming.type);
  const idx = list.findIndex(
    x => x.url === incoming.url || canonicalMediaKey(x.url, x.pageUrl, x.type) === inKey
  );

  if (idx === -1) {
    return {
      items: [{ ...incoming, hits: 1 }, ...list].slice(0, maxItems),
      isNew: true,
      upgraded: false,
    };
  }

  const existing = list[idx];
  const existPrio = streamPriority(existing.url, existing.type);
  const inPrio = streamPriority(incoming.url, incoming.type);

  // Mevcut master playlist'i alt-varyantla (düşük öncelikli) asla ezme
  if (existPrio > inPrio) {
    const updated: T = {
      ...existing,
      referer: existing.referer || incoming.referer,
      origin: existing.origin || incoming.origin,
      cookie: existing.cookie || incoming.cookie,
      userAgent: existing.userAgent || incoming.userAgent,
      time: incoming.time || existing.time,
      hits: (existing.hits || 1) + 1,
    };
    const next = [...list];
    next[idx] = updated;
    return { items: next, isNew: false, upgraded: false };
  }

  // Aynı öncelik (ör. taze token'lı master.txt) veya daha yüksek öncelik (sub-variant -> master): yerinde güncelle!
  const updated: T = {
    ...existing,
    ...incoming,
    referer: incoming.referer || existing.referer,
    origin: incoming.origin || existing.origin,
    cookie: incoming.cookie || existing.cookie,
    userAgent: incoming.userAgent || existing.userAgent,
    filename: incoming.filename || existing.filename,
    hits: (existing.hits || 1) + 1,
  };
  const next = [...list];
  next[idx] = updated;
  return { items: next, isNew: false, upgraded: inPrio > existPrio };
}
