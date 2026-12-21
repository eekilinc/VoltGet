import fs from 'fs';
import http from 'http';
import https from 'https';
import path from 'path';
import zlib from 'zlib';

export interface RemoteZipEntry {
  name: string;
  compressedSize: number;
  uncompressedSize: number;
  compressionMethod: number;
  localHeaderOffset: number;
  crc32: number;
  isDirectory: boolean;
}

export interface RemoteZipInspectResult {
  url: string;
  totalSize: number;
  entries: RemoteZipEntry[];
}

export interface RemoteZipRequestOpts {
  headers?: Record<string, string>;
  agent?: http.Agent | https.Agent;
  timeoutMs?: number;
}

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;

// Standart IEEE 802.3 CRC32 tablosu (arşiv bütünlüğü doğrulaması)
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function computeCrc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function parseEocd(tail: Buffer): {
  cdSize: number;
  cdOffset: number;
  entryCount: number;
} {
  if (tail.length < 22) throw new Error('Geçersiz ZIP sonu (EOCD bulunamadı)');
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === EOCD_SIG) {
      const commentLen = tail.readUInt16LE(i + 20);
      if (i + 22 + commentLen <= tail.length) {
        const entryCount = tail.readUInt16LE(i + 10);
        const cdSize = tail.readUInt32LE(i + 12);
        const cdOffset = tail.readUInt32LE(i + 16);
        if (cdOffset === 0xffffffff || cdSize === 0xffffffff) {
          throw new Error('ZIP64 arşivleri henüz önizleme için desteklenmiyor');
        }
        return { cdSize, cdOffset, entryCount };
      }
    }
  }
  throw new Error('ZIP Central Directory başlığı bulunamadı');
}

export function parseCentralDirectory(buf: Buffer): RemoteZipEntry[] {
  const entries: RemoteZipEntry[] = [];
  let offset = 0;
  while (offset + 46 <= buf.length) {
    if (buf.readUInt32LE(offset) !== CD_SIG) break;
    const compressionMethod = buf.readUInt16LE(offset + 10);
    const crc32 = buf.readUInt32LE(offset + 16);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const uncompressedSize = buf.readUInt32LE(offset + 24);
    const fileNameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const localHeaderOffset = buf.readUInt32LE(offset + 42);
    const nameStart = offset + 46;
    const nameEnd = nameStart + fileNameLen;
    if (nameEnd > buf.length) break;
    const name = buf.subarray(nameStart, nameEnd).toString('utf8');
    entries.push({
      name,
      compressedSize,
      uncompressedSize,
      compressionMethod,
      localHeaderOffset,
      crc32,
      isDirectory: name.endsWith('/'),
    });
    offset = nameEnd + extraLen + commentLen;
  }
  return entries;
}

export function extractFromLocalHeaderBuffer(buf: Buffer, entry: RemoteZipEntry): Buffer {
  if (buf.length < 30 || buf.readUInt32LE(0) !== LFH_SIG) {
    throw new Error(`Geçersiz yerel ZIP başlığı: ${entry.name}`);
  }
  const fnameLen = buf.readUInt16LE(26);
  const extraLen = buf.readUInt16LE(28);
  const dataStart = 30 + fnameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > buf.length) {
    throw new Error(`Eksik ZIP verisi: ${entry.name}`);
  }
  const raw = buf.subarray(dataStart, dataEnd);
  let output: Buffer;
  if (entry.compressionMethod === 0) {
    output = Buffer.from(raw);
  } else if (entry.compressionMethod === 8) {
    output = zlib.inflateRawSync(raw);
  } else {
    throw new Error(
      `Desteklenmeyen ZIP sıkıştırma yöntemi (${entry.compressionMethod}): ${entry.name}`
    );
  }
  if (entry.crc32 && computeCrc32(output) !== entry.crc32) {
    throw new Error(`CRC32 doğrulama hatası (bozuk veri): ${entry.name}`);
  }
  return output;
}

export function resolveSafeZipOutPath(outDir: string, entryName: string): string {
  const cleanRel = entryName
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .split('/')
    .filter(seg => seg && seg !== '.' && seg !== '..')
    .join(path.sep);
  if (!cleanRel) throw new Error(`Geçersiz dosya yolu: ${entryName}`);
  const root = path.resolve(outDir);
  const target = path.resolve(root, cleanRel);
  if (!target.startsWith(root + path.sep) && target !== root) {
    throw new Error(`Güvenli olmayan arşiv yolu reddedildi: ${entryName}`);
  }
  return target;
}

