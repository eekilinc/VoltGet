import { spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export interface HlsVariant {
  url: string;
  bandwidth: number;
  width: number;
  height: number;
  audioGroupId?: string;
}

export interface HlsAudioTrack {
  url: string;
  groupId: string;
  isDefault: boolean;
  language?: string;
}

export interface HlsKeyInfo {
  method: string;
  uri: string;
  iv?: Buffer;
}

export interface HlsSegment {
  url: string;
  duration: number;
  sequence: number;
  key?: HlsKeyInfo;
  byteRange?: { start: number; end: number };
}

export interface HlsMediaPlaylist {
  initSegmentUrl?: string;
  mediaSequence: number;
  segments: HlsSegment[];
  isEncryptedDrm: boolean;
}

export interface NativeHlsDownloadOptions {
  url: string;
  outPath: string;
  tempDir: string;
  headers: Record<string, string>;
  concurrency?: number;
  signal?: AbortSignal;
  ffmpegPath?: string;
  isFfmpegOk?: boolean;
  fetchFn?: typeof fetch;
  onProgress?: (info: {
    percent: number;
    downloadedSegments: number;
    totalSegments: number;
    speed: string;
    totalBytes: number;
  }) => void;
  onLog?: (text: string) => void;
}

function parseAttributes(line: string): Record<string, string> {
  const out: Record<string, string> = {};
  const body = line.slice(line.indexOf(':') + 1);
  for (const m of body.matchAll(/([A-Z0-9-]+)=("([^"]*)"|([^,]*))/g)) {
    out[m[1]] = m[3] !== undefined ? m[3] : m[4] || '';
  }
  return out;
}

function sameRegistrableSite(hostA: string, hostB: string): boolean {
  const a = hostA.toLowerCase().replace(/^www\./, '');
  const b = hostB.toLowerCase().replace(/^www\./, '');
  if (a === b) return true;
  const pa = a.split('.');
  const pb = b.split('.');
  if (pa.length >= 2 && pb.length >= 2) {
    return pa.slice(-2).join('.') === pb.slice(-2).join('.');
  }
  return false;
}

function resolveWithInheritedQuery(uri: string, baseUrl: string): string {
  const resolved = new URL(uri.trim(), baseUrl);
  try {
    const base = new URL(baseUrl);
    // Bazı CDN'ler (örn. fastplay.mom ?verify=...) alt listelerde göreli yol veya alt alan adı verir ama query'yi miras ister
    if (
      !resolved.search &&
      base.search &&
      sameRegistrableSite(resolved.hostname, base.hostname) &&
      /[?&](?:verify|token|sig|expires|hdnts|auth)=/i.test(base.search)
    ) {
      resolved.search = base.search;
    }
  } catch {}
  return resolved.href;
}

export function parseHlsMaster(text: string, baseUrl: string): HlsVariant[] {
  const lines = text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map(l => l.trim());
  const variants: HlsVariant[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;
    const attrs = parseAttributes(line);
    const bandwidth = parseInt(attrs.BANDWIDTH || attrs['AVERAGE-BANDWIDTH'] || '0', 10) || 0;
    let width = 0;
    let height = 0;
    if (attrs.RESOLUTION) {
      const m = attrs.RESOLUTION.match(/(\d+)x(\d+)/i);
      if (m) {
        width = parseInt(m[1], 10) || 0;
        height = parseInt(m[2], 10) || 0;
      }
    }
    // Bir sonraki yorum olmayan satır varyant URL'sidir
    for (let j = i + 1; j < lines.length; j++) {
      if (!lines[j] || lines[j].startsWith('#')) continue;
      try {
        variants.push({
          url: resolveWithInheritedQuery(lines[j], baseUrl),
          bandwidth,
          width,
          height,
          audioGroupId: attrs.AUDIO || undefined,
        });
      } catch {}
      i = j;
      break;
    }
  }
  return variants.sort((a, b) => b.height - a.height || b.bandwidth - a.bandwidth);
}

export function parseHlsAudioTracks(text: string, baseUrl: string): HlsAudioTrack[] {
  const lines = text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map(l => l.trim());
  const tracks: HlsAudioTrack[] = [];
  for (const line of lines) {
    if (!line.startsWith('#EXT-X-MEDIA:')) continue;
    const attrs = parseAttributes(line);
    if ((attrs.TYPE || '').toUpperCase() !== 'AUDIO' || !attrs.URI) continue;
    try {
      tracks.push({
        url: resolveWithInheritedQuery(attrs.URI, baseUrl),
        groupId: attrs['GROUP-ID'] || '',
        isDefault:
          (attrs.DEFAULT || '').toUpperCase() === 'YES' ||
          (attrs.AUTOSELECT || '').toUpperCase() === 'YES',
        language: attrs.LANGUAGE || undefined,
      });
    } catch {}
  }
  return tracks;
}

export function parseHlsMediaPlaylist(text: string, baseUrl: string): HlsMediaPlaylist {
  const lines = text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map(l => l.trim());
  let mediaSequence = 0;
  let initSegmentUrl: string | undefined;
  let currentKey: HlsKeyInfo | undefined;
  let isEncryptedDrm = false;
  let pendingDuration = 0;
  let pendingRange: { start: number; end: number } | undefined;
  let runningRangeEnd = 0;
  const segments: HlsSegment[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      mediaSequence = parseInt(line.split(':')[1] || '0', 10) || 0;
    } else if (line.startsWith('#EXT-X-MAP:')) {
      const attrs = parseAttributes(line);
      if (attrs.URI) {
        try {
          initSegmentUrl = resolveWithInheritedQuery(attrs.URI, baseUrl);
        } catch {}
      }
    } else if (line.startsWith('#EXT-X-KEY:')) {
      const attrs = parseAttributes(line);
      const method = (attrs.METHOD || 'NONE').toUpperCase();
      if (method === 'NONE') {
        currentKey = undefined;
      } else if (
        method.startsWith('SAMPLE-AES') ||
        (attrs.KEYFORMAT && attrs.KEYFORMAT.toLowerCase() !== 'identity')
      ) {
        isEncryptedDrm = true;
      } else if (method === 'AES-128' && attrs.URI) {
        let iv: Buffer | undefined;
        if (attrs.IV) {
          const hex = attrs.IV.replace(/^0x/i, '').padStart(32, '0');
          if (/^[a-f0-9]{32}$/i.test(hex)) iv = Buffer.from(hex, 'hex');
        }
        currentKey = {
          method,
          uri: resolveWithInheritedQuery(attrs.URI, baseUrl),
          iv,
        };
      }
    } else if (line.startsWith('#EXT-X-BYTERANGE:')) {
      const spec = line.slice('#EXT-X-BYTERANGE:'.length).trim();
      const [lenStr, offStr] = spec.split('@');
      const len = parseInt(lenStr || '0', 10);
      if (len > 0) {
        const start = offStr !== undefined ? parseInt(offStr, 10) : runningRangeEnd;
        if (Number.isFinite(start) && start >= 0) {
          pendingRange = { start, end: start + len - 1 };
          runningRangeEnd = start + len;
        }
      }
    } else if (line.startsWith('#EXTINF:')) {
      pendingDuration = parseFloat(line.slice(8).split(',')[0] || '0') || 0;
    } else if (!line.startsWith('#')) {
      try {
        segments.push({
          url: resolveWithInheritedQuery(line, baseUrl),
          duration: pendingDuration,
          sequence: mediaSequence + segments.length,
          key: currentKey ? { ...currentKey } : undefined,
          byteRange: pendingRange,
        });
      } catch {}
      pendingDuration = 0;
      pendingRange = undefined;
    }
  }

  return { initSegmentUrl, mediaSequence, segments, isEncryptedDrm };
}

