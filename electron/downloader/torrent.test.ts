import { describe, expect, it } from 'vitest';
import { isTorrentOrMagnet, parseMagnetUri, parseTorrentBuffer } from './torrent.js';

describe('BitTorrent & Magnet parser', () => {
  it('detects magnet links and .torrent paths/URLs', () => {
    expect(isTorrentOrMagnet('magnet:?xt=urn:btih:abcdef1234567890')).toBe(true);
    expect(isTorrentOrMagnet('https://releases.ubuntu.com/ubuntu.torrent')).toBe(true);
    expect(isTorrentOrMagnet('C:\\dl\\movie.torrent')).toBe(true);
    expect(isTorrentOrMagnet('https://example.com/file.zip')).toBe(false);
  });

  it('parses magnet URI metadata cleanly', () => {
    const m = parseMagnetUri(
      'magnet:?xt=urn:btih:0123456789ABCDEF0123456789ABCDEF01234567&dn=Ubuntu%20ISO&tr=udp%3A%2F%2Ftracker.test%3A80'
    );
    expect(m.infoHash).toBe('0123456789abcdef0123456789abcdef01234567');
    expect(m.name).toBe('Ubuntu ISO');
    expect(m.trackers).toEqual(['udp://tracker.test:80']);
  });

  it('decodes Bencoded multi-file .torrent and computes valid SHA-1 infoHash', () => {
    // d8:announce22:http://tracker.test/a4:infod5:filesld6:lengthi1024e4:pathl6:a.binSeed6:lengthi2048e4:pathl3:sub5:b.txteee4:name6:MyPack12:piece lengthi16384e6:pieces0:ee
    const bencoded = Buffer.from(
      'd8:announce21:http://tracker.test/a4:infod5:filesld6:lengthi1024e4:pathl5:a.bineed6:lengthi2048e4:pathl3:sub5:b.txteee4:name6:MyPack12:piece lengthi16384e6:pieces0:ee',
      'ascii'
    );
    const meta = parseTorrentBuffer(bencoded);
    expect(meta.name).toBe('MyPack');
    expect(meta.infoHash).toMatch(/^[a-f0-9]{40}$/);
    expect(meta.totalSize).toBe(3072);
    expect(meta.files).toEqual([
      { index: 1, path: 'a.bin', length: 1024 },
      { index: 2, path: 'sub/b.txt', length: 2048 },
    ]);
    expect(meta.trackers).toEqual(['http://tracker.test/a']);
    expect(meta.magnetUri).toContain(`urn:btih:${meta.infoHash}`);
  });
});
