import { describe, expect, it, vi } from 'vitest';
import { parseInfo } from '../analyze.js';
import { buildCompactLookupResponse, createVideoLookupService } from './videoLookup.js';

describe('videoLookup', () => {
  it('deduplicates heights, extracts subtitles & audio languages, and builds bestLabel', () => {
    const info = parseInfo({
      title: 'Test Video',
      thumbnail: 'https://img.example.com/1.jpg',
      duration: 185,
      uploader: 'Channel',
      extractor: 'youtube',
      is_live: false,
      formats: [
        {
          format_id: '137',
          ext: 'mp4',
          height: 1080,
          fps: 30,
          vcodec: 'avc1',
          acodec: 'none',
          filesize: 50_000_000,
          tbr: 2500,
        },
        {
          format_id: '248',
          ext: 'webm',
          height: 1080,
          fps: 30,
          vcodec: 'vp9',
          acodec: 'none',
          filesize: 40_000_000,
          tbr: 2200,
        },
        {
          format_id: '22',
          ext: 'mp4',
          height: 720,
          fps: 30,
          vcodec: 'avc1',
          acodec: 'mp4a',
          filesize: 20_000_000,
          tbr: 1200,
        },
        {
          format_id: '140-tr',
          ext: 'm4a',
          vcodec: 'none',
          acodec: 'mp4a',
          language: 'tr',
          tbr: 128,
          format_note: 'Turkish',
        },
        {
          format_id: '140-en',
          ext: 'm4a',
          vcodec: 'none',
          acodec: 'mp4a',
          language: 'en',
          tbr: 128,
          format_note: 'English',
        },
      ],
      subtitles: {
        tr: [{ ext: 'vtt', name: 'Türkçe' }],
      },
      automatic_captions: {
        en: [{ ext: 'vtt', name: 'English' }],
      },
    });

    const compact = buildCompactLookupResponse('https://www.youtube.com/watch?v=abc', info);
    expect(compact.bestLabel).toBe('1080p');
    expect(compact.video).toHaveLength(2);
    expect(compact.video[0].id).toBe('137'); // MP4 preferred over WebM for same 1080p bucket
    expect(compact.subtitles.map(s => s.lang)).toEqual(['tr', 'en']);
    expect(compact.subtitles[0].auto).toBe(false);
    expect(compact.subtitles[1].auto).toBe(true);
    expect(compact.audioLanguages.map(a => a.lang)).toEqual(['tr', 'en']);
  });

  it('caches lookup responses and deduplicates concurrent in-flight requests', async () => {
    const analyzeUrl = vi.fn(async () =>
      parseInfo({
        title: 'Cached Clip',
        formats: [{ format_id: '22', ext: 'mp4', height: 720, vcodec: 'avc1', acodec: 'mp4a' }],
      })
    );
    const svc = createVideoLookupService({ analyzeUrl, ttlMs: 60_000 });
    const [a, b] = await Promise.all([
      svc.lookup('https://youtu.be/xyz12345678'),
      svc.lookup('https://youtu.be/xyz12345678'),
    ]);
    expect(analyzeUrl).toHaveBeenCalledTimes(1);
    expect(a.bestLabel).toBe('720p');
    expect(b.bestLabel).toBe('720p');

    const c = await svc.lookup('https://youtu.be/xyz12345678');
    expect(c.cached).toBe(true);
    expect(analyzeUrl).toHaveBeenCalledTimes(1);
  });
});
