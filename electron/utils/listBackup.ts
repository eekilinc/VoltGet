export interface ImportedLinkEntry {
  url: string;
  referer?: string;
  cookie?: string;
  userAgent?: string;
  filename?: string;
}

/**
 * IDM `.ef2` dışa aktarma dosyasını ve düz `.txt` link listelerini ayrıştırır.
 * IDM `.ef2` biçimi:
 * <
 * https://example.com/file.zip
 * referer: https://example.com/page
 * cookie: sid=123
 * User-Agent: Mozilla/5.0 ...
 * >
 */
export function parseIdmOrTextList(content: string): ImportedLinkEntry[] {
  const text = String(content || '').replace(/^\uFEFF/, '');
  const entries: ImportedLinkEntry[] = [];
  const seen = new Set<string>();

  // 1. IDM .ef2 bloklarını tara
  const blockRe = /<\s*\r?\n([\s\S]*?)\r?\n\s*>/g;
  let match: RegExpExecArray | null;
  let foundEf2 = false;
  while ((match = blockRe.exec(text)) !== null) {
    foundEf2 = true;
    const lines = match[1]
      .split(/\r?\n/)
      .map(l => l.trim())
      .filter(Boolean);
    if (!lines.length) continue;
    const urlLine = lines.find(l => /^https?:\/\//i.test(l));
    if (!urlLine || seen.has(urlLine)) continue;
    seen.add(urlLine);
    const entry: ImportedLinkEntry = { url: urlLine };
    for (const line of lines) {
      if (line === urlLine) continue;
      const m = line.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.+)$/);
      if (!m) continue;
      const key = m[1].toLowerCase();
      const val = m[2].trim();
      if (key === 'referer' || key === 'referrer') entry.referer = val;
      else if (key === 'cookie') entry.cookie = val;
      else if (key === 'user-agent' || key === 'useragent') entry.userAgent = val;
      else if (key === 'filename' || key === 'description') entry.filename = val;
    }
    entries.push(entry);
  }

  if (foundEf2) return entries;

  // 2. Düz metin link listesi
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!/^https?:\/\//i.test(line)) continue;
    if (seen.has(line)) continue;
    seen.add(line);
    entries.push({ url: line });
  }
  return entries;
}

export interface VoltGetListBackup {
  format: 'voltget-list-backup-v1';
  exportedAt: string;
  appVersion: string;
  history: any[];
  queue: any[];
  customCategories: Array<{ name: string; extensions: string[] }>;
  siteRules: any[];
  rssFeeds?: any[];
}

export function buildListBackupPayload(input: {
  appVersion: string;
  history: any[];
  queue: any[];
  customCategories?: Array<{ name: string; extensions: string[] }>;
  siteRules?: any[];
  rssFeeds?: any[];
}): VoltGetListBackup {
  // Şifre ve çerez gibi hassas verileri temizle
  const cleanQueue = (input.queue || []).map(j => ({
    ...j,
    cookie: undefined,
    password: undefined,
  }));
  return {
    format: 'voltget-list-backup-v1',
    exportedAt: new Date().toISOString(),
    appVersion: input.appVersion,
    history: Array.isArray(input.history) ? input.history : [],
    queue: cleanQueue,
    customCategories: Array.isArray(input.customCategories) ? input.customCategories : [],
    siteRules: Array.isArray(input.siteRules) ? input.siteRules : [],
    rssFeeds: Array.isArray(input.rssFeeds) ? input.rssFeeds : [],
  };
}

export function mergeListBackup(
  backup: Partial<VoltGetListBackup>,
  existingHistory: any[],
  existingQueue: any[]
): {
  history: any[];
  queue: any[];
  addedHistory: number;
  addedQueue: number;
} {
  const histKeys = new Set(existingHistory.map(h => `${h.id || ''}|${h.filePath || h.url || ''}`));
  const mergedHistory = [...existingHistory];
  let addedHistory = 0;
  for (const item of Array.isArray(backup.history) ? backup.history : []) {
    if (!item || typeof item !== 'object' || (!item.url && !item.filePath)) continue;
    const key = `${item.id || ''}|${item.filePath || item.url || ''}`;
    if (histKeys.has(key)) continue;
    histKeys.add(key);
    mergedHistory.push(item);
    addedHistory++;
  }

  const queueKeys = new Set(existingQueue.map(q => q.id || q.url));
  const mergedQueue = [...existingQueue];
  let addedQueue = 0;
  for (const item of Array.isArray(backup.queue) ? backup.queue : []) {
    if (!item || typeof item !== 'object' || !item.url) continue;
    const key = item.id || item.url;
    if (queueKeys.has(key)) continue;
    queueKeys.add(key);
    mergedQueue.push(item);
    addedQueue++;
  }

  return { history: mergedHistory, queue: mergedQueue, addedHistory, addedQueue };
}
