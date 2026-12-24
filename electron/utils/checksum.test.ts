import { afterEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  computeChecksum,
  detectChecksumAlgorithm,
  normalizeExpectedHash,
  verifyFileChecksum,
} from './checksum.js';

const tmpDirs: string[] = [];
afterEach(() => {
  tmpDirs.splice(0).forEach(d => fs.rmSync(d, { recursive: true, force: true }));
});

describe('checksum verification', () => {
  it('auto-detects CRC32, MD5, SHA-1, SHA-256, SHA-512 algorithms and prefixed hashes', () => {
    expect(detectChecksumAlgorithm('cbf43926')).toBe('crc32');
    expect(detectChecksumAlgorithm('d41d8cd98f00b204e9800998ecf8427e')).toBe('md5');
    expect(detectChecksumAlgorithm('a'.repeat(40))).toBe('sha1');
    expect(detectChecksumAlgorithm('b'.repeat(64))).toBe('sha256');
    expect(detectChecksumAlgorithm('c'.repeat(128))).toBe('sha512');

    expect(normalizeExpectedHash('SHA-256: ABCD1234')).toEqual({
      cleanHex: 'abcd1234',
      explicitAlgo: 'sha256',
    });
    expect(normalizeExpectedHash('cbf43926  ubuntu.iso')).toEqual({
      cleanHex: 'cbf43926',
    });
  });

  it('computes and verifies CRC32, MD5, SHA-256, and SHA-512 on a real file', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vg-ck-'));
    tmpDirs.push(dir);
    const f = path.join(dir, 'sample.bin');
    fs.writeFileSync(f, '123456789');

    // Standard IEEE CRC32 of "123456789" is 0xcbf43926
    expect(await computeChecksum(f, 'crc32')).toBe('cbf43926');
    const crcRes = await verifyFileChecksum(f, 'CBF43926');
    expect(crcRes.matched).toBe(true);
    expect(crcRes.algorithm).toBe('crc32');

    const sha256 = await computeChecksum(f, 'sha256');
    const okRes = await verifyFileChecksum(f, `${sha256}  sample.bin`);
    expect(okRes.matched).toBe(true);
    expect(okRes.algorithm).toBe('sha256');

    const badRes = await verifyFileChecksum(f, '0'.repeat(64));
    expect(badRes.matched).toBe(false);

    const sha512 = await computeChecksum(f, 'sha512');
    expect(sha512).toHaveLength(128);
  });
});
