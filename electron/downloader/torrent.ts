import { execSync, spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { killProcessTree } from '../utils/process.js';
import type { HttpDownloadController } from './http.js';

export interface TorrentFileItem {
  index: number; // 1-based aria2c --select-file index
  path: string;
  length: number;
}

export interface TorrentMetadata {
  name: string;
  infoHash: string;
  totalSize: number;
  files: TorrentFileItem[];
  trackers: string[];
  magnetUri: string;
}

export function isTorrentOrMagnet(input: string): boolean {
  if (!input || typeof input !== 'string') return false;
  const s = input.trim();
  return /^magnet:\?/i.test(s) || /\.torrent($|\?)/i.test(s);
}

// Minimal RFC Bencode decoder returning JS values + exact raw byte slices for `info` hashing
function bdecodeAt(
  buf: Buffer,
  pos: number
): { val: any; next: number; infoStart?: number; infoEnd?: number } {
  const ch = buf[pos];
  if (ch === 0x69) {
    // 'i' integer
    const end = buf.indexOf(0x65, pos + 1);
    if (end === -1) throw new Error('Invalid bencode int');
    const num = Number(buf.subarray(pos + 1, end).toString('ascii'));
    return { val: num, next: end + 1 };
  }
  if (ch === 0x6c) {
    // 'l' list
    const list: any[] = [];
    let cur = pos + 1;
    while (cur < buf.length && buf[cur] !== 0x65) {
      const r = bdecodeAt(buf, cur);
      list.push(r.val);
      cur = r.next;
    }
    return { val: list, next: cur + 1 };
  }
  if (ch === 0x64) {
    // 'd' dict
    const dict: Record<string, any> = {};
    let cur = pos + 1;
    let infoStart: number | undefined;
    let infoEnd: number | undefined;
    while (cur < buf.length && buf[cur] !== 0x65) {
      const k = bdecodeAt(buf, cur);
      const keyStr = Buffer.isBuffer(k.val) ? k.val.toString('utf8') : String(k.val);
      const valStart = k.next;
      const v = bdecodeAt(buf, valStart);
      if (keyStr === 'info' && infoStart === undefined) {
        infoStart = valStart;
        infoEnd = v.next;
      }
      dict[keyStr] = v.val;
      cur = v.next;
    }
    return { val: dict, next: cur + 1, infoStart, infoEnd };
  }
  // byte string `<len>:<bytes>`
  const colon = buf.indexOf(0x3a, pos);
  if (colon === -1) throw new Error('Invalid bencode string');
  const len = parseInt(buf.subarray(pos, colon).toString('ascii'), 10);
  if (!Number.isFinite(len) || len < 0) throw new Error('Invalid bencode length');
  const start = colon + 1;
  return { val: buf.subarray(start, start + len), next: start + len };
}

export function parseTorrentBuffer(buf: Buffer): TorrentMetadata {
  const decoded = bdecodeAt(buf, 0);
  const root = decoded.val || {};
  const info = root.info || {};
  const infoHash =
    decoded.infoStart !== undefined && decoded.infoEnd !== undefined
      ? crypto
          .createHash('sha1')
          .update(buf.subarray(decoded.infoStart, decoded.infoEnd))
          .digest('hex')
      : '';

  const name = Buffer.isBuffer(info.name) ? info.name.toString('utf8') : 'Torrent';
  const files: TorrentFileItem[] = [];
  let totalSize = 0;

  if (Array.isArray(info.files)) {
    info.files.forEach((f: any, idx: number) => {
      const length = Number(f.length) || 0;
      const parts = Array.isArray(f.path)
        ? f.path.map((p: any) => (Buffer.isBuffer(p) ? p.toString('utf8') : String(p)))
        : [String(idx + 1)];
      totalSize += length;
      files.push({ index: idx + 1, path: parts.join('/'), length });
    });
  } else {
    totalSize = Number(info.length) || 0;
    files.push({ index: 1, path: name, length: totalSize });
  }

  const trackers: string[] = [];
  if (Buffer.isBuffer(root.announce)) trackers.push(root.announce.toString('utf8'));
  if (Array.isArray(root['announce-list'])) {
    for (const tier of root['announce-list']) {
      if (Array.isArray(tier)) {
        for (const tr of tier) {
          const s = Buffer.isBuffer(tr) ? tr.toString('utf8') : String(tr);
          if (s && !trackers.includes(s)) trackers.push(s);
        }
      }
    }
  }

  const qs = new URLSearchParams();
  if (name) qs.set('dn', name);
  for (const tr of trackers.slice(0, 8)) qs.append('tr', tr);
  const magnetUri = infoHash ? `magnet:?xt=urn:btih:${infoHash}&${qs.toString()}` : '';

  return { name, infoHash, totalSize, files, trackers, magnetUri };
}

export function parseMagnetUri(uri: string): {
  infoHash: string;
  name: string;
  trackers: string[];
} {
  const parsed = new URL(uri.trim());
  const xt = parsed.searchParams.get('xt') || '';
  const hashMatch = xt.match(/urn:btih:([a-zA-Z0-9]+)/i);
  const infoHash = (hashMatch?.[1] || '').toLowerCase();
  const name =
    parsed.searchParams.get('dn') || (infoHash ? `Torrent ${infoHash.slice(0, 8)}` : 'Magnet');
  const trackers = parsed.searchParams.getAll('tr');
  return { infoHash, name, trackers };
}

export function findAria2c(extraDirs: string[] = []): string | null {
  const binName = process.platform === 'win32' ? 'aria2c.exe' : 'aria2c';
  for (const d of extraDirs) {
    const p = path.join(d, binName);
    if (fs.existsSync(p)) return p;
  }
  try {
    execSync(`${binName} --version`, { stdio: 'ignore', timeout: 3000 });
    return binName;
  } catch {
    return null;
  }
}

export function startAria2TorrentDownload(opts: {
  aria2Path: string;
  source: string; // magnet URI or local .torrent path or HTTP .torrent URL
  outDir: string;
  selectedIndices?: number[];
  speedLimitKB?: number;
  onProgress: (info: {
    percent: number;
    speed: string;
    total: string;
    eta: string;
    raw: string;
  }) => void;
  onLog: (text: string) => void;
  onDone: (code: number) => void;
}): HttpDownloadController {
  const args = [
    '--seed-time=0',
    '--summary-interval=1',
    '--console-log-level=notice',
    '--dir',
    opts.outDir,
    '--bt-enable-lpd=true',
    '--enable-dht=true',
    '--follow-torrent=true',
    '--file-allocation=none',
  ];
  if (opts.selectedIndices && opts.selectedIndices.length > 0) {
    args.push(`--select-file=${opts.selectedIndices.join(',')}`);
  }
  if (opts.speedLimitKB && opts.speedLimitKB > 0) {
    args.push(`--max-overall-download-limit=${opts.speedLimitKB}K`);
  }
  args.push(opts.source);

  const proc = spawn(opts.aria2Path, args, { shell: false, windowsHide: true });
  const parseLine = (line: string) => {
    // Example: [#1a2b3c 12MiB/100MiB(12%) CN:8 SD:4 DL:2.5MiB ETA:35s]
    const m = line.match(/([^\s/]+)\/([^\s(]+)\((\d+)%\).*?DL:([^\s\]]+)(?:.*?ETA:([^\s\]]+))?/i);
    if (m) {
      opts.onProgress({
        percent: Math.min(100, parseInt(m[3], 10) || 0),
        total: m[2],
        speed: m[4],
        eta: m[5] || '',
        raw: line.trim().slice(0, 160),
      });
    } else if (line.trim()) {
      opts.onLog(line.trim().slice(0, 300));
    }
  };
  proc.stdout?.on('data', (d: Buffer) => d.toString().split(/\r?\n/).forEach(parseLine));
  proc.stderr?.on('data', (d: Buffer) => d.toString().split(/\r?\n/).forEach(parseLine));
  proc.on('close', code => opts.onDone(code ?? 1));
  proc.on('error', err => {
    opts.onLog(`aria2c hatası: ${err.message}`);
    opts.onDone(1);
  });

  return {
    pause: async () => {
      await killProcessTree(proc).catch(() => {});
    },
    kill: async () => {
      await killProcessTree(proc).catch(() => {});
    },
    resume: async () => {},
  };
}
