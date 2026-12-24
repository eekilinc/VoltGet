export type DebridProvider = 'realdebrid' | 'alldebrid' | 'premiumize' | 'torbox';

export interface DebridUnrestrictResult {
  ok: boolean;
  url?: string;
  filename?: string;
  fileSize?: number;
  host?: string;
  error?: string;
}

export interface DebridTestResult {
  ok: boolean;
  username?: string;
  plan?: string;
  expiresAt?: string;
  error?: string;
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
      const r = await fetchFn(
        `https://api.alldebrid.com/v4/user?agent=VoltGet&apikey=${encodeURIComponent(key)}`
      );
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

export async function unrestrictDebridLink(opts: {
  provider: DebridProvider;
  apiKey: string;
  url: string;
  password?: string;
  fetchFn?: typeof fetch;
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
        return { ok: false, error: j.error || `Real-Debrid HTTP ${r.status}` };
      }
      return {
        ok: true,
        url: j.download,
        filename: j.filename,
        fileSize: Number(j.filesize) || undefined,
        host: j.host,
      };
    }

    if (opts.provider === 'alldebrid') {
      const qs = new URLSearchParams({ agent: 'VoltGet', apikey: key, link: opts.url });
      if (opts.password) qs.set('password', opts.password);
      const r = await fetchFn(`https://api.alldebrid.com/v4/link/unlock?${qs.toString()}`);
      const j: any = await r.json().catch(() => ({}));
      if (!r.ok || j.status !== 'success' || !j.data?.link) {
        return { ok: false, error: j?.error?.message || `AllDebrid HTTP ${r.status}` };
      }
      return {
        ok: true,
        url: j.data.link,
        filename: j.data.filename,
        fileSize: Number(j.data.filesize) || undefined,
        host: j.data.host,
      };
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
        return { ok: false, error: j.message || `Premiumize HTTP ${r.status}` };
      }
      const first = Array.isArray(j.content) && j.content.length > 0 ? j.content[0] : null;
      const directUrl = j.location || first?.link;
      if (!directUrl) return { ok: false, error: 'Premiumize doğrudan link döndürmedi' };
      return {
        ok: true,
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
        return { ok: false, error: cj.detail || cj.error || `TorBox HTTP ${created.status}` };
      }
      const dlRes = await fetchFn(
        `https://api.torbox.app/v1/api/webdl/requestdl?token=${encodeURIComponent(key)}&web_id=${encodeURIComponent(String(webId))}`
      );
      const dj: any = await dlRes.json().catch(() => ({}));
      if (!dlRes.ok || !dj.data) {
        return { ok: false, error: dj.detail || dj.error || `TorBox DL HTTP ${dlRes.status}` };
      }
      return {
        ok: true,
        url: String(dj.data),
        filename: cj?.data?.name,
      };
    }

    return { ok: false, error: 'Desteklenmeyen Debrid sağlayıcısı' };
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
}
