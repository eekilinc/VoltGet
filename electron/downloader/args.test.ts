import { describe, it, expect } from 'vitest';
import { buildYtDlpArgs, extractHdFilmEmbedId, buildFfmpegFallbackArgs } from './args.ts';
import {
  decodeFfmpegErrorCode,
  isFfmpegHttpNotFound,
  shouldDropCookiesRetry,
  shouldImpersonateRetry,
} from './completion.ts';
import { isPlayerOrEmbedUrl, normalizeToMasterPlaylist } from '../utils/playlist.ts';
import { isHlsUrl } from './url-resolver.ts';

describe('args.ts', () => {
  describe('extractHdFilmEmbedId', () => {
    it('extracts embedId matching pattern from finalUrl', () => {
      const url = 'https://cdnimages.example.com/video-ABC12345.mp4';
      const result = extractHdFilmEmbedId(url);
      expect(result.isHdFilm).toBe(true);
      expect(result.embedId).toBe('ABC12345');
    });

    it('identifies hdfilmcehennemi from pageUrl', () => {
      const result = extractHdFilmEmbedId(
        'https://example.com/stream.m3u8',
        'https://hdfilmcehennemi.mobi/film-izle'
      );
      expect(result.isHdFilm).toBe(true);
    });

    it('returns false for unrelated URLs', () => {
      const result = extractHdFilmEmbedId(
        'https://example.com/video.mp4',
        'https://example.com/watch'
      );
      expect(result.isHdFilm).toBe(false);
      expect(result.embedId).toBe('');
    });
  });

  describe('buildYtDlpArgs', () => {
    it('builds standard args with concurrency and runtime', () => {
      const result = buildYtDlpArgs({
        finalUrl: 'https://youtube.com/watch?v=123',
        speedLimitKB: 0,
        isYouTube: true,
      });
      expect(result.args).toContain('--js-runtimes');
      expect(result.args).toContain('--concurrent-fragments');
      expect(result.args).toContain('16');
      expect(result.isHls).toBe(false);
    });

    it('includes rate limit and custom fragments', () => {
      const result = buildYtDlpArgs({
        finalUrl: 'https://youtube.com/watch?v=123',
        speedLimitKB: 2048,
        isYouTube: true,
        fragments: 8,
      });
      expect(result.args).toContain('--limit-rate');
      expect(result.args).toContain('2048K');
      expect(result.args).toContain('8');
    });

    it('applies HLS specific arguments and native downloader for m3u8', () => {
      const result = buildYtDlpArgs({
        finalUrl: 'https://example.com/stream.m3u8',
        speedLimitKB: 0,
        isYouTube: false,
      });
      expect(result.isHls).toBe(true);
      expect(result.args).toContain('--hls-use-mpegts');
      expect(result.args).toContain('m3u8:native');
    });

    it('adds authentication credentials when provided', () => {
      const result = buildYtDlpArgs({
        finalUrl: 'https://example.com/protected/video.mp4',
        speedLimitKB: 0,
        isYouTube: false,
        username: 'user1',
        password: 'secretpassword',
      });
      expect(result.args).toContain('--username');
      expect(result.args).toContain('user1');
      expect(result.args).toContain('--password');
      expect(result.args).toContain('secretpassword');
    });

    it('adds cookies from browser flag when specified', () => {
      const result = buildYtDlpArgs({
        finalUrl: 'https://example.com/video.mp4',
        speedLimitKB: 0,
        isYouTube: false,
        cookiesFromBrowser: 'chrome',
      });
      expect(result.args).toContain('--cookies-from-browser');
      expect(result.args).toContain('chrome');
    });

    it('supports Paket 2 clip sections, subtitles, embed thumbnail, and Site Rules overrides', () => {
      const result = buildYtDlpArgs({
        finalUrl: 'https://www.youtube.com/watch?v=abc',
        speedLimitKB: 0,
        isYouTube: true,
        clipStart: '00:30',
        clipEnd: '02:15',
        subtitleLang: 'tr,en',
        embedSubtitles: true,
        embedThumbnail: true,
        customUserAgent: 'CustomAgent/1.0',
        customHeaders: { 'X-Test': '1' },
        proxyUrl: 'http://127.0.0.1:8888',
      });
      expect(result.args).toContain('--download-sections');
      expect(result.args).toContain('*00:30-02:15');
      expect(result.args).toContain('--force-keyframes-at-cuts');
      expect(result.args).toContain('--write-subs');
      expect(result.args).toContain('--embed-subs');
      expect(result.args).toContain('--embed-thumbnail');
      expect(result.args).toContain('--proxy');
      expect(result.args).toContain('http://127.0.0.1:8888');
      expect(result.args).toContain('User-Agent:CustomAgent/1.0');
      expect(result.args).toContain('X-Test:1');
    });
  });

  describe('buildFfmpegFallbackArgs', () => {
    it('constructs ffmpeg args with copy codec and input URL', () => {
      const args = buildFfmpegFallbackArgs(
        'https://example.com/hls/playlist.m3u8',
        { pageUrl: 'https://example.com/movie' },
        '/path/to/output.mp4'
      );
      expect(args).toContain('-i');
      expect(args).toContain('https://example.com/hls/playlist.m3u8');
      expect(args).toContain('-c');
      expect(args).toContain('copy');
      expect(args).toContain('/path/to/output.mp4');
    });

    it('includes custom cookie and embed headers when provided', () => {
      const args = buildFfmpegFallbackArgs(
        'https://example.com/stream.m3u8',
        { embedId: 'XYZ987', cookie: 'session=123' },
        '/path/to/output.mp4'
      );
      const headersIndex = args.indexOf('-headers');
      expect(headersIndex).toBeGreaterThanOrEqual(0);
      const headersString = args[headersIndex + 1];
      expect(headersString).toContain('https://hdfilmcehennemi.mobi/video/embed/XYZ987/');
      expect(headersString).toContain('Cookie: session=123');
    });
  });

  describe('FFmpeg AVERROR decoding & embed/referer handling', () => {
    it('decodes Windows unsigned 32-bit FFmpeg HTTP 404 exit code 3419392776', () => {
      expect(isFfmpegHttpNotFound(3419392776)).toBe(true);
      expect(decodeFfmpegErrorCode(3419392776)).toContain('HTTP 404');
      expect(decodeFfmpegErrorCode(3436169992)).toContain('HTTP 403');
    });

    it('recognizes /video/<id> and /rplayer/ as player/embed URLs and preserves captured Referer/Origin', () => {
      expect(isPlayerOrEmbedUrl('https://www.hdfilmcehennemi.is/video/329')).toBe(true);
      expect(isPlayerOrEmbedUrl('https://www.hdfilmcehennemi.is/rplayer/abc')).toBe(true);

      const res = buildYtDlpArgs({
        finalUrl: 'https://cdn.example.com/hls/master.m3u8',
        pageUrl: 'https://www.hdfilmcehennemi.is/evil-dead-burn-13/',
        referer: 'https://www.hdfilmcehennemi.is/rplayer/xyz',
        origin: 'https://www.hdfilmcehennemi.is',
        speedLimitKB: 0,
        isYouTube: false,
      });
      expect(res.args).toContain('Referer:https://www.hdfilmcehennemi.is/rplayer/xyz');
      expect(res.args).toContain('Origin:https://www.hdfilmcehennemi.is');
    });

    it('preserves signed verify= manifest URLs (fastplay.mom) and applies MDM impersonate/noCookies/browser UA', () => {
      const signed =
        'https://fastplay.mom/manifests/Mu4wCENMkFG3/master.txt?verify=1797876000-abc%3D';
      expect(normalizeToMasterPlaylist(signed)).toBe(signed);
      expect(isHlsUrl(signed)).toBe(true);

      const res = buildYtDlpArgs({
        finalUrl: signed,
        userAgent: 'Mozilla/5.0 CustomBrowser/135.0',
        referer: 'https://fastplay.mom/embed/Mu4wCENMkFG3',
        impersonate: true,
        noCookies: true,
        speedLimitKB: 0,
        isYouTube: false,
      });
      expect(res.args).toContain('--impersonate');
      expect(res.args).toContain('chrome');
      expect(res.args).toContain('generic:impersonate');
      expect(res.args).toContain('--no-cookies-from-browser');

      const ffArgs = buildFfmpegFallbackArgs(
        signed,
        {
          userAgent: 'Mozilla/5.0 CustomBrowser/135.0',
          referer: 'https://fastplay.mom/embed/Mu4wCENMkFG3',
        },
        '/tmp/out.mp4'
      );
      expect(ffArgs).not.toContain('-extension_picky');
      expect(ffArgs[ffArgs.indexOf('-headers') + 1]).toContain('CustomBrowser/135.0');
      expect(shouldImpersonateRetry('ERROR: HTTP Error 403: Forbidden (Cloudflare)')).toBe(true);
      expect(shouldDropCookiesRetry(true, 'ERROR: Requested format is not available')).toBe(true);
    });
  });
});
