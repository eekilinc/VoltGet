import { describe, expect, it } from 'vitest';
import { extractGalleryFromHtml } from './gallery.js';

describe('gallery extractor', () => {
  it('extracts full-resolution gallery links and highest-res srcset images while filtering icons', () => {
    const html = `
      <html><head><title>Photo Album</title></head><body>
        <img src="/assets/favicon-32.png" />
        <a href="/full/photo1.jpg"><img srcset="/thumb/photo1-400.jpg 400w, /full/photo1-2000.jpg 2000w" /></a>
        <img data-original="https://cdn.gallery.test/pic2.webp" />
        <video src="/clips/clip1.mp4"></video>
      </body></html>
    `;
    const res = extractGalleryFromHtml(html, 'https://gallery.test/album/1');
    expect(res.title).toBe('Photo Album');
    const urls = res.items.map(i => i.url);
    expect(urls).toContain('https://gallery.test/full/photo1.jpg');
    expect(urls).toContain('https://gallery.test/full/photo1-2000.jpg');
    expect(urls).toContain('https://cdn.gallery.test/pic2.webp');
    expect(urls).toContain('https://gallery.test/clips/clip1.mp4');
    expect(urls.some(u => u.includes('favicon'))).toBe(false);
  });
});
