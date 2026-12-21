import http from 'http';
import https from 'https';

export type GrabbedCategory =
  | 'video'
  | 'audio'
  | 'archive'
  | 'installer'
  | 'document'
  | 'image'
  | 'other';

export interface GrabbedLink {
  url: string;
  name: string;
  ext: string;
  category: GrabbedCategory;
  size?: number;
}

export interface LinkGrabResult {
  pageUrl: string;
  pageTitle: string;
  sourceType: 'github' | 'huggingface' | 'directory' | 'webpage';
  items: GrabbedLink[];
}

const VIDEO_EXTS = new Set([
  'mp4',
  'mkv',
  'webm',
  'avi',
  'mov',
  'flv',
  'm3u8',
  'mpd',
  'wmv',
  'm4v',
]);
const AUDIO_EXTS = new Set(['mp3', 'm4a', 'flac', 'wav', 'ogg', 'opus', 'aac', 'wma']);
const ARCHIVE_EXTS = new Set([
  'zip',
  'rar',
  '7z',
  'gz',
  'tar',
  'tgz',
  'bz2',
  'xz',
  'iso',
  'torrent',
]);
const INSTALLER_EXTS = new Set([
  'exe',
  'msi',
  'apk',
  'dmg',
  'pkg',
  'deb',
  'rpm',
  'appimage',
  'msix',
]);
const DOC_EXTS = new Set([
  'pdf',
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'epub',
  'txt',
  'csv',
  'md',
  'json',
  'xml',
]);
const IMG_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'tiff', 'svg', 'avif']);

export function classifyExtension(ext: string): GrabbedCategory {
  const e = (ext || '').replace(/^\./, '').toLowerCase();
  if (VIDEO_EXTS.has(e)) return 'video';
  if (AUDIO_EXTS.has(e)) return 'audio';
  if (ARCHIVE_EXTS.has(e)) return 'archive';
  if (INSTALLER_EXTS.has(e)) return 'installer';
  if (DOC_EXTS.has(e)) return 'document';
  if (IMG_EXTS.has(e)) return 'image';
  return 'other';
}

function extractNameAndExt(rawUrl: string): { name: string; ext: string } {
  try {
    const u = new URL(rawUrl);
    const seg = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '');
    const m = seg.match(/\.([a-z0-9]{1,8})$/i);
    return { name: seg || u.hostname, ext: m ? m[1].toLowerCase() : '' };
  } catch {
    return { name: rawUrl.slice(0, 60), ext: '' };
  }
}

async function fetchText(
  url: string,
  opts?: { agent?: http.Agent | https.Agent; timeoutMs?: number; headers?: Record<string, string> }
): Promise<{ status: number; body: string; finalUrl: string }> {
  let current = url;
  for (let i = 0; i <= 8; i++) {
    const parsed = new URL(current);
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      throw new Error('Yalnızca HTTP/HTTPS desteklenir');
    }
    const res = await new Promise<{
      status: number;
      headers: http.IncomingHttpHeaders;
      body: string;
    }>((resolve, reject) => {
      const req = (parsed.protocol === 'https:' ? https : http).request(
        parsed,
        {
          method: 'GET',
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) VoltGet/1.4',
            Accept: 'text/html,application/json,*/*;q=0.8',
            ...(opts?.headers || {}),
          },
          agent: opts?.agent,
        },
        r => {
          const status = r.statusCode || 0;
          if ([301, 302, 303, 307, 308].includes(status) && r.headers.location) {
            r.resume();
            resolve({ status, headers: r.headers, body: '' });
            return;
          }
          const chunks: Buffer[] = [];
          let total = 0;
          r.on('data', (c: Buffer) => {
            total += c.length;
            if (total <= 4 * 1024 * 1024) chunks.push(c);
          });
          r.on('end', () =>
            resolve({ status, headers: r.headers, body: Buffer.concat(chunks).toString('utf8') })
          );
          r.on('error', reject);
        }
      );
      req.setTimeout(opts?.timeoutMs ?? 18000, () =>
        req.destroy(new Error('İstek zaman aşımına uğradı'))
      );
      req.on('error', reject);
      req.end();
    });
    if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.location) {
      current = new URL(res.headers.location, current).href;
      continue;
    }
    return { status: res.status, body: res.body, finalUrl: current };
  }
  throw new Error('Çok fazla yönlendirme');
}

