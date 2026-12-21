import fs from 'fs';
import path from 'path';

export function shouldRunFfmpegFallback(code: number | null, isHls: boolean): boolean {
  return (code ?? 1) !== 0 && isHls;
}

export function findNewestDownload(
  outDir: string,
  withinMs: number,
  isTemp: (name: string) => boolean
): string {
  try {
    const files = fs
      .readdirSync(outDir)
      .map(f => ({
        name: f,
        path: path.join(outDir, f),
        mtime: fs.statSync(path.join(outDir, f)).mtimeMs,
      }))
      .filter(f => !f.name.startsWith('.') && !isTemp(f.name))
      .sort((a, b) => b.mtime - a.mtime);
    if (files.length > 0 && Date.now() - files[0].mtime < withinMs) {
      return files[0].path;
    }
  } catch {}
  return '';
}

export function statSizeOf(p: string): number {
  try {
    if (p && fs.existsSync(p)) return fs.statSync(p).size;
  } catch {}
  return 0;
}

export interface DonePayload {
  id: string;
  code: number;
  outDir: string;
  filePath?: string;
  fileName?: string;
  size: number;
}

export function buildYtDlpDonePayload(
  id: string,
  code: number,
  outDir: string,
  downloadedFilePath: string
): { payload: DonePayload; notify: { title: string; body: string } } {
  const fileSize = statSizeOf(downloadedFilePath);
  return {
    payload: {
      id,
      code,
      outDir,
      filePath: downloadedFilePath || undefined,
      fileName: downloadedFilePath ? path.basename(downloadedFilePath) : undefined,
      size: fileSize,
    },
    notify:
      code === 0
        ? { title: 'İndirme tamamlandı (VoltGet)', body: '' }
        : { title: 'İndirme hatası', body: `Kod ${code}` },
  };
}

export function isSignedStreamUrl(url: string): boolean {
  return /[?&](?:verify|sig|signature|expires|exp|hdnts|hash|token|auth)=/i.test(url || '');
}

export function shouldImpersonateRetry(stderrTail?: string): boolean {
  if (!stderrTail) return false;
  return /impersonat|cloudflare|403:\s*Forbidden|HTTP Error 403|bot check|just a moment/i.test(
    stderrTail
  );
}

export function shouldDropCookiesRetry(isYouTube: boolean, stderrTail?: string): boolean {
  if (!isYouTube || !stderrTail) return false;
  return /Requested format is not available|Sign in to confirm|HTTP Error 403|PO Token|bot/i.test(
    stderrTail
  );
}

export function decodeFfmpegErrorCode(
  code: number | null | undefined,
  stderrTail?: string,
  url?: string
): string {
  const raw = typeof code === 'number' ? code : 1;
  // Windows child_process exit code is unsigned 32-bit; convert to signed int32 to match FFmpeg AVERROR
  const signed = raw > 0x7fffffff ? raw - 0x100000000 : raw;
  const signedHint =
    url && isSignedStreamUrl(url)
      ? ' (İmzalı akış token süresi dolmuş veya Referer reddedildi — sayfayı yenileyip tekrar deneyin)'
      : '';
  const known: Record<number, string> = {
    [-875574520]: `HTTP 404 — Video akışı bulunamadı veya link süresi doldu${signedHint}`,
    [-858797304]: `HTTP 403 — Erişim reddedildi${signedHint || ' (eksik Referer veya çerez)'}`,
    [-825242872]: 'HTTP 401 — Yetkisiz erişim (giriş / çerez gerekiyor)',
    [-808465656]: 'HTTP 400 — Geçersiz akış isteği',
    [-1043346680]: 'HTTP 5xx — Sunucu hatası',
    [-1094995529]: 'Geçersiz medya verisi (bozuk veya şifreli akış)',
    [-138]: 'Bağlantı zaman aşımına uğradı',
  };
  if (known[signed]) return known[signed];

  if (stderrTail) {
    const directHttp = stderrTail.match(/\bHTTP\s+(401|403|404|410)\b/i);
    if (directHttp) {
      const status = Number(directHttp[1]);
      if (status === 404 || status === 410) {
        return `HTTP ${status} — Video akışı bulunamadı veya link süresi doldu${signedHint}`;
      }
      if (status === 403) {
        return `HTTP 403 — Erişim reddedildi${signedHint || ' (eksik Referer veya çerez)'}`;
      }
      if (status === 401) {
        return 'HTTP 401 — Yetkisiz erişim (giriş / çerez gerekiyor)';
      }
    }
    const httpMatch = stderrTail.match(/(?:Server returned|HTTP error)\s+(\d{3}[^\r\n]*)/i);
    if (httpMatch) return `HTTP ${httpMatch[1].trim()}${signedHint}`;
    const errLine = stderrTail
      .split(/\r?\n/)
      .map(l => l.trim())
      .filter(Boolean)
      .reverse()
      .find(l => /error|invalid|denied|not found|timed out|failed|403|404/i.test(l));
    if (errLine) return errLine.slice(0, 140);
  }
  return `FFmpeg Hata Kodu ${raw}`;
}

export function isFfmpegHttpNotFound(
  code: number | null | undefined,
  stderrTail?: string
): boolean {
  const raw = typeof code === 'number' ? code : 0;
  const signed = raw > 0x7fffffff ? raw - 0x100000000 : raw;
  if (signed === -875574520) return true;
  if (stderrTail && /(?:404\s+Not\s+Found|HTTP error 404|Server returned 404)/i.test(stderrTail)) {
    return true;
  }
  return false;
}

export function buildFfmpegDonePayload(
  id: string,
  ffCode: number,
  outDir: string,
  actualOut: string,
  statSize: number,
  stderrTail?: string
): { payload: DonePayload; notify: { title: string; body: string } } {
  const errDesc = ffCode === 0 ? '' : decodeFfmpegErrorCode(ffCode, stderrTail);
  return {
    payload: {
      id,
      code: ffCode,
      outDir,
      filePath: ffCode === 0 ? actualOut : undefined,
      fileName: path.basename(actualOut),
      size: statSize,
    },
    notify:
      ffCode === 0
        ? { title: 'İndirme tamamlandı (VoltGet)', body: '' }
        : { title: 'İndirme hatası', body: errDesc },
  };
}
