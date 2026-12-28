// VoltGet - MDM-Kalitesinde Pro Video Yakalama Çubuğu, Canlı Kalite Menüsü ve Medya Algılayıcı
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
  // Konumlar: outside-top-right (varsayılan, videonun dışında!) | outside-top-left | outside-bottom-right | top-center | top-right | top-left | bottom-right | bottom-left
  let preferredCorner = 'outside-top-right';
  let lastReportedMediaUrl = '';
  let activeVisibleEntry = null; // Aynı anda sayfada YALNIZCA 1 VoltGet çubuğu görünür!
  const dismissedMedia = new WeakSet();
  const reportedMedia = new Set();
  const activeVideoOverlays = new Map(); // mediaEl -> { host, updatePosition, hideImmediately, destroy }
  const lookupCache = new Map(); // url -> { state, data, reason?, at }

  function cleanDomain(u) {
    try {
      return new URL(u).hostname.replace(/^(www|m|mobile|music)\./i, '').toLowerCase();
    } catch {
      return '';
    }
  }

  function detectDarkScheme() {
    try {
      const bg = getComputedStyle(document.body || document.documentElement).backgroundColor;
      const m = bg && bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/);
      if (m) {
        const alpha = m[4] === undefined ? 1 : parseFloat(m[4]);
        if (alpha > 0.2) {
          const lum = 0.2126 * Number(m[1]) + 0.7152 * Number(m[2]) + 0.0722 * Number(m[3]);
          return lum < 128;
        }
      }
      if (document.documentElement.hasAttribute('dark')) return true;
      return window.matchMedia?.('(prefers-color-scheme: dark)')?.matches ?? true;
    } catch {
      return true;
    }
  }

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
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
    activeVisibleEntry = null;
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

      if (host === 'vimeo.com' || host === 'dailymotion.com') {
        return { url: location.href, isResolved: true, playlistUrl: null };
      }

      const embeddedYt = resolveEmbeddedYouTube(mediaEl);
      if (embeddedYt) return { url: embeddedYt, isResolved: true, playlistUrl: null };
    } catch {}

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

    if (lastReportedMediaUrl) {
      return { url: lastReportedMediaUrl, isResolved: false, playlistUrl: null };
    }

    const metaVideo = extractPageMetadataVideo();
    if (metaVideo) return { url: metaVideo, isResolved: false, playlistUrl: null };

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
    // Arka plan / hero / önizleme döngü videolarını (sessiz + loop + kontrolsüz) kesinlikle atla
    if (el.muted && el.loop) return true;
    const isShort = Number.isFinite(el.duration) && el.duration > 0 && el.duration <= 15;
    return !!(el.muted && isShort);
  }

  function isInMiniplayerOrDecorative(el) {
    try {
      if (el.getAttribute('aria-hidden') === 'true') return true;
      if (el.closest?.('ytd-miniplayer, .ytp-player-minimized, [aria-hidden="true"]')) return true;
      const cs = getComputedStyle(el);
      if (
        cs.display === 'none' ||
        cs.visibility === 'hidden' ||
        parseFloat(cs.opacity || '1') < 0.1
      )
        return true;
      // Arka plan kapak videoları (pointer-events: none ve kontrolsüz)
      if (cs.pointerEvents === 'none' && !el.controls && el.muted) return true;
    } catch {}
    return false;
  }

  function isInteractiveControlElement(node) {
    if (!node || node.nodeType !== 1) return false;
    const tag = node.tagName;
    if (tag === 'BUTTON' || tag === 'A' || tag === 'INPUT' || tag === 'SELECT') return true;
    const role = (node.getAttribute('role') || '').toLowerCase();
    if (role === 'button' || role === 'link' || role === 'menuitem') return true;
    const hint = `${node.getAttribute('aria-label') || ''} ${node.getAttribute('title') || ''} ${typeof node.className === 'string' ? node.className : ''} ${node.id || ''}`;
    if (/(?:close|kapat|dismiss|cancel|skip|fullscreen|mute|settings|exit|back)/i.test(hint)) {
      return true;
    }
    return false;
  }

  function hasControlUnderRect(left, top, width, height, mediaEl, host) {
    try {
      const sampleXs = [left + 8, left + width * 0.5, left + width - 8];
      const cy = top + height * 0.5;
      if (cy < 0 || cy > window.innerHeight) return false;
      for (const cx of sampleXs) {
        if (cx < 0 || cx > window.innerWidth) continue;
        const stack = document.elementsFromPoint(cx, cy);
        for (let i = 0; i < Math.min(stack.length, 5); i++) {
          const el = stack[i];
          if (!el || el === host || host.contains(el) || el === mediaEl) continue;
          if (el === document.body || el === document.documentElement) break;
          if (isInteractiveControlElement(el)) return true;
        }
      }
    } catch {}
    return false;
  }

  function isMediaVisibleOnScreen(mediaEl, playerContainer, host, vRect) {
    try {
      const cx = Math.min(window.innerWidth - 2, Math.max(2, vRect.left + vRect.width / 2));
      const cy = Math.min(window.innerHeight - 2, Math.max(2, vRect.top + vRect.height / 2));
      const stack = document.elementsFromPoint(cx, cy);
      if (!stack || stack.length === 0) return true;
      for (let i = 0; i < Math.min(stack.length, 8); i++) {
        const el = stack[i];
        if (
          el === mediaEl ||
          el === host ||
          host.contains(el) ||
          (playerContainer && (el === playerContainer || playerContainer.contains(el)))
        ) {
          return true;
        }
      }
      // Merkez başka bir modal/çekmece/header ile tamamen örtülmüş!
      return false;
    } catch {
      return true;
    }
  }

  function isDrmProtected(el) {
    try {
      if (el.mediaKeys) return true;
      if (el.__voltget_drm) return true;
    } catch {}
    return false;
  }

  // ---- MDM-İlhamlı Zarif Light/Dark Shadow DOM Stilleri ----
  const SHADOW_STYLES = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .vg-root {
      --go: #2563eb;
      --go-hi: #1d4ed8;
      --go-ink: #ffffff;
      --accent: #2563eb;
      --ok: #15803d;
      --warn: #b45309;
      --err: #dc2626;
      --bg: #fcfcfb;
      --bg2: #eef1f6;
      --bd: #cbd5e1;
      --edge: #78818f;
      --tx: #0f172a;
      --tx2: #64748b;
      --hov: rgba(37, 99, 235, 0.12);
      --sh: 0 2px 5px rgba(15, 23, 42, 0.18), 0 10px 24px rgba(15, 23, 42, 0.22);
      --font: "Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, Roboto, sans-serif;
      position: relative;
      display: inline-block;
      font-family: var(--font);
      user-select: none;
      -webkit-user-select: none;
    }
    .vg-root.dark {
      --go: #2563eb;
      --go-hi: #3b82f6;
      --go-ink: #ffffff;
      --accent: #60a5fa;
      --ok: #4ade80;
      --warn: #fbbf24;
      --err: #fca5a5;
      --bg: #0c1a33;
      --bg2: #081226;
      --bd: #25385c;
      --edge: #5d739e;
      --tx: #f1f5f9;
      --tx2: #9fb0cc;
      --hov: rgba(59, 130, 246, 0.22);
      --sh: 0 3px 8px rgba(0, 0, 0, 0.48), 0 14px 30px rgba(0, 0, 0, 0.52);
    }

    /* Yükseltilmiş kompakt MDM-tarzı ana çubuk (32px yükseklik) */
    .vg-pill {
      display: inline-flex;
      align-items: stretch;
      gap: 3px;
      height: 32px;
      padding: 2px;
      background: linear-gradient(180deg, var(--bg), var(--bg2));
      border: 1px solid var(--edge);
      border-radius: 7px;
      box-shadow: var(--sh);
      color: var(--tx);
      font: 600 12px/1 var(--font);
      white-space: nowrap;
      opacity: 0;
      visibility: hidden;
      pointer-events: none;
      transform: translateY(-3px);
      transition: opacity 0.16s ease-out, transform 0.16s ease-out, box-shadow 0.16s ease;
    }
    .vg-pill.shown { opacity: 1; visibility: visible; pointer-events: auto; transform: none; }
    .vg-pill.shown.faint { opacity: 0.34; transition-duration: 0.35s; }
    .vg-pill.shown.faint:hover, .vg-pill.shown.faint:focus-within { opacity: 1; transition-duration: 0.1s; }
    .vg-pill.dragging {
      cursor: grabbing;
      transition: none;
      transform: scale(1.02);
      box-shadow: 0 6px 14px rgba(0, 0, 0, 0.35), 0 18px 36px rgba(0, 0, 0, 0.4);
    }
    .vg-pill.drm { border-color: var(--warn); }

    button {
      all: unset;
      box-sizing: border-box;
      display: inline-flex;
      align-items: center;
      color: inherit;
      cursor: pointer;
      font: inherit;
    }

    /* 6 noktalı sürükleme tutamacı */
    .vg-grip {
      display: grid;
      flex: 0 0 14px;
      place-content: center;
      grid-template-columns: repeat(2, 2.2px);
      gap: 2.2px;
      border-radius: 4px;
      cursor: grab;
      touch-action: none;
      color: var(--tx2);
    }
    .vg-grip i { display: block; width: 2.2px; height: 2.2px; border-radius: 50%; background: currentColor; opacity: 0.7; }
    .vg-grip:hover { background: var(--hov); color: var(--tx); }
    .vg-grip:active { cursor: grabbing; }

    /* Ana mavi indirme butonu */
    .vg-go {
      gap: 6px;
      padding: 0 9px 0 7px;
      border-radius: 4px;
      background: var(--go);
      color: var(--go-ink);
      font-weight: 700;
      box-shadow: inset 0 -1px 0 rgba(0, 0, 0, 0.18);
      transition: background 0.12s ease;
    }
    .vg-go:hover { background: var(--go-hi); }
    .vg-pill.drm .vg-go { background: transparent; color: var(--warn); box-shadow: none; cursor: default; }
    .vg-pill[data-state="sent"] .vg-go { background: #16a34a; color: #fff; }
    .vg-pill[data-state="err"] .vg-go { background: #dc2626; color: #fff; }
    .vg-pill[data-state="warn"] .vg-go { background: #d97706; color: #fff; }

    /* Kalite rozeti (1080p / 4K / CANLI) */
    .vg-chip {
      font-size: 10px;
      font-weight: 800;
      padding: 2px 5px;
      border-radius: 4px;
      background: rgba(255, 255, 255, 0.22);
      color: #fff;
      letter-spacing: 0.02em;
    }
    .vg-chip.live { background: #ef4444; color: #fff; }

    /* Sağdaki ayrı kare açılır menü ve kapat butonları */
    .vg-more, .vg-x {
      width: 24px;
      justify-content: center;
      flex: none;
      color: var(--tx2);
      border: 1px solid var(--bd);
      border-radius: 4px;
      background: var(--bg);
      transition: background 0.12s ease, color 0.12s ease;
    }
    .vg-more:hover, .vg-more[aria-expanded="true"] { background: var(--hov); color: var(--tx); }
    .vg-more svg { transition: transform 0.16s ease; }
    .vg-more[aria-expanded="true"] svg { transform: rotate(180deg); }
    .vg-x:hover { background: rgba(239, 68, 68, 0.18); color: var(--err); border-color: rgba(239, 68, 68, 0.4); }

    /* Küçük videolarda kompakt mod */
    .vg-pill.compact .vg-label, .vg-pill.compact .vg-chip { display: none; }
    .vg-pill.compact .vg-go { padding: 0 7px; }

    /* Hover ipucu (MDM tarzı) */
    .vg-tip {
      position: absolute;
      top: calc(100% + 5px);
      right: 0;
      max-width: 280px;
      width: max-content;
      padding: 6px 9px;
      border-radius: 6px;
      pointer-events: none;
      background: var(--bg);
      color: var(--tx);
      border: 1px solid var(--edge);
      box-shadow: var(--sh);
      font: 400 11px/1.4 var(--font);
      white-space: normal;
      opacity: 0;
      transform: translateY(-2px);
      transition: opacity 0.14s ease, transform 0.14s ease;
      z-index: 2;
    }
    .vg-tip.on { opacity: 1; transform: none; }
    .vg-tip.align-left { right: auto; left: 0; }
    .vg-tip strong { display: block; font-weight: 700; }
    .vg-tip span { display: block; color: var(--tx2); font-size: 10.5px; }

    /* Zengin MDM-tarzı açılır menü (318px) */
    .vg-menu {
      display: none;
      position: absolute;
      top: calc(100% + 6px);
      right: 0;
      width: 318px;
      max-width: calc(100vw - 16px);
      padding: 6px;
      border-radius: 10px;
      background: var(--bg);
      color: var(--tx);
      border: 1px solid var(--edge);
      box-shadow: var(--sh);
      font: 400 12px/1.25 var(--font);
      flex-direction: column;
      gap: 4px;
      z-index: 5;
    }
    .vg-menu.open { display: flex; }
    .vg-menu.align-left { right: auto; left: 0; }
    .vg-menu.align-top { top: auto; bottom: calc(100% + 6px); }

    /* Menü başlığı (Logo + Video başlığı + Süre/Domain) */
    .vg-mh {
      display: flex;
      align-items: center;
      gap: 9px;
      padding: 5px 7px 6px;
    }
    .vg-mh-icon {
      width: 26px;
      height: 26px;
      border-radius: 7px;
      background: linear-gradient(135deg, #2563eb, #0284c7);
      color: #fff;
      display: flex;
      align-items: center;
      justify-content: center;
      flex: none;
    }
    .vg-mh-text { min-width: 0; flex: 1; }
    .vg-mh-title {
      font-weight: 700;
      font-size: 12px;
      color: var(--tx);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .vg-mh-sub {
      font-size: 10.5px;
      color: var(--tx2);
      margin-top: 2px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .vg-hr { height: 1px; background: var(--bd); margin: 3px 2px; }

    /* Sekme çubuğu (Video / Ses / Sessiz / Altyazı) */
    .vg-tabs {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 3px;
      background: var(--bg2);
      padding: 3px;
      border-radius: 7px;
      border: 1px solid var(--bd);
    }
    .vg-tab {
      justify-content: center;
      padding: 5px 4px;
      border-radius: 5px;
      font-size: 11px;
      font-weight: 700;
      color: var(--tx2);
      transition: background 0.12s ease, color 0.12s ease;
    }
    .vg-tab:hover { color: var(--tx); }
    .vg-tab.active { background: var(--go); color: #fff; }

    /* Kalite satırları */
    .vg-rows {
      display: flex;
      flex-direction: column;
      gap: 2px;
      max-height: min(230px, 40vh);
      overflow-y: auto;
      overscroll-behavior: contain;
      scrollbar-width: thin;
      scrollbar-color: var(--bd) transparent;
    }
    .vg-rows::-webkit-scrollbar { width: 6px; }
    .vg-rows::-webkit-scrollbar-thumb { background: var(--bd); border-radius: 99px; }

    .vg-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      width: 100%;
      min-height: 30px;
      padding: 5px 8px;
      border-radius: 6px;
      font-size: 12px;
      font-weight: 600;
      color: var(--tx);
      transition: background 0.1s ease;
    }
    .vg-row:hover { background: var(--hov); }
    .vg-row-l { display: flex; align-items: center; gap: 7px; min-width: 0; overflow: hidden; }
    .vg-row-l span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .vg-ext {
      font-size: 9.5px;
      font-weight: 800;
      padding: 2px 5px;
      border-radius: 4px;
      background: var(--bg2);
      border: 1px solid var(--bd);
      color: var(--tx2);
      text-transform: uppercase;
      flex: none;
    }
    .vg-row-r {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 11px;
      color: var(--tx2);
      font-variant-numeric: tabular-nums;
      flex: none;
    }
    .vg-row-dl { opacity: 0; color: var(--accent); transition: opacity 0.1s ease; }
    .vg-row:hover .vg-row-dl { opacity: 1; }

    /* Alt eylem satırları */
    .vg-item {
      display: flex;
      align-items: center;
      gap: 8px;
      width: 100%;
      height: 29px;
      padding: 0 8px;
      border-radius: 6px;
      font-size: 11.5px;
      font-weight: 600;
      color: var(--tx);
      transition: background 0.1s ease;
    }
    .vg-item:hover { background: var(--hov); }
    .vg-item.accent { color: var(--accent); }
    .vg-item.danger { color: var(--err); }
    .vg-item.danger:hover { background: rgba(239, 68, 68, 0.14); }
    .vg-item-row { display: grid; grid-template-columns: 1fr 1fr; gap: 4px; }

    .vg-status {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      padding: 14px 10px;
      font-size: 11.5px;
      color: var(--tx2);
      text-align: center;
      white-space: normal;
    }
    .vg-spin {
      width: 14px;
      height: 14px;
      border-radius: 50%;
      border: 2px solid var(--bd);
      border-top-color: var(--accent);
      animation: vgspin 0.7s linear infinite;
      flex: none;
    }
    @keyframes vgspin { to { transform: rotate(360deg); } }
  `;

  const ICON_BOLT = `<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>`;
  const ICON_LOCK = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`;
  const ICON_CHEVRON = `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>`;
  const ICON_X = `<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`;
  const ICON_DL = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`;
  const ICON_SCISSORS = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><line x1="20" y1="4" x2="8.12" y2="15.88"/><line x1="14.47" y1="14.48" x2="20" y2="20"/></svg>`;
  const ICON_SLIDERS = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/></svg>`;
  const ICON_LIST = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>`;
  const ICON_RESET = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></svg>`;
  const ICON_EYE_OFF = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" y1="2" x2="22" y2="22"/></svg>`;

  function createMediaOverlay(mediaEl) {
    if (!overlayEnabled || activeVideoOverlays.has(mediaEl) || dismissedMedia.has(mediaEl)) return;
    const isAudioTag = mediaEl.tagName === 'AUDIO';
    if (isAudioTag && !mediaEl.controls) return;
    if (!isAudioTag && (isShortMutedLoopClip(mediaEl) || isInMiniplayerOrDecorative(mediaEl)))
      return;

    const isYouTube = /youtube\.com|youtu\.be/i.test(location.hostname);
    if (
      !isYouTube &&
      !isAudioTag &&
      mediaEl.closest?.('.ad-banner, .advertisement, [id*="google_ads"], [class*="ad-container"]')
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
    // KRİTİK: Başlangıçta gizli ve pointer-events: none — alttaki kapatma (✕) butonlarını ASLA bloke etmez!
    host.style.cssText = 'position:fixed;z-index:2147483640;pointer-events:none;display:none;';

    const shadow = host.attachShadow({ mode: 'closed' });
    const dark = detectDarkScheme();
    shadow.innerHTML = `
      <style>${SHADOW_STYLES}</style>
      <div class="vg-root ${dark ? 'dark' : ''}">
        <div class="vg-pill">
          <span class="vg-grip" title="Sürükleyerek köşeye veya kenara yerleştir"><i></i><i></i><i></i><i></i><i></i><i></i></span>
          <button type="button" class="vg-go">
            <span class="vg-ico">${ICON_BOLT}</span>
            <span class="vg-label">${isAudioTag ? 'Sesi İndir' : 'İndir'}</span>
            <span class="vg-chip" style="display:none"></span>
          </button>
          <button type="button" class="vg-more" aria-expanded="false" title="Kaliteler ve seçenekler">${ICON_CHEVRON}</button>
          <button type="button" class="vg-x" title="Bu videoda gizle">${ICON_X}</button>
        </div>
        <div class="vg-tip">
          <strong class="vg-tip-what">VoltGet ile tek tıkla indir</strong>
          <span class="vg-tip-how">Ok ile kalite seç • Tutamaçtan sürükle</span>
        </div>
        <div class="vg-menu" role="menu">
          <div class="vg-mh">
            <div class="vg-mh-icon">${ICON_BOLT}</div>
            <div class="vg-mh-text">
              <div class="vg-mh-title">${escapeHtml(document.title || 'Video')}</div>
              <div class="vg-mh-sub">${escapeHtml(cleanDomain(location.href) || 'Medya akışı')}</div>
            </div>
          </div>
          <div class="vg-hr"></div>
          <div class="vg-tabs">
            <button type="button" class="vg-tab active" data-tab="video">Video</button>
            <button type="button" class="vg-tab" data-tab="audio">Ses</button>
            <button type="button" class="vg-tab" data-tab="silent">Sessiz</button>
            <button type="button" class="vg-tab" data-tab="sub">Altyazı</button>
          </div>
          <div class="vg-rows"></div>
          <div class="vg-hr"></div>
          <button type="button" class="vg-item" data-action="clip-here">${ICON_SCISSORS}<span class="vg-clip-text">Bu konumdan kesit indir</span></button>
          <button type="button" class="vg-item" data-action="playlist" style="display:none">${ICON_LIST}<span>Tüm oynatma listesini indir</span></button>
          <button type="button" class="vg-item accent" data-action="dialog">${ICON_SLIDERS}<span>Detaylı indirme penceresini aç...</span></button>
          <div class="vg-hr"></div>
          <div class="vg-item-row">
            <button type="button" class="vg-item" data-action="reset-pos">${ICON_RESET}<span>Köşeye sıfırla</span></button>
            <button type="button" class="vg-item" data-action="toggle-fs"><span class="vg-fs-text">Tam ekranda gizle</span></button>
          </div>
          <button type="button" class="vg-item danger" data-action="exclude-site">${ICON_EYE_OFF}<span>Bu sitede gösterme</span></button>
        </div>
      </div>
    `;

    const rootEl = shadow.querySelector('.vg-root');
    const pillEl = shadow.querySelector('.vg-pill');
    const gripEl = shadow.querySelector('.vg-grip');
    const goBtn = shadow.querySelector('.vg-go');
    const icoEl = shadow.querySelector('.vg-ico');
    const labelEl = shadow.querySelector('.vg-label');
    const chipEl = shadow.querySelector('.vg-chip');
    const moreBtn = shadow.querySelector('.vg-more');
    const xBtn = shadow.querySelector('.vg-x');
    const tipEl = shadow.querySelector('.vg-tip');
    const tipWhat = shadow.querySelector('.vg-tip-what');
    const menuEl = shadow.querySelector('.vg-menu');
    const mhTitle = shadow.querySelector('.vg-mh-title');
    const mhSub = shadow.querySelector('.vg-mh-sub');
    const rowsEl = shadow.querySelector('.vg-rows');
    const tabBtns = shadow.querySelectorAll('.vg-tab');
    const clipBtn = shadow.querySelector('[data-action="clip-here"]');
    const clipTextEl = shadow.querySelector('.vg-clip-text');
    const playlistBtn = shadow.querySelector('[data-action="playlist"]');
    const resetPosBtn = shadow.querySelector('[data-action="reset-pos"]');
    const fsBtn = shadow.querySelector('[data-action="toggle-fs"]');
    const fsTextEl = shadow.querySelector('.vg-fs-text');

    let isMenuOpen = false;
    let activeTab = isAudioTag ? 'audio' : 'video';
    let fadeTimer = null;
    let tipTimer = null;
    let stateResetTimer = null;
    let currentLookup = null;
    let lookupStartedFor = '';

    function updateDrmUi() {
      if (isDrmProtected(mediaEl)) {
        pillEl.classList.add('drm');
        icoEl.innerHTML = ICON_LOCK;
        labelEl.textContent = 'Korumalı video';
        chipEl.style.display = 'none';
      }
    }
    updateDrmUi();

    function flashPillState(state, text) {
      clearTimeout(stateResetTimer);
      pillEl.setAttribute('data-state', state);
      const baseText = isDrmProtected(mediaEl)
        ? 'Korumalı video'
        : isAudioTag
          ? 'Sesi İndir'
          : 'İndir';
      labelEl.textContent = text;
      stateResetTimer = setTimeout(() => {
        pillEl.removeAttribute('data-state');
        labelEl.textContent = baseText;
      }, 2400);
    }

    function setTab(tab) {
      activeTab = tab;
      tabBtns.forEach(b => b.classList.toggle('active', b.getAttribute('data-tab') === tab));
      renderMenuContent();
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

    function updateHeaderMeta() {
      const d = currentLookup?.data;
      const dom = cleanDomain(location.href) || 'web';
      const title = d?.title || document.title || 'Video';
      mhTitle.textContent = title;
      const dur = d?.duration || (Number.isFinite(mediaEl.duration) ? mediaEl.duration : 0);
      const parts = [];
      if (d?.isLive) parts.push('CANLI YAYIN');
      else if (dur > 0) parts.push(formatTimestamp(dur));
      parts.push(dom);
      if (d?.bestLabel) parts.push(`En iyi: ${d.bestLabel}`);
      mhSub.textContent = parts.join(' • ');
    }

    function renderFallbackHlsRows() {
      rowsEl.innerHTML = '';
      if (activeTab === 'video' || activeTab === 'silent') {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'vg-row';
        btn.innerHTML = `<span class="vg-row-l"><span class="vg-ext">MP4</span><span>En İyi Kalite (Orijinal Akış)</span></span><span class="vg-row-r"><span>Otomatik</span><span class="vg-row-dl">${ICON_DL}</span></span>`;
        btn.addEventListener('click', e => {
          e.stopPropagation();
          triggerQuickDownload({ formatId: 'best', asAudio: false });
        });
        rowsEl.appendChild(btn);
      } else if (activeTab === 'audio') {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'vg-row';
        btn.innerHTML = `<span class="vg-row-l"><span class="vg-ext">MP3</span><span>Sadece Ses (En Yüksek Kalite)</span></span><span class="vg-row-r"><span>320 kbps</span><span class="vg-row-dl">${ICON_DL}</span></span>`;
        btn.addEventListener('click', e => {
          e.stopPropagation();
          triggerQuickDownload({ asAudio: true });
        });
        rowsEl.appendChild(btn);
      } else {
        rowsEl.innerHTML = `<div class="vg-status">Bu akış için ayrı altyazı listesi algılanmadı.</div>`;
      }
    }

    function renderMenuContent() {
      updateHeaderMeta();
      const resolved = resolveCurrentTarget();
      playlistBtn.style.display = resolved.playlistUrl ? 'flex' : 'none';
      const curSec = Math.floor(mediaEl.currentTime || 0);
      clipBtn.style.display = !isAudioTag ? 'flex' : 'none';
      clipTextEl.textContent =
        curSec > 2 ? `${formatTimestamp(curSec)} konumundan kesit indir` : 'Kesit olarak indir...';
      fsTextEl.textContent = hideInFullscreen ? '✓ Tam ekranda gizli' : 'Tam ekranda gizle';

      if (isDrmProtected(mediaEl)) {
        rowsEl.innerHTML = `<div class="vg-status">Bu video DRM korumalı olduğu için kaydedilemez.</div>`;
        return;
      }

      if (
        !VIDEO_PORTAL_RE.test(location.hostname) &&
        (!currentLookup || currentLookup.state === 'error')
      ) {
        renderFallbackHlsRows();
        return;
      }

      if (!currentLookup || currentLookup.state === 'loading') {
        rowsEl.innerHTML = `<div class="vg-status"><span class="vg-spin"></span><span>Kaliteler ve boyutlar taranıyor...</span></div>`;
        return;
      }

      if (currentLookup.state === 'error' || !currentLookup.data) {
        if (currentLookup.reason === 'unauthorized') {
          rowsEl.innerHTML = `<div class="vg-status">Eklenti eşleştirmesi gerekiyor — VoltGet'ten token eşleştirin.</div>`;
        } else if (currentLookup.reason === 'offline') {
          rowsEl.innerHTML = `<div class="vg-status">VoltGet masaüstü uygulaması kapalı görünüyor.</div>`;
        } else {
          renderFallbackHlsRows();
        }
        return;
      }

      const d = currentLookup.data;
      rowsEl.innerHTML = '';

      if (activeTab === 'video') {
        const rows = Array.isArray(d.video) ? d.video : [];
        if (!rows.length) {
          renderFallbackHlsRows();
          return;
        }
        for (const row of rows) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'vg-row';
          const sizeStr = formatBytes(row.filesize);
          btn.innerHTML = `
            <span class="vg-row-l">
              <span class="vg-ext">${escapeHtml((row.ext || 'mp4').toUpperCase())}</span>
              <span>${escapeHtml(row.label)}</span>
            </span>
            <span class="vg-row-r">
              <span>${escapeHtml(sizeStr || (row.tbr ? Math.round(row.tbr) + ' kbps' : ''))}</span>
              <span class="vg-row-dl">${ICON_DL}</span>
            </span>
          `;
          btn.addEventListener('click', e => {
            e.stopPropagation();
            triggerQuickDownload({
              formatId: row.id,
              asAudio: false,
              isLive: !!d.isLive,
              title: d.title,
            });
          });
          rowsEl.appendChild(btn);
        }
      } else if (activeTab === 'silent') {
        const rows = Array.isArray(d.videoOnly) ? d.videoOnly : [];
        if (!rows.length) {
          rowsEl.innerHTML = `<div class="vg-status">Ayrı sessiz video akışı bulunamadı.</div>`;
          return;
        }
        for (const row of rows) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'vg-row';
          const sizeStr = formatBytes(row.filesize);
          btn.innerHTML = `
            <span class="vg-row-l">
              <span class="vg-ext">${escapeHtml((row.ext || 'mp4').toUpperCase())}</span>
              <span>${escapeHtml(row.label)}</span>
            </span>
            <span class="vg-row-r">
              <span>${escapeHtml(sizeStr)}</span>
              <span class="vg-row-dl">${ICON_DL}</span>
            </span>
          `;
          btn.addEventListener('click', e => {
            e.stopPropagation();
            triggerQuickDownload({
              formatId: row.id,
              isAudioOnly: true,
              asAudio: false,
              title: d.title,
            });
          });
          rowsEl.appendChild(btn);
        }
      } else if (activeTab === 'audio') {
        const mp3Btn = document.createElement('button');
        mp3Btn.type = 'button';
        mp3Btn.className = 'vg-row';
        mp3Btn.innerHTML = `
          <span class="vg-row-l"><span class="vg-ext">MP3</span><span>En Yüksek Ses Kalitesi</span></span>
          <span class="vg-row-r"><span>Dönüştür</span><span class="vg-row-dl">${ICON_DL}</span></span>
        `;
        mp3Btn.addEventListener('click', e => {
          e.stopPropagation();
          triggerQuickDownload({ asAudio: true, title: d.title });
        });
        rowsEl.appendChild(mp3Btn);

        const rows = Array.isArray(d.audio) ? d.audio : [];
        for (const row of rows) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'vg-row';
          const sizeStr = formatBytes(row.filesize);
          btn.innerHTML = `
            <span class="vg-row-l">
              <span class="vg-ext">${escapeHtml((row.ext || 'm4a').toUpperCase())}</span>
              <span>${escapeHtml(row.label)}</span>
            </span>
            <span class="vg-row-r">
              <span>${escapeHtml(sizeStr || 'Ses')}</span>
              <span class="vg-row-dl">${ICON_DL}</span>
            </span>
          `;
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
          rowsEl.appendChild(btn);
        }
      } else if (activeTab === 'sub') {
        const subs = Array.isArray(d.subtitles) ? d.subtitles : [];
        if (!subs.length) {
          rowsEl.innerHTML = `<div class="vg-status">Bu video için altyazı bulunamadı.</div>`;
          return;
        }
        for (const sub of subs) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'vg-row';
          btn.innerHTML = `
            <span class="vg-row-l">
              <span class="vg-ext">SRT</span>
              <span>${escapeHtml(sub.name)} (${escapeHtml(sub.lang)})</span>
            </span>
            <span class="vg-row-r">
              <span>${sub.auto ? 'Otomatik' : 'Manuel'}</span>
              <span class="vg-row-dl">${ICON_DL}</span>
            </span>
          `;
          btn.addEventListener('click', e => {
            e.stopPropagation();
            triggerQuickDownload({
              subtitleLang: sub.lang,
              subtitleOnly: true,
              title: d.title,
            });
          });
          rowsEl.appendChild(btn);
        }
      }
    }

    function applyLookupBadge(d) {
      if (!d) return;
      if (d.isLive) {
        chipEl.textContent = 'CANLI';
        chipEl.classList.add('live');
        chipEl.style.display = 'inline-block';
        tipWhat.textContent = 'Canlı yayını VoltGet ile kaydet';
      } else if (d.bestLabel) {
        chipEl.textContent = d.bestLabel;
        chipEl.classList.remove('live');
        chipEl.style.display = 'inline-block';
        const bestSize = formatBytes(d.video?.[0]?.filesize);
        tipWhat.textContent = `Tek tıkla indir: ${d.bestLabel}${bestSize ? ' (' + bestSize + ')' : ''}`;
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
        renderMenuContent();
        return;
      }

      lookupStartedFor = targetUrl;
      currentLookup = { state: 'loading', data: null, at: Date.now() };
      renderMenuContent();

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
          renderMenuContent();
        }
      );
    }

    function closeMenu() {
      isMenuOpen = false;
      menuEl.classList.remove('open');
      moreBtn.setAttribute('aria-expanded', 'false');
    }

    function openMenu() {
      isMenuOpen = true;
      tipEl.classList.remove('on');
      // Viewport'a göre menüyü akıllı hizala (ekran dışına taşmasın)
      const hRect = host.getBoundingClientRect();
      const openLeft = hRect.right < 330;
      const openUp = window.innerHeight - hRect.bottom < 340 && hRect.top > 340;
      menuEl.classList.toggle('align-left', openLeft);
      menuEl.classList.toggle('align-top', openUp);
      menuEl.classList.add('open');
      moreBtn.setAttribute('aria-expanded', 'true');
      if (VIDEO_PORTAL_RE.test(location.hostname)) {
        ensureLookup();
      }
      renderMenuContent();
    }

    function triggerQuickDownload(extraOpts) {
      closeMenu();
      if (isDrmProtected(mediaEl)) {
        flashPillState('warn', 'DRM korumalı');
        return;
      }
      const resolved = resolveCurrentTarget();
      flashPillState('sending', 'Başlatılıyor...');

      const sendQuick = bestStream => {
        const isPortal = VIDEO_PORTAL_RE.test(location.hostname);
        const realUrl =
          extraOpts.overrideUrl ||
          (resolved.isResolved
            ? resolved.url
            : isPortal
              ? location.href
              : bestStream?.url || resolved.url || location.href);

        chrome.runtime.sendMessage(
          {
            type: 'quick_download',
            data: {
              url: realUrl,
              rawUrl: bestStream?.rawUrl || undefined,
              referer: bestStream?.referer || undefined,
              origin: bestStream?.origin || undefined,
              cookie: bestStream?.cookie || undefined,
              userAgent: bestStream?.userAgent || navigator.userAgent,
              pageUrl: location.href,
              title: extraOpts.title || currentLookup?.data?.title || document.title || 'Video',
              ...extraOpts,
            },
          },
          res => {
            if (chrome.runtime.lastError || !res || !res.ok) {
              if (res?.reason === 'unauthorized') flashPillState('warn', 'Eşleştirme gerekli');
              else flashPillState('err', 'VoltGet kapalı');
            } else {
              flashPillState('sent', 'İndirme başladı ✓');
            }
          }
        );
      };

      if (!VIDEO_PORTAL_RE.test(location.hostname) && !extraOpts.overrideUrl) {
        chrome.runtime.sendMessage({ type: 'get_best_stream', pageUrl: location.href }, sendQuick);
      } else {
        sendQuick(null);
      }
    }

    function triggerDialog(extra) {
      closeMenu();
      if (isDrmProtected(mediaEl)) {
        flashPillState('warn', 'DRM korumalı');
        return;
      }
      flashPillState('sending', 'Gönderiliyor...');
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
                cookie: bestStream?.cookie || undefined,
                userAgent: bestStream?.userAgent || navigator.userAgent,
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
                if (res?.reason === 'unauthorized') flashPillState('warn', 'Eşleştirme gerekli');
                else flashPillState('err', 'VoltGet kapalı');
              } else {
                flashPillState('sent', 'Gönderildi ✓');
              }
            }
          );
        }
      );
    }

    // Ana butona 1 tık: ön-analiz hazırsa 1 tıkla indir, değilse dialog aç
    goBtn.addEventListener('click', e => {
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

    moreBtn.addEventListener('click', e => {
      e.stopPropagation();
      if (isMenuOpen) closeMenu();
      else openMenu();
    });

    xBtn.addEventListener('click', e => {
      e.stopPropagation();
      dismissedMedia.add(mediaEl);
      destroy();
      activeVideoOverlays.delete(mediaEl);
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

    resetPosBtn.addEventListener('click', e => {
      e.stopPropagation();
      saveOverlayPrefs({ corner: 'outside-top-right' });
      closeMenu();
    });

    fsBtn.addEventListener('click', e => {
      e.stopPropagation();
      saveOverlayPrefs({ hideInFullscreen: !hideInFullscreen });
      renderMenuContent();
    });

    shadow.querySelector('[data-action="exclude-site"]').addEventListener('click', e => {
      e.stopPropagation();
      const dom = cleanDomain(location.href);
      chrome.runtime.sendMessage({ type: 'toggle_domain_exclude', domain: dom }, () => {
        destroyAllOverlays();
      });
    });

    // Hover ipucu (MDM tarzı)
    goBtn.addEventListener('mouseenter', () => {
      if (isMenuOpen) return;
      clearTimeout(tipTimer);
      tipTimer = setTimeout(() => {
        if (!isMenuOpen) {
          const hRect = host.getBoundingClientRect();
          tipEl.classList.toggle('align-left', hRect.right < 290);
          tipEl.classList.add('on');
        }
      }, 450);
    });
    goBtn.addEventListener('mouseleave', () => {
      clearTimeout(tipTimer);
      tipEl.classList.remove('on');
    });

    // Sürükle & Köşeye / Video Dış Üst-Alt Kenara / Üst Ortaya Yapıştır (MDM GAP = 6px)
    let dragging = false;
    gripEl.addEventListener('pointerdown', e => {
      e.stopPropagation();
      e.preventDefault();
      dragging = true;
      closeMenu();
      tipEl.classList.remove('on');
      pillEl.classList.add('dragging');
      gripEl.setPointerCapture?.(e.pointerId);

      const onMove = ev => {
        if (!dragging) return;
        const vRect = mediaEl.getBoundingClientRect();
        const midX = vRect.left + vRect.width / 2;
        const midY = vRect.top + vRect.height / 2;
        const thirdL = vRect.left + vRect.width * 0.33;
        const thirdR = vRect.left + vRect.width * 0.67;
        const horiz = ev.clientX < midX ? 'left' : 'right';
        let nextCorner;
        if (ev.clientY < vRect.top + 6 && vRect.top > 40) {
          nextCorner = `outside-top-${horiz}`;
        } else if (ev.clientY > vRect.bottom - 6 && window.innerHeight - vRect.bottom > 40) {
          nextCorner = `outside-bottom-${horiz}`;
        } else if (ev.clientY < midY && ev.clientX >= thirdL && ev.clientX <= thirdR) {
          nextCorner = 'top-center';
        } else {
          const vert = ev.clientY < midY ? 'top' : 'bottom';
          nextCorner = `${vert}-${horiz}`;
        }
        if (nextCorner !== preferredCorner) {
          preferredCorner = nextCorner;
          updatePosition();
        }
      };
      const onUp = () => {
        if (!dragging) return;
        dragging = false;
        pillEl.classList.remove('dragging');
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
    const onDocKey = e => {
      if (e.key === 'Escape' && isMenuOpen) {
        e.stopPropagation();
        closeMenu();
      }
    };
    document.addEventListener('click', onDocClick);
    document.addEventListener('keydown', onDocKey);

    let hideTimer = null;
    let isShown = false;

    const playerContainer =
      mediaEl.closest(
        '#movie_player, .html5-video-player, .video-player, .player-container, .player, .jwplayer, .video-js, [data-player]'
      ) || mediaEl.parentElement;

    function hideImmediately() {
      clearTimeout(fadeTimer);
      clearTimeout(hideTimer);
      clearTimeout(tipTimer);
      isShown = false;
      closeMenu();
      tipEl.classList.remove('on');
      pillEl.classList.remove('shown', 'faint');
      host.style.pointerEvents = 'none';
      host.style.display = 'none';
      if (activeVisibleEntry === entryRef) activeVisibleEntry = null;
    }

    function updatePosition() {
      if (!mediaEl.isConnected || dismissedMedia.has(mediaEl)) {
        destroy();
        activeVideoOverlays.delete(mediaEl);
        return;
      }
      if (!isShown && !isMenuOpen && !dragging) {
        host.style.display = 'none';
        host.style.pointerEvents = 'none';
        return;
      }
      if (!isAudioTag && isInMiniplayerOrDecorative(mediaEl)) {
        hideImmediately();
        return;
      }
      const vRect = mediaEl.getBoundingClientRect();
      const visibleW = Math.min(vRect.right, window.innerWidth) - Math.max(vRect.left, 0);
      const visibleH = Math.min(vRect.bottom, window.innerHeight) - Math.max(vRect.top, 0);
      if (
        vRect.width < (isAudioTag ? 120 : 200) ||
        vRect.height < (isAudioTag ? 24 : 120) ||
        visibleW < 100 ||
        visibleH < (isAudioTag ? 20 : 70)
      ) {
        hideImmediately();
        return;
      }
      const fsEl = document.fullscreenElement;
      const inFs = Boolean(fsEl && (fsEl === mediaEl || fsEl.contains(mediaEl)));
      if (inFs && hideInFullscreen) {
        hideImmediately();
        return;
      }
      if (!inFs && !isMediaVisibleOnScreen(mediaEl, playerContainer, host, vRect)) {
        hideImmediately();
        return;
      }

      if (inFs) {
        if (host.parentElement !== fsEl) fsEl.appendChild(host);
      } else {
        if (host.parentElement !== document.body) document.body.appendChild(host);
      }

      host.style.display = 'block';
      host.style.pointerEvents = 'auto';
      host.style.position = 'fixed';
      host.style.right = 'auto';
      host.style.bottom = 'auto';
      pillEl.classList.toggle('compact', vRect.width < 340);
      rootEl.classList.toggle('dark', detectDarkScheme());

      const pillW = pillEl.offsetWidth || (vRect.width < 340 ? 96 : 156);
      const pillH = pillEl.offsetHeight || 32;
      const GAP = 6;
      const MARGIN = 8;

      const clampX = x => Math.max(MARGIN, Math.min(window.innerWidth - pillW - MARGIN, x));
      const clampY = y => Math.max(MARGIN, Math.min(window.innerHeight - pillH - MARGIN, y));

      if (inFs) {
        // Tam ekranda sağ üstteki kapatma/bilgi ikonlarını örtmemek için üst orta veya sol üst kullan
        const fsLeft = preferredCorner.endsWith('left')
          ? 20
          : preferredCorner === 'top-center'
            ? clampX((window.innerWidth - pillW) / 2)
            : clampX(window.innerWidth - pillW - 56);
        const fsTop = preferredCorner.includes('bottom')
          ? Math.max(MARGIN, window.innerHeight - pillH - 72)
          : 14;
        host.style.left = Math.round(fsLeft) + 'px';
        host.style.top = Math.round(fsTop) + 'px';
        return;
      }

      // Video dışında (üst/alt) veya köşe kapatma butonlarından uzak güvenli konum adayları
      const candMap = {
        'outside-top-right': {
          fits: vRect.top >= pillH + GAP + 4,
          left: clampX(vRect.right - pillW),
          top: vRect.top - pillH - GAP,
        },
        'outside-top-left': {
          fits: vRect.top >= pillH + GAP + 4,
          left: clampX(vRect.left),
          top: vRect.top - pillH - GAP,
        },
        'outside-bottom-right': {
          fits: window.innerHeight - vRect.bottom >= pillH + GAP + 4,
          left: clampX(vRect.right - pillW),
          top: vRect.bottom + GAP,
        },
        'outside-bottom-left': {
          fits: window.innerHeight - vRect.bottom >= pillH + GAP + 4,
          left: clampX(vRect.left),
          top: vRect.bottom + GAP,
        },
        'top-center': {
          fits: true,
          left: clampX(vRect.left + (vRect.width - pillW) / 2),
          top: clampY(Math.max(vRect.top, 0) + 8),
        },
        'top-left': {
          fits: true,
          left: clampX(vRect.left + 10),
          top: clampY(Math.max(vRect.top, 0) + 8),
        },
        'top-right': {
          fits: true,
          left: clampX(vRect.right - pillW - 10),
          top: clampY(Math.max(vRect.top, 0) + 8),
        },
        'bottom-left': {
          fits: true,
          left: clampX(vRect.left + 10),
          top: clampY(vRect.bottom - pillH - 48),
        },
        'bottom-right': {
          fits: true,
          left: clampX(vRect.right - pillW - 10),
          top: clampY(vRect.bottom - pillH - 48),
        },
      };

      const order = [
        preferredCorner,
        'outside-top-right',
        'outside-bottom-right',
        'top-center',
        'top-left',
        'top-right',
      ].filter((v, i, arr) => candMap[v] && arr.indexOf(v) === i);

      let chosen = null;
      for (const name of order) {
        const c = candMap[name];
        if (!c.fits) continue;
        // Sürüklenirken kullanıcının elindeki konumu kilitle; normal yerleşimde kapatma (✕) butonlarıyla çakışmayı önle!
        if (!dragging && hasControlUnderRect(c.left, c.top, pillW, pillH, mediaEl, host)) {
          continue;
        }
        chosen = c;
        break;
      }

      if (!chosen) {
        // Tüm köşelerde buton varsa sağ üst köşeden 54px sola kaydırarak kapatma (✕) butonunu serbest bırak
        chosen = {
          left: clampX(vRect.right - pillW - 54),
          top: clampY(Math.max(vRect.top, 0) + 8),
        };
      }

      host.style.left = Math.round(chosen.left) + 'px';
      host.style.top = Math.round(chosen.top) + 'px';
    }

    function showOverlay() {
      if (!overlayEnabled || dismissedMedia.has(mediaEl)) return;
      if (!isAudioTag && isInMiniplayerOrDecorative(mediaEl)) return;
      // Tekil çubuk kuralı: aynı anda 2-3 farklı videoda asla birden fazla VoltGet çubuğu görünmez!
      if (activeVisibleEntry && activeVisibleEntry !== entryRef) {
        activeVisibleEntry.hideImmediately();
      }
      activeVisibleEntry = entryRef;
      isShown = true;
      clearTimeout(fadeTimer);
      clearTimeout(hideTimer);
      updatePosition();
      if (!isShown) return; // updatePosition görünmezlik/örtülme nedeniyle gizlediyse çık
      pillEl.classList.add('shown');
      pillEl.classList.remove('faint');
      syncStreamFromBackground();
      if (!isAudioTag && VIDEO_PORTAL_RE.test(location.hostname)) {
        ensureLookup();
      }
      // MDM-tarzı otomatik solma: hareketsiz kalınca 1.8 sn sonra soluklaşır, 3 sn sonra tamamen gizlenir
      fadeTimer = setTimeout(() => {
        if (isMenuOpen || dragging || host.matches(':hover')) return;
        pillEl.classList.add('faint');
        hideTimer = setTimeout(() => {
          if (!isMenuOpen && !dragging && !host.matches(':hover')) {
            hideImmediately();
          }
        }, 2800);
      }, 1800);
    }

    function scheduleFade() {
      if (isMenuOpen || dragging) return;
      clearTimeout(fadeTimer);
      clearTimeout(hideTimer);
      fadeTimer = setTimeout(() => {
        if (isMenuOpen || dragging || host.matches(':hover')) return;
        pillEl.classList.add('faint');
        hideTimer = setTimeout(() => {
          if (!isMenuOpen && !dragging && !host.matches(':hover')) {
            hideImmediately();
          }
        }, 700);
      }, 450);
    }

    mediaEl.addEventListener('mouseenter', showOverlay);
    mediaEl.addEventListener('mousemove', showOverlay);
    mediaEl.addEventListener('mouseleave', scheduleFade);
    mediaEl.addEventListener('play', showOverlay);

    if (playerContainer && playerContainer !== mediaEl) {
      playerContainer.addEventListener('mouseenter', showOverlay);
      playerContainer.addEventListener('mousemove', showOverlay);
      playerContainer.addEventListener('mouseleave', scheduleFade);
    }

    host.addEventListener('mouseenter', () => {
      clearTimeout(fadeTimer);
      clearTimeout(hideTimer);
      pillEl.classList.add('shown');
      pillEl.classList.remove('faint');
    });
    host.addEventListener('mouseleave', scheduleFade);

    function destroy() {
      clearTimeout(fadeTimer);
      clearTimeout(hideTimer);
      clearTimeout(tipTimer);
      clearTimeout(stateResetTimer);
      if (activeVisibleEntry === entryRef) activeVisibleEntry = null;
      document.removeEventListener('click', onDocClick);
      document.removeEventListener('keydown', onDocKey);
      mediaEl.removeEventListener('encrypted', onEncrypted);
      mediaEl.removeEventListener('mouseenter', showOverlay);
      mediaEl.removeEventListener('mousemove', showOverlay);
      mediaEl.removeEventListener('mouseleave', scheduleFade);
      mediaEl.removeEventListener('play', showOverlay);
      if (playerContainer && playerContainer !== mediaEl) {
        playerContainer.removeEventListener('mouseenter', showOverlay);
        playerContainer.removeEventListener('mousemove', showOverlay);
        playerContainer.removeEventListener('mouseleave', scheduleFade);
      }
      host.remove();
    }

    const entryRef = { host, updatePosition, hideImmediately, destroy };
    document.body.appendChild(host);
    activeVideoOverlays.set(mediaEl, entryRef);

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
  // capture: true ile iç kaydırılabilir (overflow: auto) akış/modal konteynerlerinde de 0px kayma!
  window.addEventListener('scroll', updateAllPositions, { passive: true, capture: true });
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
    if (activeVisibleEntry) activeVisibleEntry.hideImmediately();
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
    window.removeEventListener('scroll', updateAllPositions, true);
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
