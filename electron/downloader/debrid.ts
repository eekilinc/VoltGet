export type DebridProvider = 'realdebrid' | 'alldebrid' | 'premiumize' | 'torbox';

export interface DebridUnrestrictResult {
  ok: boolean;
  url?: string;
  filename?: string;
  fileSize?: number;
  host?: string;
  provider?: DebridProvider;
  error?: string;
}

export interface DebridTestResult {
  ok: boolean;
  username?: string;
  plan?: string;
  expiresAt?: string;
  error?: string;
}

const KNOWN_FILE_HOSTERS_RE =
  /(?:^|\.)(turbobit\.(?:net|pw|cc|org|to)|turb\.pw|turb\.cc|trbbt\.net|hitfile\.net|hil\.to|rapidgator\.(?:net|asia)|rg\.to|1fichier\.com|katfile\.(?:com|cloud)|nitroflare\.com|ddownload\.com|ddl\.to|keep2share\.cc|k2s\.cc|tezfiles\.com|mexa\.sh|mexashare\.com|fikper\.com|alfafile\.net|filefactory\.com|upstore\.net|uploaded\.net|ul\.to|mediafire\.com|pixeldrain\.com|gofile\.io|mega\.nz|uploadgig\.com|filejoker\.net|subyshare\.com|takefile\.link|hexupload\.net|flashbit\.cc|userscloud\.com|workupload\.com|krakenfiles\.com|send\.cm|buzzheavier\.com|qiwi\.gg|filer\.net|dl-protect\.[a-z]+|ouo\.io|shrinkme\.[a-z]+)$/i;

export function isKnownFileHosterUrl(url: string): boolean {
  try {
    const u = new URL(url);
    if (!['http:', 'https:'].includes(u.protocol)) return false;
    return KNOWN_FILE_HOSTERS_RE.test(u.hostname.replace(/^www\./i, '').toLowerCase());
  } catch {
    return false;
  }
}