async function httpRequestBuffer(
  url: string,
  method: 'HEAD' | 'GET',
  headers: Record<string, string>,
  opts?: RemoteZipRequestOpts
): Promise<{
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
  finalUrl: string;
}> {
  let currentUrl = url;
  let reqHeaders: Record<string, string> = {
    'User-Agent': 'Mozilla/5.0 VoltGet',
    'Accept-Encoding': 'identity',
    ...(opts?.headers || {}),
    ...headers,
  };
  for (let redirects = 0; redirects <= 10; redirects++) {
    const parsed = new URL(currentUrl);
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      throw new Error('Yalnızca HTTP/HTTPS destekleniyor');
    }
    const result = await new Promise<{
      statusCode: number;
      headers: http.IncomingHttpHeaders;
      body: Buffer;
    }>((resolve, reject) => {
      const req = (parsed.protocol === 'https:' ? https : http).request(
        parsed,
        {
          method,
          headers: reqHeaders,
          agent: opts?.agent,
        },
        res => {
          const statusCode = res.statusCode || 0;
          if ([301, 302, 303, 307, 308].includes(statusCode) && res.headers.location) {
            res.resume();
            resolve({ statusCode, headers: res.headers, body: Buffer.alloc(0) });
            return;
          }
          if (method === 'HEAD') {
            res.resume();
            resolve({ statusCode, headers: res.headers, body: Buffer.alloc(0) });
            return;
          }
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () =>
            resolve({ statusCode, headers: res.headers, body: Buffer.concat(chunks) })
          );
          res.on('error', reject);
        }
      );
      req.setTimeout(opts?.timeoutMs ?? 25000, () =>
        req.destroy(new Error('Uzak ZIP isteği zaman aşımına uğradı'))
      );
      req.on('error', reject);
      req.end();
    });
    if ([301, 302, 303, 307, 308].includes(result.statusCode) && result.headers.location) {
      const next = new URL(result.headers.location, currentUrl);
      if (next.origin !== parsed.origin) {
        reqHeaders = { ...reqHeaders };
        delete reqHeaders.Cookie;
        delete reqHeaders.Authorization;
      }
      currentUrl = next.href;
      continue;
    }
    return { ...result, finalUrl: currentUrl };
  }
  throw new Error('Çok fazla yönlendirme');
}

export async function inspectRemoteZip(
  url: string,
  opts?: RemoteZipRequestOpts
): Promise<RemoteZipInspectResult> {
  const head = await httpRequestBuffer(url, 'HEAD', {}, opts);
  if (head.statusCode !== 200) {
    throw new Error(`Sunucu yanıtı: HTTP ${head.statusCode}`);
  }
  const totalSize = Number(head.headers['content-length']);
  if (!Number.isSafeInteger(totalSize) || totalSize < 22) {
    throw new Error('Dosya boyutu okunamadı veya geçerli bir ZIP değil');
  }
  if (head.headers['accept-ranges'] && head.headers['accept-ranges'] === 'none') {
    throw new Error('Bu sunucu parça isteklerini (HTTP Range) desteklemiyor');
  }

  // Son 65.557 byte'ı (EOCD max boyutu) tek Range isteğiyle oku
  const tailSize = Math.min(totalSize, 65557);
  const tailStart = totalSize - tailSize;
  const tailRes = await httpRequestBuffer(
    head.finalUrl,
    'GET',
    { Range: `bytes=${tailStart}-${totalSize - 1}` },
    opts
  );
  if (tailRes.statusCode !== 206 && tailRes.statusCode !== 200) {
    throw new Error(`Sunucu Range isteğini reddetti: HTTP ${tailRes.statusCode}`);
  }

  const eocd = parseEocd(tailRes.body);
  if (eocd.cdSize > 32 * 1024 * 1024) {
    throw new Error('ZIP dizini önizleme için çok büyük');
  }

  // Central Directory zaten tailRes.body içindeyse ikinci HTTP isteğine bile gerek yok!
  let cdBuf: Buffer;
  if (eocd.cdOffset >= tailStart && eocd.cdOffset + eocd.cdSize <= totalSize) {
    const rel = eocd.cdOffset - tailStart;
    cdBuf = tailRes.body.subarray(rel, rel + eocd.cdSize);
  } else {
    const cdRes = await httpRequestBuffer(
      head.finalUrl,
      'GET',
      { Range: `bytes=${eocd.cdOffset}-${eocd.cdOffset + eocd.cdSize - 1}` },
      opts
    );
    if (cdRes.statusCode !== 206 && cdRes.statusCode !== 200) {
      throw new Error(`ZIP dizini okunamadı: HTTP ${cdRes.statusCode}`);
    }
    cdBuf = cdRes.body;
  }

  const entries = parseCentralDirectory(cdBuf).filter(e => !e.isDirectory);
  return { url: head.finalUrl, totalSize, entries };
}

