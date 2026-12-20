export interface SiteRule {
  id: string;
  pattern: string;
  userAgent?: string;
  customHeaders?: string;
  maxConnections?: number;
  proxyUrl?: string;
}

export function normalizePattern(pattern: string): string {
  return String(pattern || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '');
}

export function matchHostPattern(host: string, pattern: string): boolean {
  const cleanHost = String(host || '')
    .trim()
    .toLowerCase();
  const norm = normalizePattern(pattern);
  if (!cleanHost || !norm) return false;
  if (norm === '*') return true;
  if (norm.startsWith('*.')) {
    const suffix = norm.slice(2);
    return cleanHost === suffix || cleanHost.endsWith('.' + suffix);
  }
  return cleanHost === norm || cleanHost.endsWith('.' + norm);
}

export function matchSiteRule(url: string, rules?: SiteRule[]): SiteRule | undefined {
  if (!url || !Array.isArray(rules) || rules.length === 0) return undefined;
  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return undefined;
  }
  // Exact matches win over wildcard rules
  const exact = rules.find(r => {
    const p = normalizePattern(r.pattern);
    return p && !p.startsWith('*') && (host === p || host.replace(/^www\./, '') === p);
  });
  if (exact) return exact;
  return rules.find(r => matchHostPattern(host, r.pattern));
}

export function parseCustomHeaders(raw?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'string') return out;
  for (const line of raw.split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    if (!key || !val) continue;
    // Block header injection
    if (/[\r\n]/.test(key) || /[\r\n]/.test(val)) continue;
    out[key] = val;
  }
  return out;
}