/**
 * Bazı gizlenmiş HLS CDN'leri (örn. .jpg/.png/.gif uzantılı segmentler) gerçek MPEG-TS (0x47)
 * akışının başına sahte resim baytları ekler. İlk 1024 byte içinde 188-byte MPEG-TS senkron
 * desenini (0x47 ... +188: 0x47) bulup sahte öneki temizler.
 */
export function stripFakeSegmentHeader(buf: Buffer): Buffer {
  if (buf.length < 376) return buf;
  // Zaten temiz MPEG-TS
  if (buf[0] === 0x47 && buf[188] === 0x47) return buf;
  // fMP4 (ftyp / styp / moof) ise dokunma
  const box = buf.subarray(4, 8).toString('ascii');
  if (box === 'ftyp' || box === 'styp' || box === 'moof' || box === 'sidx') return buf;

  const limit = Math.min(1024, buf.length - 376);
  for (let i = 1; i <= limit; i++) {
    if (buf[i] === 0x47 && buf[i + 188] === 0x47 && buf[i + 376] === 0x47) {
      return buf.subarray(i);
    }
  }
  return buf;
}

/**
 * MDM #3146: Yalnızca resim (PNG/JPEG/GIF/WebP/BMP) veya boş gövde dönen, içinde hiç MPEG-TS
 * (0x47) ya da fMP4 (ftyp/moof/styp) verisi barındırmayan bozuk HLS parçalarını tespit eder.
 */
