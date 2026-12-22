import log from '../log/logger.js';

type BrowserKind = 'chrome' | 'firefox';

let cachedImpitMod: Promise<{ Impit: any } | null> | null = null;
const clientCache = new Map<BrowserKind, any>();

async function loadImpit(): Promise<{ Impit: any } | null> {
  if (!cachedImpitMod) {
    cachedImpitMod = import('impit').catch(err => {
      log.warn('[VoltGet] impit unavailable, falling back to globalThis.fetch', {
        error: String(err?.message || err),
      });
      return null;
    });
  }
  return cachedImpitMod;
}

export function detectBrowserProfile(userAgent?: string): BrowserKind {
  if (userAgent && /Firefox\//i.test(userAgent)) return 'firefox';
  return 'chrome';
}

/**
 * MDM'nin `browserlike.rs` (wreq/BoringSSL) katmanına denk düşen, gerçek Chrome / Firefox
 * TLS JA3/JA4 + HTTP/2 parmak izli fetch istemcisi (`impit`).
 * Electron `net.fetch`'in aksine Referer, Origin, Cookie ve User-Agent başlıklarını engellemeden iletir.
 */
export function createBrowserFetch(userAgent?: string): typeof fetch {
  const browser = detectBrowserProfile(userAgent);

  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const mod = await loadImpit();
    if (!mod?.Impit) {
      return globalThis.fetch(input, init);
    }

    let client = clientCache.get(browser);
    if (!client) {
      client = new mod.Impit({
        browser,
        followRedirects: true,
        maxRedirects: 20,
      });
      clientCache.set(browser, client);
    }

    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const rawHeaders: Record<string, string> = {};
    if (init?.headers) {
      if (init.headers instanceof Headers) {
        init.headers.forEach((v, k) => {
          rawHeaders[k] = v;
        });
      } else if (Array.isArray(init.headers)) {
        for (const [k, v] of init.headers) rawHeaders[k] = v;
      } else {
        Object.assign(rawHeaders, init.headers);
      }
    }

    // Sec-Fetch-* ve Windows platform başlıklarını tarayıcı XHR/fetch davranışıyla hizala
    const hasKey = (name: string) =>
      Object.keys(rawHeaders).some(k => k.toLowerCase() === name.toLowerCase());
    if (!hasKey('accept')) rawHeaders['Accept'] = '*/*';
    if (!hasKey('sec-fetch-dest')) rawHeaders['Sec-Fetch-Dest'] = 'empty';
    if (!hasKey('sec-fetch-mode')) rawHeaders['Sec-Fetch-Mode'] = 'cors';
    if (!hasKey('sec-fetch-site')) {
      const ref = Object.entries(rawHeaders).find(([k]) => k.toLowerCase() === 'referer')?.[1];
      let site = 'same-origin';
      if (ref) {
        try {
          const refHost = new URL(ref).hostname.replace(/^www\./, '').toLowerCase();
          const urlHost = new URL(url).hostname.replace(/^www\./, '').toLowerCase();
          if (refHost === urlHost) site = 'same-origin';
          else if (
            refHost.split('.').slice(-2).join('.') === urlHost.split('.').slice(-2).join('.')
          )
            site = 'same-site';
          else site = 'cross-site';
        } catch {}
      }
      rawHeaders['Sec-Fetch-Site'] = site;
    }
    if (browser === 'chrome' && !hasKey('sec-ch-ua-platform')) {
      rawHeaders['Sec-Ch-Ua-Platform'] = '"Windows"';
    }

    // Local loopback (127.0.0.1 / localhost) test sunucuları için hızlı native fetch kullan
    try {
      const h = new URL(url).hostname;
      if (h === '127.0.0.1' || h === 'localhost' || h === '::1') {
        return globalThis.fetch(input, init);
      }
    } catch {}

    const res = await client.fetch(url, {
      method: init?.method || 'GET',
      headers: rawHeaders,
      signal: init?.signal,
    });
    return res as unknown as Response;
  }) as typeof fetch;
}
