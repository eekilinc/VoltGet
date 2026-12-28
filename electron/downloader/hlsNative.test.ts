import { afterEach, describe, expect, it } from 'vitest';
import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { once } from 'events';
import {
  downloadHlsNative,
  isImageOnlyOrEmptySegment,
  parseHlsMaster,
  parseHlsMediaPlaylist,
  stripFakeSegmentHeader,
} from './hlsNative.js';
import { detectBrowserProfile } from './browserFetch.js';

function makeValidTsPacket(count: number, fillByte: number): Buffer {
  const buf = Buffer.alloc(count * 188, fillByte);
  for (let i = 0; i < count; i++) {
    buf[i * 188] = 0x47;
  }
  return buf;
}

const cleanups: Array<() => void> = [];
afterEach(() => {
  cleanups
    .splice(0)
    .reverse()
    .forEach(fn => fn());
});

describe('hlsNative (Chromium-TLS Native HLS Downloader)', () => {
  it('parses master.txt variants and inherits signed ?verify= query params', () => {
    const master = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=1280x720
720.txt
#EXT-X-STREAM-INF:BANDWIDTH=3500000,RESOLUTION=1920x1080
1080.txt
`;
    const variants = parseHlsMaster(
      master,
      'https://fastplay.mom/manifests/abc/master.txt?verify=999-sig%3D'
    );
    expect(variants).toHaveLength(2);
    expect(variants[0].height).toBe(1080);
    expect(variants[0].url).toBe('https://fastplay.mom/manifests/abc/1080.txt?verify=999-sig%3D');
  });

  it('strips fake PNG/image prefix bytes prepended before MPEG-TS 0x47 sync cadence', () => {
    const fakePng = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02, 0x03,
    ]);
    const validTs = makeValidTsPacket(4, 0x22);
    const disguised = Buffer.concat([fakePng, validTs]);
    const stripped = stripFakeSegmentHeader(disguised);
    expect(stripped.equals(validTs)).toBe(true);
  });

  it('downloads obfuscated master.txt?verify= with disguised .jpg segments, AES-128 decryption, and strict Referer/UA check', async () => {
    const aesKey = crypto.randomBytes(16);
    const iv = Buffer.alloc(16, 0);
    iv.writeUInt32BE(0, 12);

    const seg0Ts = makeValidTsPacket(3, 0x11);
    const fakePngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const seg0Raw = Buffer.concat([fakePngHeader, seg0Ts]);

    const seg1Ts = makeValidTsPacket(3, 0x33);
    const cipher = crypto.createCipheriv('aes-128-cbc', aesKey, iv);
    const seg1Enc = Buffer.concat([cipher.update(seg1Ts), cipher.final()]);

    const server = http.createServer((req, res) => {
      // Strict Referer & User-Agent enforcement like fastplay.mom
      if (
        req.headers.referer !== 'https://player.example.test/embed/123' ||
        req.headers['user-agent'] !== 'VoltGet-ChromeTest/135'
      ) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      if (req.url === '/manifests/vid/master.txt?verify=ok123') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x1080\n1080.txt\n');
        return;
      }
      if (req.url === '/manifests/vid/1080.txt?verify=ok123') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end(
          [
            '#EXTM3U',
            '#EXT-X-VERSION:3',
            '#EXT-X-MEDIA-SEQUENCE:0',
            '#EXTINF:4.0,',
            'chunk0.jpg',
            '#EXT-X-KEY:METHOD=AES-128,URI="key.bin",IV=0x00000000000000000000000000000000',
            '#EXTINF:4.0,',
            'chunk1.png',
            '#EXT-X-ENDLIST',
          ].join('\n')
        );
        return;
      }
      if (req.url === '/manifests/vid/chunk0.jpg?verify=ok123') {
        res.writeHead(200, { 'Content-Type': 'image/jpeg' });
        res.end(seg0Raw);
        return;
      }
      if (req.url === '/manifests/vid/key.bin?verify=ok123') {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.end(aesKey);
        return;
      }
      if (req.url === '/manifests/vid/chunk1.png?verify=ok123') {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(seg1Enc);
        return;
      }
      res.writeHead(404);
      res.end('Not found');
    });

    server.listen(0, '127.0.0.1');
    cleanups.push(() => {
      server.closeAllConnections();
      server.close();
    });
    await once(server, 'listening');
    const port = (server.address() as import('net').AddressInfo).port;

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vg-hls-'));
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
    const outPath = path.join(tmpDir, 'movie.mp4');

    const parsedMedia = parseHlsMediaPlaylist(
      '#EXTM3U\n#EXTINF:2,\nseg.ts\n',
      'https://x.test/a/b.m3u8'
    );
    expect(parsedMedia.segments).toHaveLength(1);

    const result = await downloadHlsNative({
      url: `http://127.0.0.1:${port}/manifests/vid/master.txt?verify=ok123`,
      outPath,
      tempDir: path.join(tmpDir, 'tmp'),
      headers: {
        Referer: 'https://player.example.test/embed/123',
        'User-Agent': 'VoltGet-ChromeTest/135',
      },
      concurrency: 2,
      isFfmpegOk: false,
    });

    expect(result.segmentsCount).toBe(2);
    const assembled = fs.readFileSync(result.filePath);
    expect(assembled.equals(Buffer.concat([seg0Ts, seg1Ts]))).toBe(true);
  });

  it('recovers automatically with same-origin Referer when CDN rejects cross-origin Referer with 404', async () => {
    const segTs = makeValidTsPacket(3, 0x55);
    const server = http.createServer((req, res) => {
      const expectedRef = `http://127.0.0.1:${(server.address() as import('net').AddressInfo).port}/`;
      if (req.headers.referer !== expectedRef) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      if (req.url === '/manifests/vid/master.txt?verify=fresh1') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('#EXTM3U\n#EXTINF:4,\nseg0.ts\n#EXT-X-ENDLIST\n');
        return;
      }
      if (req.url === '/manifests/vid/seg0.ts?verify=fresh1') {
        res.writeHead(200, { 'Content-Type': 'video/mp2t' });
        res.end(segTs);
        return;
      }
      res.writeHead(404);
      res.end('Not found');
    });
    server.listen(0, '127.0.0.1');
    cleanups.push(() => {
      server.closeAllConnections();
      server.close();
    });
    await once(server, 'listening');
    const port = (server.address() as import('net').AddressInfo).port;

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vg-hls-rec-'));
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
    const outPath = path.join(tmpDir, 'recovered.mp4');

    const result = await downloadHlsNative({
      url: `http://127.0.0.1:${port}/manifests/vid/master.txt?verify=fresh1`,
      outPath,
      tempDir: path.join(tmpDir, 'tmp'),
      headers: {
        Referer: 'https://wrong-parent-site.example/',
        Origin: 'https://wrong-parent-site.example',
      },
      isFfmpegOk: false,
    });
    expect(result.segmentsCount).toBe(1);
    expect(fs.readFileSync(result.filePath).equals(segTs)).toBe(true);
  });

  it('parses #EXT-X-BYTERANGE, skips a picture-only or 404 non-first segment (MDM #3146), and detects browser profile', async () => {
    expect(detectBrowserProfile('Mozilla/5.0 ... Firefox/134.0')).toBe('firefox');
    expect(detectBrowserProfile('Mozilla/5.0 ... Chrome/134.0.0.0')).toBe('chrome');

    const purePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
    expect(isImageOnlyOrEmptySegment(purePng)).toBe(true);
    expect(isImageOnlyOrEmptySegment(makeValidTsPacket(2, 0x44))).toBe(false);

    const parsed = parseHlsMediaPlaylist(
      '#EXTM3U\n#EXTINF:4,\n#EXT-X-BYTERANGE:100@0\ndata.ts\n#EXTINF:4,\n#EXT-X-BYTERANGE:150\ndata.ts\n',
      'https://cdn.test/hls/idx.m3u8'
    );
    expect(parsed.segments[0].byteRange).toEqual({ start: 0, end: 99 });
    expect(parsed.segments[1].byteRange).toEqual({ start: 100, end: 249 });

    const seg0 = makeValidTsPacket(3, 0xaa);
    const seg2 = makeValidTsPacket(3, 0xbb);
    const server = http.createServer((req, res) => {
      if (req.url === '/m.m3u8') {
        res.writeHead(200);
        res.end(
          '#EXTM3U\n#EXTINF:4,\ns0.ts\n#EXTINF:4,\ns1.jpg\n#EXTINF:4,\ns2.ts\n#EXT-X-ENDLIST'
        );
        return;
      }
      if (req.url === '/s0.ts') {
        res.writeHead(200);
        res.end(seg0);
        return;
      }
      if (req.url === '/s1.jpg') {
        // Picture-only broken segment — should be skipped without failing movie
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(purePng);
        return;
      }
      if (req.url === '/s2.ts') {
        res.writeHead(200);
        res.end(seg2);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    server.listen(0, '127.0.0.1');
    cleanups.push(() => {
      server.closeAllConnections();
      server.close();
    });
    await once(server, 'listening');
    const port = (server.address() as import('net').AddressInfo).port;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vg-hls-skip-'));
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
    const outPath = path.join(tmpDir, 'out.mp4');
    const res = await downloadHlsNative({
      url: `http://127.0.0.1:${port}/m.m3u8`,
      outPath,
      tempDir: path.join(tmpDir, 'tmp'),
      headers: {},
      concurrency: 1,
      isFfmpegOk: false,
    });
    expect(fs.readFileSync(res.filePath).equals(Buffer.concat([seg0, seg2]))).toBe(true);
  });

  it('backs off and recovers cleanly when HLS server returns HTTP 429 with Retry-After', async () => {
    const seg0 = makeValidTsPacket(3, 0x77);
    const seg1 = makeValidTsPacket(3, 0x88);
    let seg0Hits = 0;
    let seg1Hits = 0;
    const logs: string[] = [];

    const server = http.createServer((req, res) => {
      if (req.url === '/rate.m3u8') {
        res.writeHead(200);
        res.end('#EXTM3U\n#EXTINF:4,\ns0.ts\n#EXTINF:4,\ns1.ts\n#EXT-X-ENDLIST');
        return;
      }
      if (req.url === '/s0.ts') {
        seg0Hits++;
        if (seg0Hits <= 2) {
          res.writeHead(429, { 'Retry-After': '0' });
          res.end('Too Many Requests');
          return;
        }
        res.writeHead(200);
        res.end(seg0);
        return;
      }
      if (req.url === '/s1.ts') {
        seg1Hits++;
        if (seg1Hits === 1) {
          res.writeHead(503, { 'Retry-After': '0' });
          res.end('Service Unavailable');
          return;
        }
        res.writeHead(200);
        res.end(seg1);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    server.listen(0, '127.0.0.1');
    cleanups.push(() => {
      server.closeAllConnections();
      server.close();
    });
    await once(server, 'listening');
    const port = (server.address() as import('net').AddressInfo).port;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vg-hls-429-'));
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
    const outPath = path.join(tmpDir, 'out429.mp4');

    const res = await downloadHlsNative({
      url: `http://127.0.0.1:${port}/rate.m3u8`,
      outPath,
      tempDir: path.join(tmpDir, 'tmp'),
      headers: {},
      concurrency: 4,
      isFfmpegOk: false,
      onLog: msg => logs.push(msg),
    });

    expect(seg0Hits).toBe(3);
    expect(seg1Hits).toBe(2);
    expect(logs.some(l => /HTTP 429|HTTP 503/.test(l))).toBe(true);
    expect(fs.readFileSync(res.filePath).equals(Buffer.concat([seg0, seg1]))).toBe(true);
  });
});