export function isImageOnlyOrEmptySegment(buf: Buffer): boolean {
  if (!buf || buf.length === 0) return true;
  if (buf.length >= 8) {
    const box = buf.subarray(4, 8).toString('ascii');
    if (box === 'ftyp' || box === 'styp' || box === 'moof' || box === 'sidx') return false;
  }
  if (buf[0] === 0x47 && (buf.length < 189 || buf[188] === 0x47)) return false;
  const isPng =
    buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const isJpg = buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const isGif = buf.length >= 4 && buf.subarray(0, 4).toString('ascii') === 'GIF8';
  const isWebp =
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP';
  const isHtml =
    buf.length >= 15 &&
    /^\s*<(?:!doctype|html|head|body|xml)/i.test(buf.subarray(0, 64).toString('utf8'));
  return isPng || isJpg || isGif || isWebp || isHtml;
}

function decryptAes128(
  data: Buffer,
  keyBuf: Buffer,
  sequence: number,
  explicitIv?: Buffer
): Buffer {
  let iv = explicitIv;
  if (!iv) {
    iv = Buffer.alloc(16, 0);
    iv.writeUInt32BE(Math.floor(sequence / 0x100000000), 8);
    iv.writeUInt32BE(sequence >>> 0, 12);
  }
  const decipher = crypto.createDecipheriv('aes-128-cbc', keyBuf, iv);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}

function parseRetryAfterMs(headerVal: string | null | undefined): number | null {
  if (!headerVal) return null;
  const trimmed = headerVal.trim();
  if (!trimmed) return null;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const secs = parseFloat(trimmed);
    if (Number.isFinite(secs) && secs >= 0) {
      return Math.min(15000, Math.round(secs * 1000));
    }
  }
  const ts = Date.parse(trimmed);
  if (Number.isFinite(ts)) {
    return Math.min(15000, Math.max(250, ts - Date.now()));
  }
  return null;
}

