import { isHlsUrl, isVideoPlatformUrl } from './url-resolver.js';

export interface YtDlpArgsInput {
  finalUrl: string;
  pageUrl?: string;
  referer?: string;
  origin?: string;
  userAgent?: string;
  cookie?: string;
  speedLimitKB: number;
  isYouTube: boolean;
  username?: string;
  password?: string;
  cookiesFromBrowser?: string;
  fragments?: number;
  clipStart?: string;
  clipEnd?: string;
  subtitleLang?: string;
  embedSubtitles?: boolean;
  subtitleOnly?: boolean;
  embedThumbnail?: boolean;
  customUserAgent?: string;
  customHeaders?: Record<string, string>;
  proxyUrl?: string;
  impersonate?: boolean;
  noCookies?: boolean;
}

const DEFAULT_BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

export function extractHdFilmEmbedId(
  finalUrl: string,
  pageUrl?: string
): { embedId: string; isHdFilm: boolean } {
  const isHdFilm =
    finalUrl.includes('cdnimages') ||
    finalUrl.includes('playmix') ||
    finalUrl.includes('hdfilmcehennemi') ||
    (!!pageUrl && pageUrl.includes('hdfilmcehennemi'));
  let embedId = '';
  if (isHdFilm) {
    try {
      const m = finalUrl.match(/-([A-Za-z0-9]{8,12})\.mp4/);
      if (m) embedId = m[1];
    } catch {
      // Ignore match errors
    }
  }
  return { embedId, isHdFilm };
}

export function buildYtDlpArgs(input: YtDlpArgsInput): {
  args: string[];
  isHls: boolean;
  embedId: string;
} {
  const {
    finalUrl,
    pageUrl,
    referer,
    origin,
    userAgent,
    cookie,
    speedLimitKB,
    isYouTube,
    username,
    password,
    cookiesFromBrowser,
    fragments,
    clipStart,
    clipEnd,
    subtitleLang,
    embedSubtitles,
    subtitleOnly,
    embedThumbnail,
    customUserAgent,
    customHeaders,
    proxyUrl,
    impersonate,
    noCookies,
  } = input;
  const isHls = isHlsUrl(finalUrl);
  const isVideoPlatform = isVideoPlatformUrl(finalUrl, pageUrl);
  const { embedId, isHdFilm } = extractHdFilmEmbedId(finalUrl, pageUrl);
  const fragCount = Math.min(32, Math.max(1, fragments ?? 16));
  const args: string[] = [
    '--js-runtimes',
    'node',
    '--remote-components',
    'ejs:github',
    '--no-warnings',
    '--concurrent-fragments',
    String(fragCount),
  ];
  if (speedLimitKB > 0) args.push('--limit-rate', `${speedLimitKB}K`);
  if (username) args.push('--username', username);
  if (password) args.push('--password', password);
  if (noCookies) {
    args.push('--no-cookies-from-browser');
  } else if (cookiesFromBrowser && cookiesFromBrowser !== 'none') {
    args.push('--cookies-from-browser', cookiesFromBrowser);
  }
  if (impersonate) {
    args.push('--impersonate', 'chrome', '--extractor-args', 'generic:impersonate');
  }
  if (proxyUrl && proxyUrl.trim()) {
    args.push('--proxy', proxyUrl.trim());
  }

  // Zaman aralığı / kesit indirme (örn. *00:30-02:15 veya *01:00-inf)
  const cleanStart = (clipStart || '').trim();
  const cleanEnd = (clipEnd || '').trim();
  if (cleanStart || cleanEnd) {
    const startVal = cleanStart || '0:00';
    const endVal = cleanEnd || 'inf';
    args.push('--download-sections', `*${startVal}-${endVal}`, '--force-keyframes-at-cuts');
  }

  // Altyazı indirme / gömme / sadece altyazı
  if (subtitleLang && subtitleLang.trim() && subtitleLang !== 'none') {
    args.push(
      '--write-subs',
      '--write-auto-subs',
      '--sub-langs',
      subtitleLang.trim(),
      '--sub-format',
      'srt/vtt/best'
    );
    if (subtitleOnly) {
      args.push('--skip-download');
    } else if (embedSubtitles) {
      args.push('--embed-subs');
    }
  } else if (subtitleOnly) {
    args.push(
      '--write-subs',
      '--write-auto-subs',
      '--sub-format',
      'srt/vtt/best',
      '--skip-download'
    );
  }

  // Kapak resmi (thumbnail) gömme
  if (embedThumbnail && !subtitleOnly) {
    args.push('--embed-thumbnail', '--convert-thumbnails', 'jpg');
  }

  const effectiveReferer = referer?.trim() || '';
  const effectiveOrigin =
    origin?.trim() ||
    (() => {
      try {
        return effectiveReferer ? new URL(effectiveReferer).origin : '';
      } catch {
        return '';
      }
    })();

  if (isHls) {
    args.push(
      '--extractor-args',
      'generic:variant_query',
      '--extractor-args',
      'generic:fragment_query',
      '--hls-use-mpegts'
    );
    if (effectiveReferer) {
      args.push('--add-header', `Referer:${effectiveReferer}`);
      if (effectiveOrigin) args.push('--add-header', `Origin:${effectiveOrigin}`);
    } else if (isHdFilm && embedId) {
      let hdOrigin = 'https://hdfilmcehennemi.mobi';
      try {
        if (pageUrl && pageUrl.includes('hdfilmcehennemi')) {
          hdOrigin = new URL(pageUrl).origin;
        }
      } catch {}
      args.push('--add-header', `Referer:${hdOrigin}/video/embed/${embedId}/`);
      args.push('--add-header', `Origin:${hdOrigin}`);
    } else if (finalUrl.includes('molystream')) {
      args.push('--add-header', 'Referer:https://dbx.molystream.org/');
      args.push('--add-header', 'Origin:https://dbx.molystream.org');
    } else if (pageUrl && !isVideoPlatform) {
      try {
        args.push('--add-header', `Referer:${pageUrl}`);
        args.push('--add-header', `Origin:${new URL(pageUrl).origin}`);
      } catch {
        // Ignore URL parsing errors
      }
    }
    args.push('--downloader', 'm3u8:native', '-N', '8');
  } else if (effectiveReferer && !isVideoPlatform) {
    args.push('--add-header', `Referer:${effectiveReferer}`);
    if (effectiveOrigin) args.push('--add-header', `Origin:${effectiveOrigin}`);
  } else if (pageUrl && !isVideoPlatform) {
    try {
      args.push('--add-header', `Referer:${pageUrl}`);
      args.push('--add-header', `Origin:${new URL(pageUrl).origin}`);
    } catch {
      // Ignore URL parsing errors
    }
  }

  if (customUserAgent && customUserAgent.trim()) {
    args.push('--add-header', `User-Agent:${customUserAgent.trim()}`);
  } else if (!isYouTube && !impersonate) {
    args.push('--add-header', `User-Agent:${userAgent?.trim() || DEFAULT_BROWSER_UA}`);
  }
  if (!isYouTube && !noCookies && cookie) {
    args.push('--add-header', `Cookie:${cookie}`);
  }
  if (customHeaders) {
    for (const [k, v] of Object.entries(customHeaders)) {
      args.push('--add-header', `${k}:${v}`);
    }
  }
  return { args, isHls, embedId };
}

