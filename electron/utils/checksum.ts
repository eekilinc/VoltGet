import crypto from 'crypto';
import fs from 'fs';

export type ChecksumAlgorithm = 'crc32' | 'md5' | 'sha1' | 'sha256' | 'sha512';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function normalizeExpectedHash(raw: string): {
  cleanHex: string;
  explicitAlgo?: ChecksumAlgorithm;
} {
  const trimmed = String(raw || '').trim();
  const prefixMatch = trimmed.match(
    /^(crc32|md5|sha1|sha-1|sha256|sha-256|sha512|sha-512)\s*[:=]\s*([0-9a-fA-F\s-]+)$/i
  );
  if (prefixMatch) {
    const algo = prefixMatch[1].toLowerCase().replace('-', '') as ChecksumAlgorithm;
    const cleanHex = prefixMatch[2].replace(/[^0-9a-fA-F]/g, '').toLowerCase();
    return { cleanHex, explicitAlgo: algo };
  }
  // Support `sha256sum` output format: "<hex>  filename.iso"
  const firstToken = trimmed.split(/\s+/)[0] || '';
  const cleanHex = firstToken.replace(/[^0-9a-fA-F]/g, '').toLowerCase();
  return { cleanHex };
}

export function detectChecksumAlgorithm(hex: string): ChecksumAlgorithm | null {
  switch (hex.length) {
    case 8:
      return 'crc32';
    case 32:
      return 'md5';
    case 40:
      return 'sha1';
    case 64:
      return 'sha256';
    case 128:
      return 'sha512';
    default:
      return null;
  }
}

export async function computeChecksum(
  filePath: string,
  algorithm: ChecksumAlgorithm
): Promise<string> {
  if (!fs.existsSync(filePath)) {
    throw new Error('Dosya bulunamadı');
  }
  if (algorithm === 'crc32') {
    return new Promise((resolve, reject) => {
      let crc = 0xffffffff;
      const stream = fs.createReadStream(filePath);
      stream.on('data', (chunk: string | Buffer) => {
        const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
        for (let i = 0; i < buf.length; i++) {
          crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
        }
      });
      stream.on('end', () => resolve(((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0')));
      stream.on('error', reject);
    });
  }

  return new Promise((resolve, reject) => {
    const hash = crypto.createHash(algorithm);
    const stream = fs.createReadStream(filePath);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

export async function verifyFileChecksum(
  filePath: string,
  expectedRaw: string,
  algorithmOverride?: ChecksumAlgorithm
): Promise<{
  ok: boolean;
  matched: boolean;
  algorithm: ChecksumAlgorithm;
  expected: string;
  actual: string;
}> {
  const { cleanHex, explicitAlgo } = normalizeExpectedHash(expectedRaw);
  const algorithm =
    algorithmOverride || explicitAlgo || detectChecksumAlgorithm(cleanHex) || 'sha256';
  const actual = await computeChecksum(filePath, algorithm);
  const matched = cleanHex.length > 0 && actual.toLowerCase() === cleanHex.toLowerCase();
  return {
    ok: true,
    matched,
    algorithm,
    expected: cleanHex,
    actual,
  };
}