async function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    signal?.throwIfAborted();
    return;
  }
  await new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('Aborted'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error('Aborted'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function fetchBufferWithRetry(
  fetchFn: typeof fetch,
  url: string,
  headers: Record<string, string>,
  signal?: AbortSignal,
  retries = 3,
  onRateLimit?: (status: number, waitMs: number) => void
): Promise<Buffer> {
  let lastErr: unknown;
  let maxAttempts = retries;
  for (let attempt = 0; attempt <= maxAttempts; attempt++) {
    signal?.throwIfAborted();
    try {
      const res = await fetchFn(url, { headers, signal, redirect: 'follow' });
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status}`);
        // 403/404/410 kalıcı hata olabilir — boşuna uzun tekrar yapma
        if (res.status === 403 || res.status === 404 || res.status === 410) {
          throw err;
        }
        // 429 Too Many Requests / 503 Service Unavailable -> Retry-After veya üstel bekleme
        if (res.status === 429 || res.status === 503) {
          maxAttempts = Math.max(maxAttempts, 5);
          const retryAfterMs = parseRetryAfterMs(res.headers?.get?.('retry-after'));
          const waitMs =
            retryAfterMs !== null ? retryAfterMs : Math.min(12000, 1200 * Math.pow(2, attempt));
          onRateLimit?.(res.status, waitMs);
          lastErr = err;
          if (attempt < maxAttempts) {
            await sleepAbortable(waitMs, signal);
            continue;
          }
          throw err;
        }
        throw err;
      }
      const ab = await res.arrayBuffer();
      return Buffer.from(ab);
    } catch (e: any) {
      if (signal?.aborted) throw e;
      lastErr = e;
      if (e?.message === 'HTTP 403' || e?.message === 'HTTP 404' || e?.message === 'HTTP 410') {
        throw e;
      }
      if (attempt < maxAttempts) {
        await sleepAbortable(400 * (attempt + 1), signal);
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

async function remuxToMp4(
  ffmpegPath: string,
  inputPath: string,
  outputPath: string,
  audioInputPath?: string
): Promise<boolean> {
  return new Promise(resolve => {
    const args = audioInputPath
      ? [
          '-y',
          '-i',
          inputPath,
          '-i',
          audioInputPath,
          '-c',
          'copy',
          '-map',
          '0:v:0',
          '-map',
          '1:a:0',
          '-bsf:a',
          'aac_adtstoasc',
          outputPath,
        ]
      : ['-y', '-i', inputPath, '-c', 'copy', '-bsf:a', 'aac_adtstoasc', outputPath];
    const proc = spawn(ffmpegPath, args, { shell: false, windowsHide: true });
    proc.on('close', code => resolve(code === 0 && fs.existsSync(outputPath)));
    proc.on('error', () => resolve(false));
  });
}

export async function downloadHlsNative(opts: NativeHlsDownloadOptions): Promise<{
  filePath: string;
  size: number;
  segmentsCount: number;
}> {
  const fetchFn = opts.fetchFn || globalThis.fetch;
  const concurrency = Math.max(1, Math.min(12, opts.concurrency ?? 6));
  const headers: Record<string, string> = { ...opts.headers };

  let rateLimitHits = 0;
  let throttleDelayMs = 0;
  let activeCap = concurrency;
  let activeWorkers = 0;
  let rateLimitNotified = false;
  const handleRateLimit = (status: number, waitMs: number) => {
    rateLimitHits++;
    throttleDelayMs =
      waitMs === 0
        ? 10
        : Math.min(1500, rateLimitHits === 1 ? 350 : rateLimitHits === 2 ? 800 : 1400);
    activeCap = Math.max(1, Math.min(activeCap, rateLimitHits >= 2 ? 1 : 2));
    if (!rateLimitNotified) {
      rateLimitNotified = true;
      opts.onLog?.(
        `⏳ Sunucu hız sınırı (HTTP ${status}) — eşzamanlı bağlantılar otomatik yavaşlatılıyor...`
      );
    }
  };

  await fs.promises.mkdir(opts.tempDir, { recursive: true });
  opts.onLog?.('🌐 Native HLS motoru ile akış manifesti okunuyor...');

  let firstBuf: Buffer;
  try {
    firstBuf = await fetchBufferWithRetry(
      fetchFn,
      opts.url,
      headers,
      opts.signal,
      2,
      handleRateLimit
    );
  } catch (firstErr: any) {
    const msg = String(firstErr?.message || firstErr);
    if (opts.signal?.aborted || !/HTTP\s+(403|404)/i.test(msg)) {
      throw firstErr;
    }
    // Bazı oynatıcılar (örn. fastplay.mom) kendi origin'ini Referer ister veya harici Origin başlığını reddeder
    const targetOrigin = (() => {
      try {
        return new URL(opts.url).origin;
      } catch {
        return '';
      }
    })();
    const retryVariants: Array<Record<string, string>> = [];
    if (targetOrigin) {
      const altSameOrigin: Record<string, string> = { ...headers, Referer: targetOrigin + '/' };
      delete altSameOrigin.Origin;
      retryVariants.push(altSameOrigin);
      retryVariants.push({ ...headers, Referer: targetOrigin + '/', Origin: targetOrigin });
    }
    if (headers.Origin) {
      const altNoOrigin: Record<string, string> = { ...headers };
      delete altNoOrigin.Origin;
      retryVariants.push(altNoOrigin);
    }
    let recovered: Buffer | null = null;
    for (const altHeaders of retryVariants) {
      try {
        recovered = await fetchBufferWithRetry(fetchFn, opts.url, altHeaders, opts.signal, 0);
        Object.keys(headers).forEach(k => delete headers[k]);
        Object.assign(headers, altHeaders);
        opts.onLog?.('🔄 Alternatif Referer/Origin profiliyle akış manifesti doğrulandı');
        break;
      } catch (e: any) {
        if (opts.signal?.aborted) throw e;
      }
    }
    if (!recovered) throw firstErr;
    firstBuf = recovered;
  }
  let playlistText = firstBuf.toString('utf8');
  let playlistUrl = opts.url;

  if (
    !playlistText
      .replace(/^\uFEFF/, '')
      .trimStart()
      .startsWith('#EXTM3U')
  ) {
    throw new Error('Geçerli HLS (#EXTM3U) manifesti dönmedi');
  }

  // Master playlist ise en yüksek kaliteli varyantı seç (+ ayrı ses kanalı varsa yakala)
  const variants = parseHlsMaster(playlistText, playlistUrl);
  let audioPlaylistUrl: string | undefined;
  if (variants.length > 0) {
    const best = variants[0];
    const audioTracks = parseHlsAudioTracks(playlistText, playlistUrl);
    if (audioTracks.length > 0) {
      const matchedAudio =
        (best.audioGroupId &&
          audioTracks.find(t => t.groupId === best.audioGroupId && t.isDefault)) ||
        (best.audioGroupId && audioTracks.find(t => t.groupId === best.audioGroupId)) ||
        audioTracks.find(t => t.isDefault) ||
        audioTracks[0];
      audioPlaylistUrl = matchedAudio?.url;
    }
    opts.onLog?.(
      `🎬 Varyant seçildi: ${best.height ? best.height + 'p' : 'En iyi'} (${variants.length} kalite bulundu${audioPlaylistUrl ? ', ayrı ses kanalı algılandı' : ''})`
    );
    const varBuf = await fetchBufferWithRetry(
      fetchFn,
      best.url,
      headers,
      opts.signal,
      2,
      handleRateLimit
    );
    playlistText = varBuf.toString('utf8');
    playlistUrl = best.url;
  }

  const media = parseHlsMediaPlaylist(playlistText, playlistUrl);
  if (media.isEncryptedDrm) {
    throw new Error('DRM korumalı akış (SAMPLE-AES / Widevine) indirilemez');
  }
  if (media.segments.length === 0) {
    throw new Error('HLS listesinde video parçası bulunamadı');
  }

  const keyCache = new Map<string, Buffer>();
  const total = media.segments.length;
  const segFiles: Array<string | null> = new Array(total).fill(null);
  let completed = 0;
  let skippedCount = 0;
  let consecutiveSkipped = 0;
  const MAX_CONSECUTIVE_SKIPS = 5;
  let totalBytes = 0;
  const startedAt = Date.now();
  let lastProgressAt = 0;

  let initBuf: Buffer | null = null;
  if (media.initSegmentUrl) {
    initBuf = await fetchBufferWithRetry(
      fetchFn,
      media.initSegmentUrl,
      headers,
      opts.signal,
      2,
      handleRateLimit
    );
    totalBytes += initBuf.length;
  }

  let nextIdx = 0;
  const worker = async () => {
    while (true) {
      opts.signal?.throwIfAborted();
      while (activeWorkers >= activeCap) {
        await sleepAbortable(50, opts.signal);
      }
      const idx = nextIdx++;
      if (idx >= total) return;
      if (throttleDelayMs > 0) {
        await sleepAbortable(throttleDelayMs, opts.signal);
      }
      const seg = media.segments[idx];
      const segHeaders = seg.byteRange
        ? { ...headers, Range: `bytes=${seg.byteRange.start}-${seg.byteRange.end}` }
        : headers;

      let clean: Buffer | null = null;
      let lastSegErr: unknown = null;
      activeWorkers++;
      try {
        for (let mediaTry = 0; mediaTry < 3; mediaTry++) {
          try {
            let raw = await fetchBufferWithRetry(
              fetchFn,
              seg.url,
              segHeaders,
              opts.signal,
              2,
              handleRateLimit
            );
            if (seg.key && seg.key.method === 'AES-128') {
              let keyBuf = keyCache.get(seg.key.uri);
              if (!keyBuf) {
                keyBuf = await fetchBufferWithRetry(
                  fetchFn,
                  seg.key.uri,
                  headers,
                  opts.signal,
                  2,
                  handleRateLimit
                );
                keyCache.set(seg.key.uri, keyBuf);
              }
              raw = decryptAes128(raw, keyBuf, seg.sequence, seg.key.iv);
            }
            const stripped = stripFakeSegmentHeader(raw);
            if (isImageOnlyOrEmptySegment(stripped)) {
              lastSegErr = new Error('Parça yalnızca resim veya boş veri döndü');
              if (mediaTry < 2) {
                await sleepAbortable(350 * (mediaTry + 1), opts.signal);
                continue;
              }
              break;
            }
            clean = stripped;
            break;
          } catch (e: any) {
            if (opts.signal?.aborted) throw e;
            lastSegErr = e;
            break;
          }
        }
      } finally {
        activeWorkers--;
      }

      if (!clean) {
        const errMsg = String((lastSegErr as any)?.message || lastSegErr || '');
        const skippable =
          idx > 0 && (/HTTP\s+(404|410)/i.test(errMsg) || /yalnızca resim|boş veri/i.test(errMsg));
        if (skippable && consecutiveSkipped < MAX_CONSECUTIVE_SKIPS) {
          consecutiveSkipped++;
          skippedCount++;
          completed++;
          opts.onLog?.(
            `⚠️ HLS parça #${idx + 1}/${total} alınamadı (${errMsg}), atlanarak devam ediliyor`
          );
          continue;
        }
        throw lastSegErr instanceof Error ? lastSegErr : new Error(errMsg);
      }

      consecutiveSkipped = 0;
      const segPath = path.join(opts.tempDir, `seg_${String(idx).padStart(6, '0')}.bin`);
      await fs.promises.writeFile(segPath, clean);
      segFiles[idx] = segPath;
      completed++;
      totalBytes += clean.length;

      const now = Date.now();
      if (now - lastProgressAt >= 200 || completed === total) {
        lastProgressAt = now;
        const elapsed = Math.max(0.1, (now - startedAt) / 1000);
        const speedMbps = totalBytes / elapsed / (1024 * 1024);
        opts.onProgress?.({
          percent: Math.min(99, Math.round((completed / total) * 100)),
          downloadedSegments: completed,
          totalSegments: total,
          speed: `${speedMbps.toFixed(2)} MB/s`,
          totalBytes,
        });
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, total) }, () => worker()));
  opts.signal?.throwIfAborted();
  if (skippedCount > 0) {
    opts.onLog?.(`ℹ️ Toplam ${skippedCount} bozuk/eksik HLS parçası atlandı`);
  }

  // Tüm parçaları tek dosyada birleştir
  const joinedPath = path.join(opts.tempDir, `joined_${Date.now()}.ts`);
  const ws = fs.createWriteStream(joinedPath);
  if (initBuf) {
    ws.write(initBuf);
  }
  for (let i = 0; i < total; i++) {
    const sf = segFiles[i];
    if (!sf) continue;
    const data = await fs.promises.readFile(sf);
    if (!ws.write(data)) {
      await new Promise<void>(resolve => ws.once('drain', resolve));
    }
    await fs.promises.unlink(sf).catch(() => {});
  }
  await new Promise<void>((resolve, reject) => {
    ws.end(() => resolve());
    ws.on('error', reject);
  });

  // Ayrı ses kanalı varsa indirip birleştir
  let joinedAudioPath: string | undefined;
  if (audioPlaylistUrl && opts.isFfmpegOk && opts.ffmpegPath) {
    try {
      opts.onLog?.('🔊 Ayrı ses akışı indiriliyor...');
      const audioManifestBuf = await fetchBufferWithRetry(
        fetchFn,
        audioPlaylistUrl,
        headers,
        opts.signal,
        2,
        handleRateLimit
      );
      const audioMedia = parseHlsMediaPlaylist(audioManifestBuf.toString('utf8'), audioPlaylistUrl);
      if (!audioMedia.isEncryptedDrm && audioMedia.segments.length > 0) {
        const audioTotal = audioMedia.segments.length;
        const audioSegFiles: string[] = new Array(audioTotal);
        let aNext = 0;
        const aWorker = async () => {
          while (true) {
            opts.signal?.throwIfAborted();
            while (activeWorkers >= activeCap) {
              await sleepAbortable(50, opts.signal);
            }
            const idx = aNext++;
            if (idx >= audioTotal) return;
            if (throttleDelayMs > 0) {
              await sleepAbortable(throttleDelayMs, opts.signal);
            }
            const seg = audioMedia.segments[idx];
            activeWorkers++;
            let raw: Buffer;
            try {
              raw = await fetchBufferWithRetry(
                fetchFn,
                seg.url,
                headers,
                opts.signal,
                3,
                handleRateLimit
              );
              if (seg.key && seg.key.method === 'AES-128') {
                let keyBuf = keyCache.get(seg.key.uri);
                if (!keyBuf) {
                  keyBuf = await fetchBufferWithRetry(
                    fetchFn,
                    seg.key.uri,
                    headers,
                    opts.signal,
                    2,
                    handleRateLimit
                  );
                  keyCache.set(seg.key.uri, keyBuf);
                }
                raw = decryptAes128(raw, keyBuf, seg.sequence, seg.key.iv);
              }
            } finally {
              activeWorkers--;
            }
            const clean = stripFakeSegmentHeader(raw);
            const segPath = path.join(opts.tempDir, `aseg_${String(idx).padStart(6, '0')}.bin`);
            await fs.promises.writeFile(segPath, clean);
            audioSegFiles[idx] = segPath;
          }
        };
        await Promise.all(
          Array.from({ length: Math.min(concurrency, audioTotal) }, () => aWorker())
        );
        joinedAudioPath = path.join(opts.tempDir, `joined_audio_${Date.now()}.ts`);
        const aws = fs.createWriteStream(joinedAudioPath);
        if (audioMedia.initSegmentUrl) {
          const aInit = await fetchBufferWithRetry(
            fetchFn,
            audioMedia.initSegmentUrl,
            headers,
            opts.signal,
            2
          );
          aws.write(aInit);
        }
        for (let i = 0; i < audioTotal; i++) {
          const data = await fs.promises.readFile(audioSegFiles[i]);
          if (!aws.write(data)) {
            await new Promise<void>(resolve => aws.once('drain', resolve));
          }
          await fs.promises.unlink(audioSegFiles[i]).catch(() => {});
        }
        await new Promise<void>((resolve, reject) => {
          aws.end(() => resolve());
          aws.on('error', reject);
        });
      }
    } catch (e: any) {
      if (opts.signal?.aborted) throw e;
      opts.onLog?.(
        `⚠️ Ayrı ses kanalı indirilemedi (${String(e?.message || e)}), sadece video kaydediliyor`
      );
      joinedAudioPath = undefined;
    }
  }

  await fs.promises.mkdir(path.dirname(opts.outPath), { recursive: true });
  const finalPath = opts.outPath;

  if (
    opts.isFfmpegOk &&
    opts.ffmpegPath &&
    (joinedAudioPath || (!media.initSegmentUrl && /\.mp4$/i.test(finalPath)))
  ) {
    opts.onLog?.('🔧 FFmpeg ile MP4 kapsayıcısına dönüştürülüyor...');
    const remuxed = await remuxToMp4(opts.ffmpegPath, joinedPath, finalPath, joinedAudioPath);
    if (joinedAudioPath) await fs.promises.unlink(joinedAudioPath).catch(() => {});
    if (remuxed) {
      await fs.promises.unlink(joinedPath).catch(() => {});
    } else {
      await fs.promises.rename(joinedPath, finalPath).catch(async () => {
        await fs.promises.copyFile(joinedPath, finalPath);
        await fs.promises.unlink(joinedPath).catch(() => {});
      });
    }
  } else {
    if (joinedAudioPath) await fs.promises.unlink(joinedAudioPath).catch(() => {});
    await fs.promises.rename(joinedPath, finalPath).catch(async () => {
      await fs.promises.copyFile(joinedPath, finalPath);
      await fs.promises.unlink(joinedPath).catch(() => {});
    });
  }

  const stat = await fs.promises.stat(finalPath);
  return { filePath: finalPath, size: stat.size, segmentsCount: total };
}