export function buildFfmpegFallbackArgs(
  finalUrl: string,
  opts: {
    pageUrl?: string;
    referer?: string;
    origin?: string;
    userAgent?: string;
    cookie?: string;
    embedId?: string;
  },
  tempOut: string
): string[] {
  let headers = `User-Agent: ${opts.userAgent?.trim() || DEFAULT_BROWSER_UA}\r\n`;
  if (opts.referer) {
    headers += `Referer: ${opts.referer}\r\n`;
    try {
      headers += `Origin: ${opts.origin || new URL(opts.referer).origin}\r\n`;
    } catch {}
  } else if (opts.embedId) {
    let hdOrigin = 'https://hdfilmcehennemi.mobi';
    try {
      if (opts.pageUrl && opts.pageUrl.includes('hdfilmcehennemi')) {
        hdOrigin = new URL(opts.pageUrl).origin;
      }
    } catch {}
    headers += `Referer: ${hdOrigin}/video/embed/${opts.embedId}/\r\nOrigin: ${hdOrigin}\r\n`;
  } else if (opts.pageUrl) {
    try {
      headers += `Referer: ${opts.pageUrl}\r\nOrigin: ${new URL(opts.pageUrl).origin}\r\n`;
    } catch {}
  }
  if (opts.cookie) headers += `Cookie: ${opts.cookie}\r\n`;
  return [
    '-headers',
    headers,
    '-allowed_segment_extensions',
    'ALL',
    '-allowed_extensions',
    'ALL',
    '-http_persistent',
    '0',
    '-reconnect',
    '1',
    '-reconnect_at_eof',
    '1',
    '-reconnect_streamed',
    '1',
    '-reconnect_delay_max',
    '5',
    '-i',
    finalUrl,
    '-c',
    'copy',
    '-bsf:a',
    'aac_adtstoasc',
    tempOut,
  ];
}