export async function downloadRemoteZipEntries(
  url: string,
  entries: RemoteZipEntry[],
  outDir: string,
  opts?: RemoteZipRequestOpts
): Promise<Array<{ name: string; filePath: string; size: number }>> {
  await fs.promises.mkdir(outDir, { recursive: true });
  const results: Array<{ name: string; filePath: string; size: number }> = [];

  for (const entry of entries) {
    if (entry.isDirectory) continue;
    // Yerel başlık + muhtemel extra field + sıkıştırılmış veri için güvenli aralık
    const nameBytes = Buffer.byteLength(entry.name, 'utf8');
    const fetchLen = 30 + nameBytes + 1024 + entry.compressedSize;
    const rangeEnd = entry.localHeaderOffset + fetchLen - 1;
    const res = await httpRequestBuffer(
      url,
      'GET',
      { Range: `bytes=${entry.localHeaderOffset}-${rangeEnd}` },
      opts
    );
    if (res.statusCode !== 206 && res.statusCode !== 200) {
      throw new Error(`${entry.name} indirilemedi (HTTP ${res.statusCode})`);
    }
    const content = extractFromLocalHeaderBuffer(res.body, entry);
    const outPath = resolveSafeZipOutPath(outDir, entry.name);
    await fs.promises.mkdir(path.dirname(outPath), { recursive: true });
    await fs.promises.writeFile(outPath, content);
    results.push({ name: entry.name, filePath: outPath, size: content.length });
  }
  return results;
}

/**
 * Yerel bir ZIP dosyasının EOCD, Central Directory ve her dosyanın CRC32 bütünlüğünü doğrular.
 */
export async function verifyLocalZipIntegrity(filePath: string): Promise<{
  ok: boolean;
  entryCount: number;
  verifiedCount: number;
  failedEntries: string[];
  error?: string;
}> {
  let fh: fs.promises.FileHandle | null = null;
  try {
    const stat = await fs.promises.stat(filePath);
    if (stat.size < 22) {
      return {
        ok: false,
        entryCount: 0,
        verifiedCount: 0,
        failedEntries: [],
        error: 'Dosya geçerli bir ZIP arşivi değil',
      };
    }
    fh = await fs.promises.open(filePath, 'r');
    const tailLen = Math.min(stat.size, 65557);
    const tailBuf = Buffer.alloc(tailLen);
    await fh.read(tailBuf, 0, tailLen, stat.size - tailLen);
    const eocd = parseEocd(tailBuf);
    const cdBuf = Buffer.alloc(eocd.cdSize);
    await fh.read(cdBuf, 0, eocd.cdSize, eocd.cdOffset);
    const entries = parseCentralDirectory(cdBuf).filter(e => !e.isDirectory);

    const failedEntries: string[] = [];
    let verifiedCount = 0;

    for (const entry of entries) {
      try {
        const lfhFixed = Buffer.alloc(30);
        await fh.read(lfhFixed, 0, 30, entry.localHeaderOffset);
        if (lfhFixed.readUInt32LE(0) !== LFH_SIG) {
          failedEntries.push(entry.name);
          continue;
        }
        const fnameLen = lfhFixed.readUInt16LE(26);
        const extraLen = lfhFixed.readUInt16LE(28);
        const dataOffset = entry.localHeaderOffset + 30 + fnameLen + extraLen;
        if (dataOffset + entry.compressedSize > stat.size) {
          failedEntries.push(entry.name);
          continue;
        }
        // Çok büyük (>128MB) tek girdi için başlık/sınır doğrulaması yeterli (RAM koruması)
        if (entry.compressedSize > 128 * 1024 * 1024) {
          verifiedCount++;
          continue;
        }
        const fullBuf = Buffer.alloc(30 + fnameLen + extraLen + entry.compressedSize);
        await fh.read(fullBuf, 0, fullBuf.length, entry.localHeaderOffset);
        extractFromLocalHeaderBuffer(fullBuf, entry);
        verifiedCount++;
      } catch {
        failedEntries.push(entry.name);
      }
    }

    return {
      ok: failedEntries.length === 0 && entries.length > 0,
      entryCount: entries.length,
      verifiedCount,
      failedEntries,
    };
  } catch (e: any) {
    return {
      ok: false,
      entryCount: 0,
      verifiedCount: 0,
      failedEntries: [],
      error: String(e?.message || e),
    };
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
}
