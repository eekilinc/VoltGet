import { describe, expect, it } from 'vitest';
import { classifyExtension, parseLinksFromHtml } from './linkGrabber.js';

describe('linkGrabber', () => {
  it('classifies common file extensions into categories', () => {
    expect(classifyExtension('mp4')).toBe('video');
    expect(classifyExtension('flac')).toBe('audio');
    expect(classifyExtension('zip')).toBe('archive');
    expect(classifyExtension('exe')).toBe('installer');
    expect(classifyExtension('pdf')).toBe('document');
    expect(classifyExtension('webp')).toBe('image');
    expect(classifyExtension('bin')).toBe('other');
  });

  it('parses Index of directory listings and ignores scripts/pages', () => {
    const html = `
      <html>
        <head><title>Index of /releases/</title></head>
        <body>
          <h1>Index of /releases/</h1>
          <a href="../">Parent Directory</a>
          <a href="app-1.0.exe">app-1.0.exe</a>
          <a href="archive.zip">archive.zip</a>
          <a href="demo.mp4">demo.mp4</a>
          <a href="page.html">page.html</a>
          <a href="script.js">script.js</a>
          <img src="/assets/banner.png" />
        </body>
      </html>
    `;
    const parsed = parseLinksFromHtml(html, 'https://files.example.com/releases/');
    expect(parsed.isDirectory).toBe(true);
    expect(parsed.items.map(i => i.name)).toEqual([
      'app-1.0.exe',
      'archive.zip',
      'demo.mp4',
      'banner.png',
    ]);
    expect(parsed.items[0].url).toBe('https://files.example.com/releases/app-1.0.exe');
    expect(parsed.items[0].category).toBe('installer');
  });
});
