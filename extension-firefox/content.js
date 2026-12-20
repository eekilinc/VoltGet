// VoltGet - Pro Video Yakalama, Canlı Kalite Seçici ve Akıllı Medya Algılayıcı
(function () {
  'use strict';

  // Eklenti güncellendiğinde / yeniden yüklendiğinde önceki örnekten kalan donmuş butonları temizle
  try {
    document.querySelectorAll('.voltget-video-host').forEach(el => el.remove());
  } catch {}
  if (window.__voltget_teardown) {
    try {
      window.__voltget_teardown();
    } catch {}
  }

  const VIDEO_PORTAL_RE =
    /youtube\.com|youtu\.be|tiktok\.com|instagram\.com|twitter\.com|x\.com|facebook\.com|vimeo\.com|dailymotion\.com|reddit\.com|linkedin\.com/i;

  let overlayEnabled = true;
  let siteDismissed = false;
  let hideInFullscreen = false;
  let preferredCorner = 'top-right'; // top-right | top-left | bottom-right | bottom-left
  let lastReportedMediaUrl = '';
  const reportedMedia = new Set();
  const activeVideoOverlays = new Map(); // mediaEl -> { host, updatePosition, destroy }
  const lookupCache = new Map(); // url -> { state, data, at }

  function cleanDomain(u) {
    try {
      return new URL(u).hostname.replace(/^(www|m|mobile|music)\./i, '').toLowerCase();
    } catch {
      return '';
    }
  }

  function formatBytes(bytes) {
    const n = Number(bytes || 0);
    if (!Number.isFinite(n) || n <= 0) return '';
    if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
    if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
    if (n >= 1024) return `${Math.round(n / 1024)} KB`;
    return `${n} B`;
  }

  function formatTimestamp(sec) {
    const s = Math.max(0, Math.floor(Number(sec || 0)));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    const pad = v => String(v).padStart(2, '0');
    return h > 0 ? `${pad(h)}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
  }

  function destroyAllOverlays() {
    for (const entry of activeVideoOverlays.values()) {
      entry.destroy();
    }
    activeVideoOverlays.clear();
  }

  function applyOverlayState(allowed) {
    overlayEnabled = !!allowed && !siteDismissed;
    if (!overlayEnabled) {
      destroyAllOverlays();
    } else {
      scanAndAttachMedia();
    }
  }

  function syncOverlayPermissions() {
    try {
      chrome.runtime.sendMessage({ type: 'get_content_settings', pageUrl: location.href }, res => {
        if (chrome.runtime.lastError) {
          applyOverlayState(true);
          return;
        }
        applyOverlayState(res ? res.overlayEnabled !== false : true);
      });
      chrome.runtime.sendMessage(
        { type: 'get_overlay_prefs', domain: cleanDomain(location.href) },
        prefs => {
          if (chrome.runtime.lastError || !prefs) return;
          if (prefs.corner) preferredCorner = prefs.corner;
          hideInFullscreen = !!prefs.hideInFullscreen;
          updateAllPositions();
        }
      );
    } catch {
      applyOverlayState(true);
    }
  }

  function saveOverlayPrefs(patch) {
    if (patch.corner) preferredCorner = patch.corner;
    if (typeof patch.hideInFullscreen === 'boolean') hideInFullscreen = patch.hideInFullscreen;
    try {
      chrome.runtime.sendMessage({
        type: 'set_overlay_prefs',
        domain: cleanDomain(location.href),
        ...patch,
      });
    } catch {}
    updateAllPositions();
  }

  // Alt + Click yakalama atlatma (tarayıcı yerel indirmesi için)
  const onAltClickCapture = e => {
    if (!e.altKey) return;
    const anchor = e.target?.closest?.('a[href]');
    const href = anchor?.href || '';
    try {
      chrome.runtime.sendMessage({ type: 'alt_bypass', url: href }, () => {
        void chrome.runtime.lastError;
      });
    } catch {}
  };
  document.addEventListener('click', onAltClickCapture, true);

  try {
    chrome.runtime.onMessage.addListener(msg => {
      if (msg?.type === 'settings_updated') {
        applyOverlayState(msg.overlayEnabled !== false);
      }
    });
  } catch {}

  function isChunkOrSegment(url) {
    if (!url || typeof url !== 'string') return true;
    if (url.startsWith('blob:') || url.startsWith('data:')) return true;
    if (url.includes('generate_204') || url.includes('/s/search/audio/')) return true;
    if (
      url.includes('.ts?') ||
      url.includes('range=') ||
      url.includes('sq=') ||
      url.includes('seq=')
    )
      return true;
    if (url.includes('segment-') || url.includes('init=') || url.includes('frag=')) return true;
    if (/\.(jpg|jpeg|png|webp|gif|svg|css|js)(\?|$)/i.test(url)) return true;
    return false;
  }

  function isRealMedia(url) {
    if (isChunkOrSegment(url)) return false;
    if (url.length < 20) return false;
    if (url.includes('/video/embed/')) return false;
    const PAT =
      /\.(m3u8|mpd|mp4|webm|mkv|avi|mp3|m4a|flac|wav|mov|flv|zip|rar|7z|pdf|exe|msi|apk|dmg|doc|docx|xls|xlsx|ppt|pptx|epub|torrent)(\?|$)/i;
    const CDN =
      /(playmix|cdnimages|hls\d*\.|master\.txt|\/hls\/.*\.(m3u8|txt|mp4)|googlevideo|manifest\.googlevideo|tiktokcdn|cdninstagram|fbcdn|twimg|vimeocdn)/i;
    return PAT.test(url) || CDN.test(url);
  }

  function reportMedia(url, type) {
    if (!url || isChunkOrSegment(url)) return;
    const clean = url.split('?')[0];
    lastReportedMediaUrl = url;
    if (reportedMedia.has(clean)) return;
    reportedMedia.add(clean);

    const extMatch = url.match(
      /\.(m3u8|mpd|mp4|webm|mkv|mp3|m4a|zip|rar|7z|pdf|exe|msi|apk|dmg|doc|xls|ppt|epub|torrent)/i
    );
    const finalType =
      type ||
      (extMatch
        ? extMatch[1].toLowerCase()
        : url.includes('master.txt') || url.includes('.m3u8')
          ? 'm3u8'
          : 'mp4');

    try {
      chrome.runtime.sendMessage({
        type: 'sniffed',
        data: {
          url,
          type: finalType,
          pageUrl: location.href,
          title: document.title,
          userInitiated: false,
        },
      });
    } catch {}
  }

  function syncStreamFromBackground() {
    try {
      chrome.runtime.sendMessage({ type: 'get_best_stream', pageUrl: location.href }, res => {
        if (chrome.runtime.lastError) return;
        if (res && res.url) lastReportedMediaUrl = res.url;
      });
    } catch {}
  }

  // ---- Akıllı Tek Video URL Çözücü (YouTube, X, Instagram, TikTok, Reddit, Facebook, LinkedIn + JSON-LD/OG) ----
  function extractPageMetadataVideo() {
    // 1. JSON-LD VideoObject
    try {
      const scripts = document.querySelectorAll('script[type="application/ld+json"]');
      for (const s of scripts) {
        try {
          const parsed = JSON.parse(s.textContent || '');
          const items = Array.isArray(parsed)
            ? parsed
            : Array.isArray(parsed?.['@graph'])
              ? parsed['@graph']
              : [parsed];
          for (const item of items) {
            if (!item || typeof item !== 'object') continue;
            const t = String(item['@type'] || '').toLowerCase();
            if (t.includes('video')) {
              const cand = item.contentUrl || item.embedUrl;
              if (typeof cand === 'string' && /^https?:\/\//i.test(cand)) return cand;
            }
          }
        } catch {}
      }
    } catch {}
    // 2. OpenGraph / Twitter Player meta
    try {
      const selectors = [
        'meta[property="og:video:secure_url"]',
        'meta[property="og:video:url"]',
        'meta[property="og:video"]',
        'meta[name="twitter:player:stream"]',
      ];
      for (const sel of selectors) {
        const val = document.querySelector(sel)?.getAttribute('content');
        if (val && /^https?:\/\//i.test(val)) return val;
      }
    } catch {}
    return null;
  }

  function resolveEmbeddedYouTube(mediaEl) {
    try {
      const container =
        mediaEl.closest?.('[data-youtube-id], [data-video-id]') || mediaEl.parentElement;
      const ytId =
        container?.getAttribute?.('data-youtube-id') || container?.getAttribute?.('data-video-id');
      if (ytId && /^[a-zA-Z0-9_-]{11}$/.test(ytId)) {
        return `https://www.youtube.com/watch?v=${ytId}`;
      }
      const iframe = document.querySelector(
        'iframe[src*="youtube.com/embed/"], iframe[src*="youtube-nocookie.com/embed/"]'
      );
      if (iframe?.src) {
        const m = iframe.src.match(/\/embed\/([a-zA-Z0-9_-]{11})/);
        if (m) return `https://www.youtube.com/watch?v=${m[1]}`;
      }
    } catch {}
    return null;
  }

  function walkCardForPattern(mediaEl, regex, normalize) {
    for (let node = mediaEl, i = 0; node && i < 14; i++, node = node.parentElement) {
      const hits = new Set();
      const anchors = node.querySelectorAll ? node.querySelectorAll('a[href]') : [];
      for (const a of anchors) {
        const raw = a.getAttribute('href');
        if (!raw) continue;
        try {
          const abs = new URL(raw, location.href).href;
          if (regex.test(abs)) {
            const norm = normalize ? normalize(abs) : abs;
            if (norm) hits.add(norm);
          }
        } catch {}
      }
      if (hits.size === 1) return [...hits][0];
      if (hits.size > 1) break;
    }
    return null;
  }

  function resolveVideoOwnUrl(mediaEl) {
    const watch = id =>
      /^[a-zA-Z0-9_-]{6,16}$/.test(id || '') ? `https://www.youtube.com/watch?v=${id}` : null;

    try {
      const url = new URL(location.href);
      const host = cleanDomain(location.href);

      // 1. YouTube & Shorts & Live & Feed Cards & Playlist Detection
      if (host === 'youtu.be') {
        const id = url.pathname.split('/')[1];
        const w = watch(id);
        if (w) return { url: w, isResolved: true, playlistUrl: null };
      }
      if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
        const playlistId = url.searchParams.get('list');
        const playlistUrl = playlistId
          ? `https://www.youtube.com/playlist?list=${encodeURIComponent(playlistId)}`
          : null;

        if (url.pathname.startsWith('/embed/')) {
          const w = watch(url.pathname.split('/')[2]);
          if (w) return { url: w, isResolved: true, playlistUrl };
        }
        const [, kind, pathId] = url.pathname.split('/');
        if (kind === 'shorts' || kind === 'live') {
          const w = watch(pathId);
          if (w) return { url: w, isResolved: true, playlistUrl: null };
        }
        if (url.pathname.startsWith('/watch')) {
          const own =
            watch(url.searchParams.get('v')) ||
            watch(document.querySelector('ytd-watch-flexy')?.getAttribute('video-id')) ||
            watch(document.querySelector('#movie_player')?.getAttribute('video-id'));
          if (own) return { url: own, isResolved: true, playlistUrl };
        }
        // Ana sayfa / arama / kanal / oynatma listesi önizleme kartından tekil video URL'si çıkar
        const cardUrl = walkCardForPattern(
          mediaEl,
          /(?:youtube\.com\/(?:watch\?.*v=|shorts\/)|youtu\.be\/)/i,
          abs => {
            try {
              const u = new URL(abs);
              if (u.hostname.endsWith('youtu.be')) return watch(u.pathname.split('/')[1]);
              if (u.pathname.startsWith('/shorts/')) return watch(u.pathname.split('/')[2]);
              return watch(u.searchParams.get('v'));
            } catch {
              return null;
            }
          }
        );
        if (cardUrl) return { url: cardUrl, isResolved: true, playlistUrl };
      }

      // 2. X / Twitter akışı
      if (host === 'x.com' || host === 'twitter.com') {
        if (/\/status\/\d+/.test(url.pathname)) {
          return { url: `${url.origin}${url.pathname}`, isResolved: true, playlistUrl: null };
        }
        const postUrl = walkCardForPattern(mediaEl, /\/status\/\d+/, abs => {
          const m = abs.match(/https?:\/\/[^/]+\/[^/]+\/status\/\d+/);
          return m ? m[0] : null;
        });
        if (postUrl) return { url: postUrl, isResolved: true, playlistUrl: null };
      }

      // 3. Reddit akışı
      if (host === 'reddit.com' || host.endsWith('.reddit.com')) {
        if (/\/comments\/[a-z0-9]+/i.test(url.pathname)) {
          return { url: `${url.origin}${url.pathname}`, isResolved: true, playlistUrl: null };
        }
        const postUrl = walkCardForPattern(mediaEl, /\/r\/[^/]+\/comments\/[a-z0-9]+/i, abs => {
          const m = abs.match(/https?:\/\/[^/]+\/r\/[^/]+\/comments\/[a-z0-9]+/i);
          return m ? m[0] : null;
        });
        if (postUrl) return { url: postUrl, isResolved: true, playlistUrl: null };
      }

      // 4. Instagram akışı
      if (host === 'instagram.com') {
        if (/^\/(?:p|reel|reels|tv)\/[a-zA-Z0-9_-]+/.test(url.pathname)) {
          return { url: `${url.origin}${url.pathname}`, isResolved: true, playlistUrl: null };
        }
        const postUrl = walkCardForPattern(
          mediaEl,
          /instagram\.com\/(?:p|reel|reels|tv)\/[a-zA-Z0-9_-]+/,
          abs => {
            const m = abs.match(/https?:\/\/[^/]+\/(?:p|reel|reels|tv)\/[a-zA-Z0-9_-]+/);
            return m ? m[0] : null;
          }
        );
        if (postUrl) return { url: postUrl, isResolved: true, playlistUrl: null };
      }

      // 5. TikTok akışı
      if (host === 'tiktok.com') {
        if (/\/video\/\d+/.test(url.pathname)) {
          return { url: `${url.origin}${url.pathname}`, isResolved: true, playlistUrl: null };
        }
        const postUrl = walkCardForPattern(mediaEl, /tiktok\.com\/@[^/]+\/video\/\d+/, abs => {
          const m = abs.match(/https?:\/\/[^/]+\/@[^/]+\/video\/\d+/);
          return m ? m[0] : null;
        });
        if (postUrl) return { url: postUrl, isResolved: true, playlistUrl: null };
      }

      // 6. Facebook akışı
      if (host === 'facebook.com' || host === 'fb.watch') {
        if (/\/(?:reel|videos|watch)\//i.test(url.pathname)) {
          return { url: location.href, isResolved: true, playlistUrl: null };
        }
        const postUrl = walkCardForPattern(
          mediaEl,
          /facebook\.com\/(?:reel\/\d+|[^/]+\/videos\/\d+|watch\/?\?v=\d+)/i
        );
        if (postUrl) return { url: postUrl, isResolved: true, playlistUrl: null };
      }

      // 7. Vimeo / Dailymotion
      if (host === 'vimeo.com' || host === 'dailymotion.com') {
        return { url: location.href, isResolved: true, playlistUrl: null };
      }

      // 8. Başka bir sitede gömülü YouTube oynatıcısı
      const embeddedYt = resolveEmbeddedYouTube(mediaEl);
      if (embeddedYt) return { url: embeddedYt, isResolved: true, playlistUrl: null };
    } catch {}

    // 9. Doğrudan <video>/<audio> src veya <source>
    const src = mediaEl.currentSrc || mediaEl.src;
    if (src && !src.startsWith('blob:') && !src.startsWith('data:')) {
      return { url: src, isResolved: false, playlistUrl: null };
    }
    const sources = mediaEl.querySelectorAll ? mediaEl.querySelectorAll('source') : [];
    for (let i = 0; i < sources.length; i++) {
      const s = sources[i].src;
      if (s && !s.startsWith('blob:') && !s.startsWith('data:')) {
        return { url: s, isResolved: false, playlistUrl: null };
      }
    }

    // 10. Önce yakalanmış gerçek medya akışı varsa onu tercih et (HTML iframe sayfası yerine!)
    if (lastReportedMediaUrl) {
      return { url: lastReportedMediaUrl, isResolved: false, playlistUrl: null };
    }

    // 11. Sayfa JSON-LD / OpenGraph video meta fallback
    const metaVideo = extractPageMetadataVideo();
    if (metaVideo) return { url: metaVideo, isResolved: false, playlistUrl: null };

    // 12. Son çare: Bilinen embed iframe'leri
    try {
      const iframes = document.querySelectorAll('iframe');
      for (let j = 0; j < iframes.length; j++) {
        const isrc = iframes[j].src;
        if (
          isrc &&
          (isrc.includes('molystream') || isrc.includes('/embed/') || isrc.includes('/rplayer/'))
        ) {
          return { url: isrc, isResolved: false, playlistUrl: null };
        }
      }
    } catch {}

    return { url: location.href, isResolved: false, playlistUrl: null };
  }

  function isShortMutedLoopClip(el) {
    if (el.tagName !== 'VIDEO') return false;
    if (el.controls) return false;
    const isShort = Number.isFinite(el.duration) && el.duration > 0 && el.duration <= 15;
    return !!(el.muted && el.loop && isShort);
  }

  function isDrmProtected(el) {
    try {
      if (el.mediaKeys) return true;
      if (el.__voltget_drm) return true;
    } catch {}
    return false;
  }

  const SHADOW_STYLES = `
    :host { all: initial; }
    * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
    .vg-wrap { position: relative; display: inline-block; user-select: none; }
    .vg-bar {
      display: inline-flex;
      align-items: center;
      background: rgba(11, 15, 26, 0.94);
      border: 1px solid rgba(59, 130, 246, 0.6);
      color: #f8fafc;
      border-radius: 10px;
      font-size: 12px;
      font-weight: 700;
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.58), 0 0 0 1px rgba(255, 255, 255, 0.08);
      backdrop-filter: blur(12px);
      overflow: hidden;
    }
    .vg-bar.drm { border-color: rgba(245, 158, 11, 0.65); }
    .vg-grip {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: 6px 5px 6px 7px;
      cursor: grab;
      color: #64748b;
      transition: color 0.14s ease;
    }
    .vg-grip:hover { color: #cbd5e1; }
    .vg-grip:active { cursor: grabbing; }
    .vg-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 6px 9px 6px 4px;
      cursor: pointer;
      border: 0;
      background: transparent;
      color: inherit;
      font: inherit;
      white-space: nowrap;
      transition: background 0.14s ease;
    }
    .vg-btn:hover { background: rgba(37, 99, 235, 0.25); }
    .vg-logo {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 18px;
      height: 18px;
      border-radius: 5px;
      background: linear-gradient(135deg, #2563eb, #0284c7);
      color: #fff;
      flex-shrink: 0;
    }
    .vg-pill-badge {
      font-size: 10px;
      font-weight: 800;
      padding: 2px 5px;
      border-radius: 5px;
      background: rgba(56, 189, 248, 0.18);
      color: #7dd3fc;
      border: 1px solid rgba(56, 189, 248, 0.35);
    }
    .vg-pill-badge.live {
      background: rgba(239, 68, 68, 0.22);
      color: #fca5a5;
      border-color: rgba(239, 68, 68, 0.45);
    }
    .vg-caret, .vg-close {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: 6px 7px;
      cursor: pointer;
      border: 0;
      border-left: 1px solid rgba(255, 255, 255, 0.11);
      background: transparent;
      color: #cbd5e1;
      transition: background 0.14s ease, color 0.14s ease;
    }
    .vg-caret:hover { background: rgba(37, 99, 235, 0.28); color: #fff; }
    .vg-close:hover { background: rgba(239, 68, 68, 0.25); color: #fca5a5; }
    .vg-menu {
      display: none;
      position: absolute;
      top: calc(100% + 6px);
      right: 0;
      width: 280px;
      max-height: 390px;
      background: rgba(11, 15, 26, 0.98);
      border: 1px solid rgba(59, 130, 246, 0.45);
      border-radius: 12px;
      box-shadow: 0 20px 44px rgba(0, 0, 0, 0.82);
      backdrop-filter: blur(18px);
      padding: 8px;
      flex-direction: column;
      gap: 6px;
    }
    .vg-menu.open { display: flex; }
    .vg-menu.align-left { right: auto; left: 0; }
    .vg-menu.align-top { top: auto; bottom: calc(100% + 6px); }
    .vg-tabs {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 4px;
      background: rgba(255, 255, 255, 0.05);
      padding: 3px;
      border-radius: 8px;
    }
    .vg-tab {
      border: 0;
      background: transparent;
      color: #94a3b8;
      font-size: 11px;
      font-weight: 700;
      padding: 5px 4px;
      border-radius: 6px;
      cursor: pointer;
    }
    .vg-tab.active { background: #2563eb; color: #fff; }
    .vg-list {
      display: flex;
      flex-direction: column;
      gap: 3px;
      max-height: 185px;
      overflow-y: auto;
      padding-right: 2px;
    }
    .vg-list::-webkit-scrollbar { width: 5px; }
    .vg-list::-webkit-scrollbar-thumb { background: rgba(148, 163, 184, 0.35); border-radius: 99px; }
    .vg-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 7px 9px;
      border-radius: 8px;
      border: 1px solid transparent;
      background: rgba(255, 255, 255, 0.03);
      color: #f1f5f9;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      width: 100%;
      text-align: left;
      transition: background 0.12s ease, border-color 0.12s ease;
    }
    .vg-row:hover { background: rgba(37, 99, 235, 0.24); border-color: rgba(59, 130, 246, 0.45); }
    .vg-row-meta { font-size: 10px; color: #94a3b8; font-weight: 600; white-space: nowrap; }
    .vg-item {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 7px 9px;
      border-radius: 8px;
      border: 0;
      background: transparent;
      color: #e2e8f0;
      font-size: 11.5px;
      font-weight: 600;
      cursor: pointer;
      text-align: left;
      width: 100%;
      transition: background 0.12s ease;
    }
    .vg-item:hover { background: rgba(37, 99, 235, 0.22); }
    .vg-item.accent { color: #38bdf8; }
    .vg-item.danger { color: #fca5a5; }
    .vg-item.danger:hover { background: rgba(239, 68, 68, 0.18); }
    .vg-sep { height: 1px; background: rgba(255, 255, 255, 0.09); margin: 2px 2px; }
    .vg-status {
      font-size: 11px;
      color: #94a3b8;
      padding: 10px 8px;
      text-align: center;
    }
  `;

  const ICON_BOLT = `<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>`;
  const ICON_LOCK = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#f59e0b" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`;
  const ICON_GRIP = `<svg width="10" height="12" viewBox="0 0 10 14" fill="currentColor"><circle cx="2.5" cy="2.5" r="1.2"/><circle cx="7.5" cy="2.5" r="1.2"/><circle cx="2.5" cy="7" r="1.2"/><circle cx="7.5" cy="7" r="1.2"/><circle cx="2.5" cy="11.5" r="1.2"/><circle cx="7.5" cy="11.5" r="1.2"/></svg>`;
  const ICON_CHEVRON = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>`;
  const ICON_X = `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`;
  const ICON_SCISSORS = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#38bdf8" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><line x1="20" y1="4" x2="8.12" y2="15.88"/><line x1="14.47" y1="14.48" x2="20" y2="20"/></svg>`;
  const ICON_SLIDERS = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#38bdf8" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/></svg>`;
  const ICON_LIST = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#c084fc" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>`;
  const ICON_EYE_OFF = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#fca5a5" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" y1="2" x2="22" y2="22"/></svg>`;

  function createMediaOverlay(mediaEl) {
    if (!overlayEnabled || activeVideoOverlays.has(mediaEl)) return;
    const isAudioTag = mediaEl.tagName === 'AUDIO';
    if (isAudioTag && !mediaEl.controls) return;
    if (!isAudioTag && isShortMutedLoopClip(mediaEl)) return;

    const isYouTube = /youtube\.com|youtu\.be/i.test(location.hostname);
    if (
      !isYouTube &&
      !isAudioTag &&
      mediaEl.closest?.('.ad-banner, .advertisement, [id*="google_ads"]')
    ) {
      return;
    }

    const rect = mediaEl.getBoundingClientRect();
    if (!isYouTube && !isAudioTag && (rect.width < 220 || rect.height < 130)) return;
    if (isAudioTag && (rect.width < 120 || rect.height < 24)) return;

    const onEncrypted = () => {
      mediaEl.__voltget_drm = true;
      updateDrmUi();
    };
    mediaEl.addEventListener('encrypted', onEncrypted);

    const host = document.createElement('div');
    host.className = 'voltget-video-host';
    host.style.cssText = [
      'position: absolute',
      'z-index: 2147483640',
      'pointer-events: auto',
      'opacity: 0',
      'transition: opacity 0.2s ease, transform 0.16s ease',
      'transform: translateY(-4px)',
    ].join(';');

    const shadow = host.attachShadow({ mode: 'closed' });
    shadow.innerHTML = `
      <style>${SHADOW_STYLES}</style>
      <div class="vg-wrap">
        <div class="vg-bar">
          <span class="vg-grip" title="Köşeye sürükle">${ICON_GRIP}</span>
          <button type="button" class="vg-btn vg-direct">
            <span class="vg-logo">${ICON_BOLT}</span>
            <span class="vg-label">${isAudioTag ? 'Sesi İndir' : 'İndir'}</span>
            <span class="vg-pill-badge" style="display:none"></span>
          </button>
          <button type="button" class="vg-caret" title="Kalite ve seçenekler">${ICON_CHEVRON}</button>
          <button type="button" class="vg-close" title="Gizle">${ICON_X}</button>
        </div>
        <div class="vg-menu">
          <div class="vg-tabs">
            <button type="button" class="vg-tab active" data-tab="video">Video</button>
            <button type="button" class="vg-tab" data-tab="audio">Ses</button>
            <button type="button" class="vg-tab" data-tab="sub">Altyazı</button>
          </div>
          <div class="vg-list"></div>
          <div class="vg-sep"></div>
          <button type="button" class="vg-item" data-action="clip-here">${ICON_SCISSORS}<span class="vg-clip-text">Buradan kesit indir</span></button>
          <button type="button" class="vg-item" data-action="playlist" style="display:none">${ICON_LIST}<span>Tüm oynatma listesini indir</span></button>
          <button type="button" class="vg-item accent" data-action="dialog">${ICON_SLIDERS}<span>Detaylı pencereyi aç...</span></button>
          <div class="vg-sep"></div>
          <button type="button" class="vg-item" data-action="toggle-fs"><span class="vg-fs-text">Tam ekranda gizle</span></button>
          <button type="button" class="vg-item danger" data-action="exclude-site">${ICON_EYE_OFF}<span>Bu sitede gösterme</span></button>
        </div>
      </div>
    `;

    const barEl = shadow.querySelector('.vg-bar');
    const gripEl = shadow.querySelector('.vg-grip');
    const directBtn = shadow.querySelector('.vg-direct');
    const logoEl = shadow.querySelector('.vg-logo');
    const labelEl = shadow.querySelector('.vg-label');
    const badgeEl = shadow.querySelector('.vg-pill-badge');
    const caretBtn = shadow.querySelector('.vg-caret');
    const closeBtn = shadow.querySelector('.vg-close');
    const menu = shadow.querySelector('.vg-menu');
    const listEl = shadow.querySelector('.vg-list');
    const tabBtns = shadow.querySelectorAll('.vg-tab');
    const clipBtn = shadow.querySelector('[data-action="clip-here"]');
    const clipTextEl = shadow.querySelector('.vg-clip-text');
    const playlistBtn = shadow.querySelector('[data-action="playlist"]');
    const fsBtn = shadow.querySelector('[data-action="toggle-fs"]');
    const fsTextEl = shadow.querySelector('.vg-fs-text');

    let isMenuOpen = false;
    let activeTab = isAudioTag ? 'audio' : 'video';
    let hideTimeout = null;
    let currentLookup = null;
    let lookupStartedFor = '';

    function updateDrmUi() {
      if (isDrmProtected(mediaEl)) {
        barEl.classList.add('drm');
        logoEl.style.background = 'rgba(245, 158, 11, 0.2)';
        logoEl.innerHTML = ICON_LOCK;
        labelEl.textContent = 'Korumalı video';
        badgeEl.style.display = 'none';
      }
    }
    updateDrmUi();

    function flashStatus(text, color) {
      const prev = isDrmProtected(mediaEl) ? 'Korumalı video' : isAudioTag ? 'Sesi İndir' : 'İndir';
      labelEl.textContent = text;
      labelEl.style.color = color || '';
      setTimeout(() => {
        labelEl.textContent = prev;
        labelEl.style.color = '';
      }, 2400);
    }

    function setTab(tab) {
      activeTab = tab;
      tabBtns.forEach(b => b.classList.toggle('active', b.getAttribute('data-tab') === tab));
      renderChoices();
    }

    tabBtns.forEach(b => {
      b.addEventListener('click', e => {
        e.stopPropagation();
        setTab(b.getAttribute('data-tab'));
      });
    });

    function resolveCurrentTarget() {
      return resolveVideoOwnUrl(mediaEl);
    }

    function renderChoices() {
      const resolved = resolveCurrentTarget();
      playlistBtn.style.display = resolved.playlistUrl ? 'flex' : 'none';
      const curSec = Math.floor(mediaEl.currentTime || 0);
      clipBtn.style.display = !isAudioTag && curSec >= 0 ? 'flex' : 'none';
      clipTextEl.textContent =
        curSec > 2
          ? `${formatTimestamp(curSec)} konumundan itibaren indir`
          : 'Kesit olarak indir...';
      fsTextEl.textContent = hideInFullscreen
        ? '✓ Tam ekranda gizli (Göster)'
        : 'Tam ekranda gizle';

      if (isDrmProtected(mediaEl)) {
        listEl.innerHTML = `<div class="vg-status">Bu video DRM korumalı olduğu için kaydedilemez.</div>`;
        return;
      }

      if (!currentLookup || currentLookup.state === 'loading') {
        listEl.innerHTML = `<div class="vg-status">Kaliteler analiz ediliyor...</div>`;
        return;
      }

      if (currentLookup.state === 'error' || !currentLookup.data) {
        const msg =
          currentLookup.reason === 'unauthorized'
            ? 'Eklenti eşleştirmesi gerekiyor'
            : currentLookup.reason === 'offline'
              ? 'VoltGet masaüstü uygulaması kapalı'
              : 'Hızlı ön-analiz yok — en iyi kalitede indirebilirsiniz';
        listEl.innerHTML = `<div class="vg-status">${msg}</div>`;
        return;
      }

      const d = currentLookup.data;
      listEl.innerHTML = '';

      if (activeTab === 'video') {
        const rows = Array.isArray(d.video) ? d.video : [];
        if (!rows.length) {
          listEl.innerHTML = `<div class="vg-status">Video formatı bulunamadı</div>`;
          return;
        }
        for (const row of rows) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'vg-row';
          const sizeStr = formatBytes(row.filesize);
          const right = [row.ext ? row.ext.toUpperCase() : 'MP4', sizeStr]
            .filter(Boolean)
            .join(' • ');
          btn.innerHTML = `<span>${row.label}</span><span class="vg-row-meta">${right}</span>`;
          btn.addEventListener('click', e => {
            e.stopPropagation();
            triggerQuickDownload({
              formatId: row.id,
              asAudio: false,
              isLive: !!d.isLive,
              title: d.title,
            });
          });
          listEl.appendChild(btn);
        }
      } else if (activeTab === 'audio') {
        const rows = Array.isArray(d.audio) ? d.audio : [];
        const mp3Btn = document.createElement('button');
        mp3Btn.type = 'button';
        mp3Btn.className = 'vg-row';
        mp3Btn.innerHTML = `<span>MP3 • En İyi Ses</span><span class="vg-row-meta">Dönüştür</span>`;
        mp3Btn.addEventListener('click', e => {
          e.stopPropagation();
          triggerQuickDownload({ asAudio: true, title: d.title });
        });
        listEl.appendChild(mp3Btn);

        for (const row of rows) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'vg-row';
          const sizeStr = formatBytes(row.filesize);
          btn.innerHTML = `<span>${row.label}</span><span class="vg-row-meta">${sizeStr || 'Ses'}</span>`;
          btn.addEventListener('click', e => {
            e.stopPropagation();
            triggerQuickDownload({
              formatId: row.id,
              isAudioOnly: true,
              asAudio: false,
              audioLang: row.language,
              title: d.title,
            });
          });
          listEl.appendChild(btn);
        }
      } else if (activeTab === 'sub') {
        const subs = Array.isArray(d.subtitles) ? d.subtitles : [];
        if (!subs.length) {
          listEl.innerHTML = `<div class="vg-status">Bu video için altyazı bulunamadı</div>`;
          return;
        }
        for (const sub of subs) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'vg-row';
          btn.innerHTML = `<span>${sub.name} (${sub.lang})</span><span class="vg-row-meta">${sub.auto ? 'Oto • SRT' : 'SRT'}</span>`;
          btn.addEventListener('click', e => {
            e.stopPropagation();
            triggerQuickDownload({
              subtitleLang: sub.lang,
              subtitleOnly: true,
              title: d.title,
            });
          });
          listEl.appendChild(btn);
        }
      }
    }

    function ensureLookup() {
      if (isDrmProtected(mediaEl)) return;
      const resolved = resolveCurrentTarget();
      const targetUrl = resolved.url;
      if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) return;
      if (lookupStartedFor === targetUrl && currentLookup && currentLookup.state !== 'error') {
        return;
      }
      const cached = lookupCache.get(targetUrl);
      if (cached && Date.now() - cached.at < 180_000) {
        currentLookup = cached;
        lookupStartedFor = targetUrl;
        applyLookupBadge(cached.data);
        renderChoices();
        return;
      }

      lookupStartedFor = targetUrl;
      currentLookup = { state: 'loading', data: null, at: Date.now() };
      renderChoices();

      chrome.runtime.sendMessage(
        {
          type: 'video_lookup',
          url: targetUrl,
          pageUrl: location.href,
          title: document.title || 'Video',
        },
        res => {
          if (chrome.runtime.lastError || !res || !res.ok) {
            currentLookup = {
              state: 'error',
              data: null,
              reason: res?.reason || 'offline',
              at: Date.now(),
            };
          } else {
            currentLookup = { state: 'ready', data: res, at: Date.now() };
            lookupCache.set(targetUrl, currentLookup);
            applyLookupBadge(res);
          }
          renderChoices();
        }
      );
    }

    function applyLookupBadge(d) {
      if (!d) return;
      if (d.isLive) {
        badgeEl.textContent = 'CANLI';
        badgeEl.classList.add('live');
        badgeEl.style.display = 'inline-block';
      } else if (d.bestLabel) {
        badgeEl.textContent = d.bestLabel;
        badgeEl.classList.remove('live');
        badgeEl.style.display = 'inline-block';
      }
    }

    function closeMenu() {
      isMenuOpen = false;
      menu.classList.remove('open');
    }

    function triggerQuickDownload(extraOpts) {
      closeMenu();
      if (isDrmProtected(mediaEl)) {
        flashStatus('DRM korumalı!', '#fbbf24');
        return;
      }
      const resolved = resolveCurrentTarget();
      flashStatus('Başlatılıyor...', '#60a5fa');

      chrome.runtime.sendMessage(
        {
          type: 'quick_download',
          data: {
            url: extraOpts.overrideUrl || resolved.url,
            pageUrl: location.href,
            title: extraOpts.title || document.title || 'Video',
            ...extraOpts,
          },
        },
        res => {
          if (chrome.runtime.lastError || !res || !res.ok) {
            if (res?.reason === 'unauthorized') flashStatus('Eşleştirme gerekli!', '#fde047');
            else flashStatus('VoltGet kapalı!', '#fca5a5');
          } else {
            flashStatus('İndirme başladı ✓', '#4ade80');
          }
        }
      );
    }

    function triggerDialog(extra) {
      closeMenu();
      if (isDrmProtected(mediaEl)) {
        flashStatus('DRM korumalı!', '#fbbf24');
        return;
      }
      flashStatus('Kontrol ediliyor...', '#60a5fa');
      const resolved = resolveCurrentTarget();

      chrome.runtime.sendMessage(
        { type: 'get_best_stream', pageUrl: location.href },
        bestStream => {
          const isPortal = VIDEO_PORTAL_RE.test(location.hostname);
          const realUrl =
            extra?.overrideUrl ||
            (resolved.isResolved
              ? resolved.url
              : isPortal
                ? location.href
                : bestStream?.url || resolved.url || location.href);

          chrome.runtime.sendMessage(
            {
              type: 'user_request_download',
              data: {
                url: realUrl,
                rawUrl: bestStream?.rawUrl || undefined,
                referer: bestStream?.referer || undefined,
                origin: bestStream?.origin || undefined,
                resolvedVideoUrl: resolved.isResolved || !!extra?.overrideUrl,
                pageUrl: location.href,
                title: currentLookup?.data?.title || document.title || 'Video',
                asAudio: !!extra?.asAudio,
                clipStart: extra?.clipStart,
                allowPlaylist: !!extra?.allowPlaylist,
                showDialog: true,
                userInitiated: true,
              },
            },
            res => {
              if (chrome.runtime.lastError || !res || !res.ok) {
                if (res?.reason === 'unauthorized') flashStatus('Eşleştirme gerekli!', '#fde047');
                else flashStatus('VoltGet kapalı!', '#fca5a5');
              } else {
                flashStatus('VoltGet’e gönderildi ✓', '#4ade80');
              }
            }
          );
        }
      );
    }

    // Ana butona 1 tık: ön-analiz hazırsa 1 tıkla indir, değilse dialog aç
    directBtn.addEventListener('click', e => {
      e.stopPropagation();
      if (currentLookup?.state === 'ready' && currentLookup.data) {
        const best = isAudioTag
          ? { asAudio: true }
          : {
              formatId: currentLookup.data.video?.[0]?.id || 'best',
              isLive: !!currentLookup.data.isLive,
              title: currentLookup.data.title,
            };
        triggerQuickDownload(best);
      } else {
        triggerDialog({ asAudio: isAudioTag });
      }
    });

    caretBtn.addEventListener('click', e => {
      e.stopPropagation();
      isMenuOpen = !isMenuOpen;
      menu.classList.toggle('open', isMenuOpen);
      if (isMenuOpen) {
        menu.classList.toggle('align-left', preferredCorner.endsWith('left'));
        menu.classList.toggle('align-top', preferredCorner.startsWith('bottom'));
        ensureLookup();
        renderChoices();
      }
    });

    closeBtn.addEventListener('click', e => {
      e.stopPropagation();
      siteDismissed = true;
      destroyAllOverlays();
    });

    clipBtn.addEventListener('click', e => {
      e.stopPropagation();
      const curSec = Math.floor(mediaEl.currentTime || 0);
      triggerDialog({ clipStart: formatTimestamp(curSec) });
    });

    playlistBtn.addEventListener('click', e => {
      e.stopPropagation();
      const resolved = resolveCurrentTarget();
      if (resolved.playlistUrl) {
        triggerQuickDownload({ overrideUrl: resolved.playlistUrl, allowPlaylist: true });
      }
    });

    shadow.querySelector('[data-action="dialog"]').addEventListener('click', e => {
      e.stopPropagation();
      triggerDialog({});
    });

    fsBtn.addEventListener('click', e => {
      e.stopPropagation();
      saveOverlayPrefs({ hideInFullscreen: !hideInFullscreen });
      renderChoices();
    });

    shadow.querySelector('[data-action="exclude-site"]').addEventListener('click', e => {
      e.stopPropagation();
      const dom = cleanDomain(location.href);
      chrome.runtime.sendMessage({ type: 'toggle_domain_exclude', domain: dom }, () => {
        destroyAllOverlays();
      });
    });

    // Sürükle & Köşeye Yapıştır (Corner-Snap + site bazlı hafıza)
    let dragging = false;
    gripEl.addEventListener('pointerdown', e => {
      e.stopPropagation();
      e.preventDefault();
      dragging = true;
      gripEl.setPointerCapture?.(e.pointerId);
      const onMove = ev => {
        if (!dragging) return;
        const vRect = mediaEl.getBoundingClientRect();
        const midX = vRect.left + vRect.width / 2;
        const midY = vRect.top + vRect.height / 2;
        const horiz = ev.clientX < midX ? 'left' : 'right';
        const vert = ev.clientY < midY ? 'top' : 'bottom';
        const nextCorner = `${vert}-${horiz}`;
        if (nextCorner !== preferredCorner) {
          preferredCorner = nextCorner;
          updatePosition();
        }
      };
      const onUp = () => {
        if (!dragging) return;
        dragging = false;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        saveOverlayPrefs({ corner: preferredCorner });
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });

    const onDocClick = () => {
      if (isMenuOpen) closeMenu();
    };
    document.addEventListener('click', onDocClick);

    function updatePosition() {
      if (!mediaEl.isConnected) {
        destroy();
        activeVideoOverlays.delete(mediaEl);
        return;
      }
      const vRect = mediaEl.getBoundingClientRect();
      if (
        vRect.width < 120 ||
        vRect.height < (isAudioTag ? 20 : 90) ||
        vRect.bottom < 0 ||
        vRect.top > window.innerHeight
      ) {
        host.style.display = 'none';
        return;
      }
      const fsEl = document.fullscreenElement;
      const inFs = Boolean(fsEl && (fsEl === mediaEl || fsEl.contains(mediaEl)));
      if (inFs && hideInFullscreen) {
        host.style.display = 'none';
        return;
      }
      host.style.display = 'block';

      const pillW = host.offsetWidth || 165;
      const pillH = host.offsetHeight || 34;

      if (inFs) {
        if (host.parentElement !== fsEl) fsEl.appendChild(host);
        host.style.position = 'fixed';
        host.style.top = preferredCorner.startsWith('top') ? '16px' : 'auto';
        host.style.bottom = preferredCorner.startsWith('bottom') ? '68px' : 'auto';
        host.style.left = preferredCorner.endsWith('left') ? '20px' : 'auto';
        host.style.right = preferredCorner.endsWith('right') ? '24px' : 'auto';
      } else {
        if (host.parentElement !== document.body) document.body.appendChild(host);
        host.style.position = 'absolute';
        host.style.right = 'auto';
        host.style.bottom = 'auto';
        const top = preferredCorner.startsWith('bottom')
          ? window.scrollY + vRect.bottom - pillH - 12
          : window.scrollY + vRect.top + 10;
        let left = preferredCorner.endsWith('left')
          ? window.scrollX + vRect.left + 10
          : window.scrollX + vRect.right - pillW - 10;
        if (left < window.scrollX + vRect.left + 8) left = window.scrollX + vRect.left + 8;
        host.style.top = Math.max(0, top) + 'px';
        host.style.left = Math.max(0, left) + 'px';
      }
    }

    function showOverlay() {
      updatePosition();
      host.style.opacity = '1';
      host.style.transform = 'translateY(0)';
      clearTimeout(hideTimeout);
      syncStreamFromBackground();
      // Canlı ön-analizi sessizce tetikle (desteklenen video sitelerinde)
      if (!isAudioTag && VIDEO_PORTAL_RE.test(location.hostname)) {
        ensureLookup();
      }
    }

    function scheduleHide() {
      if (isMenuOpen || dragging) return;
      clearTimeout(hideTimeout);
      hideTimeout = setTimeout(() => {
        if (!isMenuOpen && !dragging) {
          host.style.opacity = '0';
          host.style.transform = 'translateY(-4px)';
        }
      }, 2600);
    }

    const playerContainer =
      mediaEl.closest(
        '#movie_player, .html5-video-player, .video-player, .player-container, .player, .jwplayer, .video-js, [data-player]'
      ) || mediaEl.parentElement;

    mediaEl.addEventListener('mouseenter', showOverlay);
    mediaEl.addEventListener('mousemove', showOverlay);
    mediaEl.addEventListener('mouseleave', scheduleHide);
    mediaEl.addEventListener('play', showOverlay);

    if (playerContainer && playerContainer !== mediaEl) {
      playerContainer.addEventListener('mouseenter', showOverlay);
      playerContainer.addEventListener('mousemove', showOverlay);
      playerContainer.addEventListener('mouseleave', scheduleHide);
    }

    host.addEventListener('mouseenter', () => {
      clearTimeout(hideTimeout);
      host.style.opacity = '1';
    });
    host.addEventListener('mouseleave', scheduleHide);

    function destroy() {
      clearTimeout(hideTimeout);
      document.removeEventListener('click', onDocClick);
      mediaEl.removeEventListener('encrypted', onEncrypted);
      mediaEl.removeEventListener('mouseenter', showOverlay);
      mediaEl.removeEventListener('mousemove', showOverlay);
      mediaEl.removeEventListener('mouseleave', scheduleHide);
      mediaEl.removeEventListener('play', showOverlay);
      if (playerContainer && playerContainer !== mediaEl) {
        playerContainer.removeEventListener('mouseenter', showOverlay);
        playerContainer.removeEventListener('mousemove', showOverlay);
        playerContainer.removeEventListener('mouseleave', scheduleHide);
      }
      host.remove();
    }

    document.body.appendChild(host);
    activeVideoOverlays.set(mediaEl, { host, updatePosition, destroy });
    updatePosition();

    const initialResolved = resolveVideoOwnUrl(mediaEl);
    if (initialResolved.url && isRealMedia(initialResolved.url)) {
      reportMedia(initialResolved.url);
    }
  }

  function scanAndAttachMedia() {
    if (!overlayEnabled) return;
    const nodes = document.querySelectorAll('video, audio[controls]');
    for (let i = 0; i < nodes.length; i++) {
      createMediaOverlay(nodes[i]);
    }
  }

  let rafScheduled = false;
  function updateAllPositions() {
    if (rafScheduled || activeVideoOverlays.size === 0) return;
    rafScheduled = true;
    requestAnimationFrame(() => {
      rafScheduled = false;
      for (const entry of activeVideoOverlays.values()) {
        entry.updatePosition();
      }
    });
  }
  window.addEventListener('resize', updateAllPositions, { passive: true });
  window.addEventListener('scroll', updateAllPositions, { passive: true });
  document.addEventListener('fullscreenchange', updateAllPositions);

  let scanTimer = null;
  function scheduleScan() {
    if (!overlayEnabled || scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = null;
      scanAndAttachMedia();
    }, 250);
  }

  const observer = new MutationObserver(scheduleScan);
  observer.observe(document.documentElement, { childList: true, subtree: true });

  const onSpaNav = () => {
    siteDismissed = false;
    setTimeout(scanAndAttachMedia, 400);
    setTimeout(scanAndAttachMedia, 1200);
  };
  window.addEventListener('yt-navigate-finish', onSpaNav);
  window.addEventListener('popstate', onSpaNav);

  window.__voltget_teardown = () => {
    destroyAllOverlays();
    observer.disconnect();
    document.removeEventListener('click', onAltClickCapture, true);
    window.removeEventListener('resize', updateAllPositions);
    window.removeEventListener('scroll', updateAllPositions);
    document.removeEventListener('fullscreenchange', updateAllPositions);
    window.removeEventListener('yt-navigate-finish', onSpaNav);
    window.removeEventListener('popstate', onSpaNav);
  };

  void syncOverlayPermissions();

  // Ağ istekleri sniffer (yalnızca gerçek medya akışları)
  (function hookNetwork() {
    if (window.__voltget_net_hooked) return;
    window.__voltget_net_hooked = true;
    const origFetch = window.fetch;
    window.fetch = async function () {
      const args = Array.prototype.slice.call(arguments);
      const url = typeof args[0] === 'string' ? args[0] : args[0] && args[0].url;
      if (url && isRealMedia(url)) reportMedia(url);
      return origFetch.apply(this, args);
    };

    const origOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url) {
      if (typeof url === 'string' && isRealMedia(url)) reportMedia(url);
      const rest = Array.prototype.slice.call(arguments, 2);
      return origOpen.apply(this, [method, url].concat(rest));
    };
  })();
})();