export function parseLinksFromHtml(
  html: string,
  baseUrl: string
): { pageTitle: string; isDirectory: boolean; items: GrabbedLink[] } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const pageTitle = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim().slice(0, 120) : baseUrl;
  const isDirectory = /index\s+of\s*\//i.test(pageTitle) || /<h1[^>]*>\s*Index of/i.test(html);

  const seen = new Set<string>();
  const items: GrabbedLink[] = [];

  const pushCandidate = (rawHref: string, allowImage: boolean) => {
    if (!rawHref) return;
    const trimmed = rawHref.trim();
    if (
      !trimmed ||
      trimmed.startsWith('#') ||
      trimmed.startsWith('javascript:') ||
      trimmed.startsWith('mailto:') ||
      trimmed.startsWith('data:')
    ) {
      return;
    }
    let abs = '';
    try {
      const u = new URL(trimmed, baseUrl);
      if (!['http:', 'https:'].includes(u.protocol)) return;
      abs = u.href;
    } catch {
      return;
    }
    if (seen.has(abs)) return;
    const { name, ext } = extractNameAndExt(abs);
    if (!ext) return;
    if (
      [
        'html',
        'htm',
        'php',
        'asp',
        'aspx',
        'jsp',
        'css',
        'js',
        'mjs',
        'ico',
        'woff',
        'woff2',
      ].includes(ext)
    ) {
      return;
    }
    const category = classifyExtension(ext);
    if (category === 'image' && !allowImage && !isDirectory) return;
    if (category === 'other' && !isDirectory) return;
    seen.add(abs);
    items.push({ url: abs, name, ext, category });
  };

  // <a href="...">
  for (const m of html.matchAll(/<a\b[^>]*\bhref\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi)) {
    pushCandidate(m[1] || m[2] || m[3] || '', true);
  }
  // <video/audio/source src="...">
  for (const m of html.matchAll(
    /<(?:video|audio|source)\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')/gi
  )) {
    pushCandidate(m[1] || m[2] || '', false);
  }
  // <img src="..."> (sadece büyük/gerçek görsel adayları — ikon/logo hariç)
  for (const m of html.matchAll(/<img\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')/gi)) {
    const src = m[1] || m[2] || '';
    if (!/(?:favicon|sprite|spacer|pixel|tracking|logo-small)/i.test(src)) {
      pushCandidate(src, true);
    }
  }

  return { pageTitle, isDirectory, items: items.slice(0, 500) };
}

export async function grabLinksFromUrl(
  rawUrl: string,
  opts?: { agent?: http.Agent | https.Agent; timeoutMs?: number }
): Promise<LinkGrabResult> {
  const parsed = new URL(rawUrl.trim());
  const host = parsed.hostname.replace(/^www\./i, '').toLowerCase();

  // 1. GitHub Releases akıllı paketi
  if (host === 'github.com') {
    const ghMatch = parsed.pathname.match(/^\/([^/]+)\/([^/]+)\/releases(?:\/tag\/([^/]+))?/i);
    if (ghMatch) {
      const [, owner, repo, tag] = ghMatch;
      const apiUrl = tag
        ? `https://api.github.com/repos/${owner}/${repo}/releases/tags/${encodeURIComponent(tag)}`
        : `https://api.github.com/repos/${owner}/${repo}/releases/latest`;
      try {
        const apiRes = await fetchText(apiUrl, {
          ...opts,
          headers: { Accept: 'application/vnd.github+json' },
        });
        if (apiRes.status === 200) {
          const json = JSON.parse(apiRes.body);
          const assets = Array.isArray(json.assets) ? json.assets : [];
          const items: GrabbedLink[] = assets
            .map((a: any) => {
              const name = String(a.name || 'asset');
              const ext = (name.match(/\.([a-z0-9]{1,8})$/i)?.[1] || '').toLowerCase();
              return {
                url: String(a.browser_download_url || ''),
                name,
                ext,
                category: classifyExtension(ext),
                size: Number(a.size || 0) || undefined,
              };
            })
            .filter((x: GrabbedLink) => !!x.url);
          if (items.length > 0) {
            return {
              pageUrl: rawUrl,
              pageTitle: `${owner}/${repo} — ${json.tag_name || json.name || 'Release'}`,
              sourceType: 'github',
              items,
            };
          }
        }
      } catch {}
    }
  }

  // 2. Hugging Face model/dataset dosyaları
  if (host === 'huggingface.co') {
    const hfMatch = parsed.pathname.match(
      /^\/(?:(datasets|spaces)\/)?([^/]+\/[^/]+)(?:\/tree\/([^/]+)(?:\/(.*))?)?/i
    );
    if (hfMatch) {
      const kind = hfMatch[1] ? `${hfMatch[1]}` : 'models';
      const repoId = hfMatch[2];
      const rev = hfMatch[3] || 'main';
      const subPath = hfMatch[4] ? `/${hfMatch[4]}` : '';
      const apiUrl = `https://huggingface.co/api/${kind}/${repoId}/tree/${encodeURIComponent(rev)}${subPath}`;
      try {
        const apiRes = await fetchText(apiUrl, opts);
        if (apiRes.status === 200) {
          const entries = JSON.parse(apiRes.body);
          if (Array.isArray(entries)) {
            const prefix = hfMatch[1] ? `${hfMatch[1]}/` : '';
            const items: GrabbedLink[] = entries
              .filter((e: any) => e && e.type === 'file' && e.path)
              .map((e: any) => {
                const filePath = String(e.path);
                const name = filePath.split('/').pop() || filePath;
                const ext = (name.match(/\.([a-z0-9]{1,8})$/i)?.[1] || '').toLowerCase();
                return {
                  url: `https://huggingface.co/${prefix}${repoId}/resolve/${encodeURIComponent(rev)}/${filePath}`,
                  name: filePath,
                  ext,
                  category: classifyExtension(ext),
                  size: Number(e.size || 0) || undefined,
                };
              });
            if (items.length > 0) {
              return {
                pageUrl: rawUrl,
                pageTitle: `Hugging Face — ${repoId} (${rev})`,
                sourceType: 'huggingface',
                items,
              };
            }
          }
        }
      } catch {}
    }
  }

  // 3. Genel web sayfası veya "Index of /" dizin listesi
  const res = await fetchText(rawUrl, opts);
  if (res.status < 200 || res.status >= 400) {
    throw new Error(`Sayfa okunamadı: HTTP ${res.status}`);
  }
  const parsedHtml = parseLinksFromHtml(res.body, res.finalUrl);
  return {
    pageUrl: res.finalUrl,
    pageTitle: parsedHtml.pageTitle,
    sourceType: parsedHtml.isDirectory ? 'directory' : 'webpage',
    items: parsedHtml.items,
  };
}