export async function testDebridAccount(opts: {
  provider: DebridProvider;
  apiKey: string;
  fetchFn?: typeof fetch;
}): Promise<DebridTestResult> {
  const fetchFn = opts.fetchFn || globalThis.fetch;
  const key = (opts.apiKey || '').trim();
  if (!key) return { ok: false, error: 'API anahtarı boş' };

  try {
    if (opts.provider === 'realdebrid') {
      const r = await fetchFn('https://api.real-debrid.com/rest/1.0/user', {
        headers: { Authorization: `Bearer ${key}` },
      });
      const j: any = await r.json().catch(() => ({}));
      if (!r.ok) return { ok: false, error: j.error || `HTTP ${r.status}` };
      return { ok: true, username: j.username, plan: j.type, expiresAt: j.expiration };
    }
    if (opts.provider === 'alldebrid') {
      const r = await fetchFn('https://api.alldebrid.com/v4/user?agent=VoltGet', {
        headers: { Authorization: `Bearer ${key}` },
      });
      const j: any = await r.json().catch(() => ({}));
      if (!r.ok || j.status !== 'success') {
        return { ok: false, error: j?.error?.message || `HTTP ${r.status}` };
      }
      const u = j.data?.user || {};
      return {
        ok: true,
        username: u.username,
        plan: u.isPremium ? 'Premium' : 'Free',
        expiresAt: u.premiumUntil ? new Date(u.premiumUntil * 1000).toISOString() : undefined,
      };
    }
    if (opts.provider === 'premiumize') {
      const r = await fetchFn(
        `https://www.premiumize.me/api/account/info?apikey=${encodeURIComponent(key)}`
      );
      const j: any = await r.json().catch(() => ({}));
      if (!r.ok || j.status !== 'success') {
        return { ok: false, error: j.message || `HTTP ${r.status}` };
      }
      return {
        ok: true,
        username: String(j.customer_id || 'Premiumize'),
        plan: 'Premium',
        expiresAt: j.premium_until ? new Date(j.premium_until * 1000).toISOString() : undefined,
      };
    }
    if (opts.provider === 'torbox') {
      const r = await fetchFn('https://api.torbox.app/v1/api/user/me', {
        headers: { Authorization: `Bearer ${key}` },
      });
      const j: any = await r.json().catch(() => ({}));
      if (!r.ok || j.success === false) {
        return { ok: false, error: j.detail || j.error || `HTTP ${r.status}` };
      }
      return {
        ok: true,
        username: j.data?.email || 'TorBox',
        plan: String(j.data?.plan ?? 'Active'),
        expiresAt: j.data?.premium_expires_at,
      };
    }
    return { ok: false, error: 'Desteklenmeyen Debrid sağlayıcısı' };
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
}

async function allDebridUnlockOnce(
  fetchFn: typeof fetch,
  key: string,
  link: string,
  password?: string,
  pollDelayMs = 2500
): Promise<DebridUnrestrictResult> {
  const form = new URLSearchParams({ agent: 'VoltGet', link });
  if (password) form.set('password', password);
  const r = await fetchFn('https://api.alldebrid.com/v4/link/unlock', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: form.toString(),
  });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok || j.status !== 'success') {
    const errCode = j?.error?.code || '';
    const errMsg = j?.error?.message || `AllDebrid HTTP ${r.status}`;
    return { ok: false, provider: 'alldebrid', error: errCode ? `${errMsg} (${errCode})` : errMsg };
  }

  // Anında hazır doğrudan link
  if (j.data?.link) {
    return {
      ok: true,
      provider: 'alldebrid',
      url: j.data.link,
      filename: j.data.filename,
      fileSize: Number(j.data.filesize) || undefined,
      host: j.data.host,
    };
  }

  // Turbobit vb. hostlarda AllDebrid önce `delayed` ID döndürür; hazır olana kadar /v4/link/delayed sorgula
  if (j.data?.delayed) {
    const delayedId = String(j.data.delayed);
    for (let attempt = 0; attempt < 20; attempt++) {
      await new Promise(resolve => setTimeout(resolve, pollDelayMs));
      const dr = await fetchFn(
        `https://api.alldebrid.com/v4/link/delayed?agent=VoltGet&id=${encodeURIComponent(delayedId)}`,
        { headers: { Authorization: `Bearer ${key}` } }
      );
      const dj: any = await dr.json().catch(() => ({}));
      if (dj?.status === 'success' && dj?.data) {
        if (dj.data.status === 2 && dj.data.link) {
          return {
            ok: true,
            provider: 'alldebrid',
            url: dj.data.link,
            filename: j.data.filename,
            fileSize: Number(j.data.filesize) || undefined,
            host: j.data.host,
          };
        }
        if (dj.data.status === 3 || dj.data.status === 4) {
          return {
            ok: false,
            provider: 'alldebrid',
            error: 'AllDebrid gecikmeli link çözümü başarısız oldu',
          };
        }
      }
    }
    return {
      ok: false,
      provider: 'alldebrid',
      error: 'AllDebrid dosya hazırlama zaman aşımına uğradı',
    };
  }

  return { ok: false, provider: 'alldebrid', error: 'AllDebrid indirme linki döndürmedi' };
}

