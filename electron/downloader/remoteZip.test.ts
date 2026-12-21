import { afterEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import { once } from 'events';
import {
  computeCrc32,
  downloadRemoteZipEntries,
  inspectRemoteZip,
  resolveSafeZipOutPath,
  verifyLocalZipIntegrity,
} from './remoteZip.js';

function buildZipBuffer(
  items: Array<{ name: string; content: Buffer; deflate?: boolean }>
): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const item of items) {
    const nameBuf = Buffer.from(item.name, 'utf8');
    const crc = computeCrc32(item.content);
    const method = item.deflate ? 8 : 0;
    const payload = item.deflate ? zlib.deflateRawSync(item.content) : item.content;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(payload.length, 18);
    lfh.writeUInt32LE(item.content.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    localParts.push(lfh, nameBuf, payload);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(payload.length, 20);
    cd.writeUInt32LE(item.content.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt32LE(offset, 42);

    cdParts.push(cd, nameBuf);
    offset += lfh.length + nameBuf.length + payload.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(items.length, 8);
  eocd.writeUInt16LE(items.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

const cleanups: Array<() => void> = [];
afterEach(() => {
  cleanups
    .splice(0)
    .reverse()
    .forEach(fn => fn());
});

describe('remoteZip', () => {
  it('inspects remote ZIP over HTTP Range and selectively extracts both STORE and DEFLATE entries', async () => {
    const zipBuf = buildZipBuffer([
      {
        name: 'docs/readme.txt',
        content: Buffer.from('Merhaba VoltGet ZIP!', 'utf8'),
        deflate: true,
      },
      {
        name: 'raw.bin',
        content: Buffer.from('RAW_STORE_DATA_1234567890', 'utf8'),
        deflate: false,
      },
      { name: 'skipped.txt', content: Buffer.from('Bu indirilmemeli', 'utf8'), deflate: true },
    ]);

    const server = http.createServer((req, res) => {
      if (req.method === 'HEAD') {
        res.writeHead(200, {
          'Content-Length': String(zipBuf.length),
          'Accept-Ranges': 'bytes',
        });
        res.end();
        return;
      }
      const range = req.headers.range;
      if (range && range.startsWith('bytes=')) {
        const [s, e] = range.slice(6).split('-');
        const start = Number(s);
        const end = Math.min(zipBuf.length - 1, e ? Number(e) : zipBuf.length - 1);
        const slice = zipBuf.subarray(start, end + 1);
        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${zipBuf.length}`,
          'Content-Length': String(slice.length),
          'Accept-Ranges': 'bytes',
        });
        res.end(slice);
        return;
      }
      res.writeHead(200, { 'Content-Length': String(zipBuf.length) });
      res.end(zipBuf);
    });
    server.listen(0, '127.0.0.1');
    cleanups.push(() => {
      server.closeAllConnections();
      server.close();
    });
    await once(server, 'listening');
    const port = (server.address() as import('net').AddressInfo).port;
    const url = `http://127.0.0.1:${port}/archive.zip`;

    const inspected = await inspectRemoteZip(url);
    expect(inspected.totalSize).toBe(zipBuf.length);
    expect(inspected.entries.map(e => e.name)).toEqual([
      'docs/readme.txt',
      'raw.bin',
      'skipped.txt',
    ]);

    const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'vg-rzip-'));
    cleanups.push(() => fs.rmSync(tmpOut, { recursive: true, force: true }));

    const selected = inspected.entries.filter(e => e.name !== 'skipped.txt');
    const saved = await downloadRemoteZipEntries(url, selected, tmpOut);
    expect(saved).toHaveLength(2);
    expect(fs.readFileSync(path.join(tmpOut, 'docs', 'readme.txt'), 'utf8')).toBe(
      'Merhaba VoltGet ZIP!'
    );
    expect(fs.readFileSync(path.join(tmpOut, 'raw.bin'), 'utf8')).toBe('RAW_STORE_DATA_1234567890');
    expect(fs.existsSync(path.join(tmpOut, 'skipped.txt'))).toBe(false);
  });

  it('sanitizes path traversal segments in ZIP entry names', () => {
    const out = resolveSafeZipOutPath('C:\\Downloads', '../../evil/file.txt');
    expect(out.startsWith(path.resolve('C:\\Downloads'))).toBe(true);
    expect(out.endsWith(path.join('evil', 'file.txt'))).toBe(true);
  });

  it('verifies local ZIP archive CRC32 integrity and detects corruption', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vg-lzip-'));
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

    const validBuf = buildZipBuffer([
      { name: 'hello.txt', content: Buffer.from('VoltGet integrity OK', 'utf8'), deflate: true },
    ]);
    const validPath = path.join(tmpDir, 'ok.zip');
    fs.writeFileSync(validPath, validBuf);
    const okRes = await verifyLocalZipIntegrity(validPath);
    expect(okRes.ok).toBe(true);
    expect(okRes.verifiedCount).toBe(1);

    // Corrupt a payload byte inside the ZIP
    const badBuf = Buffer.from(validBuf);
    badBuf[40] ^= 0xff;
    const badPath = path.join(tmpDir, 'bad.zip');
    fs.writeFileSync(badPath, badBuf);
    const badRes = await verifyLocalZipIntegrity(badPath);
    expect(badRes.ok).toBe(false);
    expect(badRes.failedEntries).toContain('hello.txt');
  });
});
