import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';

const ARCHIVE_RE = /\.(zip|7z|rar|tar|tgz|tbz2|txz|tar\.gz|tar\.bz2|tar\.xz)($|\?)/i;

export function isExtractableArchive(filePath: string): boolean {
  if (!filePath) return false;
  // Çok parçalı RAR'larda sadece part1/ilk parça tetiklenir
  if (/\.part0*([2-9]|\d{2,})\.rar$/i.test(filePath)) return false;
  return ARCHIVE_RE.test(filePath);
}

export function findSevenZip(existsSync: (p: string) => boolean = fs.existsSync): string | null {
  const candidates =
    process.platform === 'win32'
      ? [
          path.join(process.env.ProgramFiles || 'C:\\Program Files', '7-Zip', '7z.exe'),
          path.join(
            process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
            '7-Zip',
            '7z.exe'
          ),
          path.join(process.env.LOCALAPPDATA || '', 'Programs', '7-Zip', '7z.exe'),
        ]
      : ['/usr/bin/7z', '/usr/local/bin/7z', '/opt/homebrew/bin/7z'];
  for (const p of candidates) {
    if (p && existsSync(p)) return p;
  }
  return null;
}

export function resolveUniqueExtractDir(archivePath: string): string {
  const dir = path.dirname(archivePath);
  const baseName = path
    .basename(archivePath)
    .replace(/\.(tar\.(gz|bz2|xz)|zip|7z|rar|tar|tgz|tbz2|txz)$/i, '')
    .replace(/\.part\d+$/i, '');
  let candidate = path.join(dir, baseName || 'extracted');
  let n = 2;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${baseName || 'extracted'} (${n++})`);
  }
  return candidate;
}

function runTool(
  bin: string,
  args: string[]
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise(resolve => {
    const proc = spawn(bin, args, { shell: false, windowsHide: true });
    let stdout = '';
    let stderr = '';
    proc.stdout?.on('data', d => (stdout += d.toString()));
    proc.stderr?.on('data', d => (stderr += d.toString()));
    proc.on('close', code => resolve({ code: code ?? 1, stdout, stderr }));
    proc.on('error', err => resolve({ code: 1, stdout, stderr: String(err) }));
  });
}

export interface ExtractArchiveOptions {
  archivePath: string;
  targetDir?: string;
  passwords?: string[];
  deleteArchive?: boolean;
  trashFile?: (p: string) => Promise<void>;
}

export interface ExtractArchiveResult {
  ok: boolean;
  extractedDir?: string;
  toolUsed?: string;
  usedPassword?: boolean;
  error?: string;
}

export async function extractArchiveFile(
  opts: ExtractArchiveOptions
): Promise<ExtractArchiveResult> {
  const { archivePath } = opts;
  if (!archivePath || !fs.existsSync(archivePath)) {
    return { ok: false, error: 'Arşiv dosyası bulunamadı' };
  }
  const destDir = opts.targetDir || resolveUniqueExtractDir(archivePath);
  fs.mkdirSync(destDir, { recursive: true });

  const sevenZip = findSevenZip();
  const passwordsToTry = ['', ...(opts.passwords || []).map(p => p.trim()).filter(Boolean)];
  const extLower = archivePath.toLowerCase();

  // 1. 7-Zip varsa tüm biçimleri (ZIP, 7z, RAR, TAR, şifreli) doğrudan açar
  if (sevenZip) {
    let lastErr = '';
    for (const pw of passwordsToTry) {
      const args = ['x', archivePath, `-o${destDir}`, '-aos', '-y', `-p${pw}`];
      const res = await runTool(sevenZip, args);
      if (res.code === 0) {
        if (opts.deleteArchive && opts.trashFile) {
          await opts.trashFile(archivePath).catch(() => {});
        }
        return {
          ok: true,
          extractedDir: destDir,
          toolUsed: '7-Zip',
          usedPassword: pw.length > 0,
        };
      }
      lastErr = (res.stderr || res.stdout || '').trim();
      if (!/wrong password|can not open encrypted/i.test(lastErr)) {
        break;
      }
    }
    try {
      if (fs.existsSync(destDir) && fs.readdirSync(destDir).length === 0) fs.rmdirSync(destDir);
    } catch {}
    return {
      ok: false,
      error: /wrong password|encrypted/i.test(lastErr)
        ? 'Arşiv şifreli — kayıtlı parolalar eşleşmedi'
        : lastErr.slice(0, 240) || '7-Zip çıkarma başarısız',
    };
  }

  // 2. 7-Zip yoksa Windows 10/11 yerleşik bsdtar (tar.exe) ZIP, TAR, TGZ, 7z destekler
  if (
    extLower.endsWith('.zip') ||
    extLower.endsWith('.tar') ||
    extLower.endsWith('.tar.gz') ||
    extLower.endsWith('.tgz') ||
    extLower.endsWith('.tar.bz2') ||
    extLower.endsWith('.tar.xz')
  ) {
    const res = await runTool('tar', ['-xf', archivePath, '-C', destDir]);
    if (res.code === 0) {
      if (opts.deleteArchive && opts.trashFile) {
        await opts.trashFile(archivePath).catch(() => {});
      }
      return { ok: true, extractedDir: destDir, toolUsed: 'tar' };
    }
    try {
      if (fs.existsSync(destDir) && fs.readdirSync(destDir).length === 0) fs.rmdirSync(destDir);
    } catch {}
    return {
      ok: false,
      error: (res.stderr || 'Arşiv çıkarılamadı (şifreli arşivler için 7-Zip gerekir)').slice(
        0,
        240
      ),
    };
  }

  try {
    if (fs.existsSync(destDir) && fs.readdirSync(destDir).length === 0) fs.rmdirSync(destDir);
  } catch {}
  return {
    ok: false,
    error: 'RAR/7z arşivlerini çıkarmak için 7-Zip kurulu olmalıdır (winget install 7zip.7zip)',
  };
}