export async function unrestrictDebridLink(opts: {
  provider: DebridProvider;
  apiKey: string;
  url: string;
  password?: string;
  fetchFn?: typeof fetch;
  pollDelayMs?: number;
}): Promise<DebridUnrestrictResult> {
  const fetchFn = opts.fetchFn || globalThis.fetch;
  const key = (opts.apiKey || '').trim();
  if (!key) return { ok: false, error: 'Debrid API anahtarı ayarlanmamış' };
  if (!opts.url || !/^https?:\/\//i.test(opts.url)) {
    return { ok: false, error: 'Geçersiz URL' };
  }

  try {
    if (opts.provider === 'realdebrid') {
      const body = new URLSearchParams({ link: opts.url });
      if (opts.password) body.set('password', opts.password);
      const r = await fetchFn('https://api.real-debrid.com/rest/1.0/unrestrict/link', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: body.toString(),
      });
      const j: any = await r.json().catch(() => ({}));
      if (!r.ok || !j.download) {
        return {
          ok: false,
          provider: 'realdebrid',
          error: j.error || `Real-Debrid HTTP ${r.status}`,
        };
      }
      return {
        ok: true,
        provider: 'realdebrid',
        url: j.download,
        filename: j.filename,
        fileSize: Number(j.filesize) || undefined,
        host: j.host,
      };
    }

    if (opts.provider === 'alldebrid') {
      const first = await allDebridUnlockOnce(
        fetchFn,
        key,
        opts.url,
        opts.password,
        opts.pollDelayMs ?? 2500
      );
      if (first.ok) return first;
      // Yönlendirici/korumalı link ise (/v4/link/redirector) gerçek host linkini çıkarıp tekrar çöz
      try {
        const redForm = new URLSearchParams({ agent: 'VoltGet', link: opts.url });
        const rr = await fetchFn('https://api.alldebrid.com/v4/link/redirector', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${key}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: redForm.toString(),
        });
        const rj: any = await rr.json().catch(() => ({}));
        const extracted = Array.isArray(rj?.data?.links) ? rj.data.links[0] : '';
        if (rr.ok && rj?.status === 'success' && extracted && extracted !== opts.url) {
          return await allDebridUnlockOnce(
            fetchFn,
            key,
            extracted,
            opts.password,
            opts.pollDelayMs ?? 2500
          );
        }
      } catch {}
      return first;
    }

    if (opts.provider === 'premiumize') {
      const body = new URLSearchParams({ apikey: key, src: opts.url });
      const r = await fetchFn('https://www.premiumize.me/api/transfer/directdl', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      const j: any = await r.json().catch(() => ({}));
      if (!r.ok || j.status !== 'success') {
        return {
          ok: false,
          provider: 'premiumize',
          error: j.message || `Premiumize HTTP ${r.status}`,
        };
      }
      const first = Array.isArray(j.content) && j.content.length > 0 ? j.content[0] : null;
      const directUrl = j.location || first?.link;
      if (!directUrl) {
        return { ok: false, provider: 'premiumize', error: 'Premiumize doğrudan link döndürmedi' };
      }
      return {
        ok: true,
        provider: 'premiumize',
        url: directUrl,
        filename: j.filename || first?.path?.split('/').pop(),
        fileSize: Number(j.filesize || first?.size) || undefined,
      };
    }

    if (opts.provider === 'torbox') {
      const form = new URLSearchParams({ link: opts.url });
      if (opts.password) form.set('password', opts.password);
      const created = await fetchFn('https://api.torbox.app/v1/api/webdl/createwebdownload', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: form.toString(),
      });
      const cj: any = await created.json().catch(() => ({}));
      const webId = cj?.data?.webdownload_id ?? cj?.data?.id;
      if (!created.ok || !webId) {
        return {
          ok: false,
          provider: 'torbox',
          error: cj.detail || cj.error || `TorBox HTTP ${created.status}`,
        };
      }
      const dlRes = await fetchFn(
        `https://api.torbox.app/v1/api/webdl/requestdl?token=${encodeURIComponent(key)}&web_id=${encodeURIComponent(String(webId))}`
      );
      const dj: any = await dlRes.json().catch(() => ({}));
      if (!dlRes.ok || !dj.data) {
        return {
          ok: false,
          provider: 'torbox',
          error: dj.detail || dj.error || `TorBox DL HTTP ${dlRes.status}`,
        };
      }
      return {
        ok: true,
        provider: 'torbox',
        url: String(dj.data),
        filename: cj?.data?.name,
      };
    }

    return { ok: false, error: 'Desteklenmeyen Debrid sağlayıcısı' };
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
}
