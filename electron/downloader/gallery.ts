import { execSync, spawn } from 'child_process';

export interface GalleryItem {
  url: string;
  filename: string;
  kind: 'image' | 'video';
}

export interface GalleryExtractResult {
  ok: boolean;
  source: 'gallery-dl' | 'builtin';
  title: string;
  items: GalleryItem[];
  error?: string;
}

const IMAGE_EXT_RE = /\.(jpg|jpeg|png|webp|gif|avif|bmp|svg)($|\?)/i;
const VIDEO_EXT_RE = /\.(mp4|webm|mov|mkv)($|\?)/i;
const SKIP_ASSET_RE = /(favicon|logo|avatar|icon|sprite|badge|emoji|1x1|blank|pixel|spacer)/i;

export function isGalleryDlInstalled(): boolean {
  try {
    execSync('gallery-dl --version', { stdio: 'ignore', timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

function filenameFromUrl(u: string, fallbackIdx: number): string {
  try {
    const seg = decodeURIComponent(new URL(u).pathname.split('/').filter(Boolean).pop() || '');
    if (seg && seg.length > 2) return seg;
  } catch {}
  return `gallery_${String(fallbackIdx).padStart(3, '0')}.jpg`;
}

function pickBestSrcset(srcset: string): string {
  const candidates = srcset
    .split(',')
    .map(part => {
      const [u, desc] = part.trim().split(/\s+/);
      const score = desc
        ? parseFloat(desc.replace(/[wx]$/i, '')) * (desc.endsWith('w') ? 1 : 1000)
        : 0;
      return { url: u || '', score };
    })
    .filter(c => c.url);
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.url || '';
}

export function extractGalleryFromHtml(
  html: string,
  baseUrl: string
): {
  title: string;
  items: GalleryItem[];
} {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = (titleMatch?.[1] || '').replace(/\s+/g, ' ').trim() || new URL(baseUrl).hostname;

  const found = new Map<string, GalleryItem>();
  const addUrl = (raw: string) => {
    if (!raw || raw.startsWith('data:') || raw.startsWith('blob:')) return;
    let abs: string;
    try {
      abs = new URL(raw.trim(), baseUrl).href;
    } catch {
      return;
    }
    if (!/^https?:\/\//i.test(abs)) return;
    if (SKIP_ASSET_RE.test(abs)) return;
    const isVid = VIDEO_EXT_RE.test(abs);
    const isImg = IMAGE_EXT_RE.test(abs);
    if (!isImg && !isVid) return;
    if (found.has(abs)) return;
    found.set(abs, {
      url: abs,
      filename: filenameFromUrl(abs, found.size + 1),
      kind: isVid ? 'video' : 'image',
    });
  };

  // 1. Direct <a href="...jpg/png/mp4"> links (usually full-resolution originals!)
  for (const m of html.matchAll(/<a[^>]+href=["']([^"']+)["']/gi)) {
    addUrl(m[1]);
  }
  // 2. High-res srcset / data-src / data-original / src on <img> and <source>
  for (const m of html.matchAll(/<(?:img|source)[^>]+(?:srcset|data-srcset)=["']([^"']+)["']/gi)) {
    const best = pickBestSrcset(m[1]);
    if (best) addUrl(best);
  }
  for (const m of html.matchAll(
    /<(?:img|video|source)[^>]+(?:data-original|data-full|data-src|src)=["']([^"']+)["']/gi
  )) {
    addUrl(m[1]);
  }
  // 3. og:image & twitter:image meta tags
  for (const m of html.matchAll(
    /<meta[^>]+(?:property|name)=["'](?:og:image|twitter:image)["'][^>]+content=["']([^"']+)["']/gi
  )) {
    addUrl(m[1]);
  }

  return { title, items: Array.from(found.values()).slice(0, 500) };
}

function runGalleryDlUrls(url: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const proc = spawn('gallery-dl', ['-g', '--no-part', url], {
      shell: false,
      windowsHide: true,
    });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {}
      reject(new Error('gallery-dl zaman aşımı'));
    }, 25000);
    proc.stdout?.on('data', d => (out += d.toString()));
    proc.stderr?.on('data', d => (err += d.toString()));
    proc.on('close', code => {
      clearTimeout(timer);
      if (code === 0) {
        const urls = out
          .split(/\r?\n/)
          .map(l => l.trim())
          .filter(l => /^https?:\/\//i.test(l));
        resolve(urls);
      } else {
        reject(new Error(err.slice(0, 300) || `gallery-dl kod ${code}`));
      }
    });
    proc.on('error', e => {
      clearTimeout(timer);
      reject(e);
    });
  });
}

export async function grabGallery(
  pageUrl: string,
  fetchFn: typeof fetch = globalThis.fetch
): Promise<GalleryExtractResult> {
  if (!pageUrl || !/^https?:\/\//i.test(pageUrl)) {
    return { ok: false, source: 'builtin', title: '', items: [], error: 'Geçersiz URL' };
  }

  if (isGalleryDlInstalled()) {
    try {
      const urls = await runGalleryDlUrls(pageUrl);
      if (urls.length > 0) {
        return {
          ok: true,
          source: 'gallery-dl',
          title: new URL(pageUrl).hostname,
          items: urls.slice(0, 500).map((u, i) => ({
            url: u,
            filename: filenameFromUrl(u, i + 1),
            kind: VIDEO_EXT_RE.test(u) ? 'video' : 'image',
          })),
        };
      }
    } catch {}
  }

  try {
    const res = await fetchFn(pageUrl, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
      },
      redirect: 'follow',
    });
    if (!res.ok) {
      return { ok: false, source: 'builtin', title: '', items: [], error: `HTTP ${res.status}` };
    }
    const html = await res.text();
    const { title, items } = extractGalleryFromHtml(html, pageUrl);
    return { ok: true, source: 'builtin', title, items };
  } catch (e: any) {
    return {
      ok: false,
      source: 'builtin',
      title: '',
      items: [],
      error: String(e?.message || e),
    };
  }
}
