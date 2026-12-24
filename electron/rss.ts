import fs from 'fs';
import path from 'path';

export interface RssFeedRule {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  includeKeywords: string; // virgül ayrılmış veya regex
  excludeKeywords: string;
  intervalMinutes: number;
  outDir?: string;
  lastCheckedAt?: number;
  lastError?: string;
  lastMatchCount?: number;
}

export interface RssEntry {
  guid: string;
  title: string;
  url: string;
  pubDate?: string;
}

function unescapeXml(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .trim();
}

export function parseRssOrAtom(xml: string): RssEntry[] {
  const entries: RssEntry[] = [];
  const seen = new Set<string>();

  // 1. RSS 2.0 <item>...</item>
  for (const m of xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    const block = m[1];
    const title = unescapeXml(block.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '');
    const enclosureUrl = unescapeXml(
      block.match(/<enclosure[^>]+url=["']([^"']+)["']/i)?.[1] || ''
    );
    const link = unescapeXml(block.match(/<link[^>]*>([\s\S]*?)<\/link>/i)?.[1] || '');
    const magnet = block.match(/(magnet:\?xt=urn:btih:[^\s<"']+)/i)?.[1] || '';
    const url = enclosureUrl || magnet || link;
    const guid = unescapeXml(block.match(/<guid[^>]*>([\s\S]*?)<\/guid>/i)?.[1] || '') || url;
    const pubDate = unescapeXml(block.match(/<pubDate[^>]*>([\s\S]*?)<\/pubDate>/i)?.[1] || '');
    if (!url || !/^(https?:\/\/|magnet:\?)/i.test(url) || seen.has(guid)) continue;
    seen.add(guid);
    entries.push({ guid, title: title || url, url, pubDate: pubDate || undefined });
  }

  // 2. Atom <entry>...</entry>
  if (entries.length === 0) {
    for (const m of xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)) {
      const block = m[1];
      const title = unescapeXml(block.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '');
      const encHref = unescapeXml(
        block.match(/<link[^>]+rel=["']enclosure["'][^>]+href=["']([^"']+)["']/i)?.[1] || ''
      );
      const anyHref = unescapeXml(block.match(/<link[^>]+href=["']([^"']+)["']/i)?.[1] || '');
      const url = encHref || anyHref;
      const guid = unescapeXml(block.match(/<id[^>]*>([\s\S]*?)<\/id>/i)?.[1] || '') || url;
      const pubDate = unescapeXml(
        block.match(/<(?:updated|published)[^>]*>([\s\S]*?)<\/(?:updated|published)>/i)?.[1] || ''
      );
      if (!url || !/^(https?:\/\/|magnet:\?)/i.test(url) || seen.has(guid)) continue;
      seen.add(guid);
      entries.push({ guid, title: title || url, url, pubDate: pubDate || undefined });
    }
  }

  return entries;
}

export function matchesRssKeywords(
  title: string,
  includeKeywords: string,
  excludeKeywords: string
): boolean {
  const hay = (title || '').toLowerCase();
  const inc = (includeKeywords || '')
    .split(',')
    .map(s => s.trim().toLowerCase())
    .filter(Boolean);
  const exc = (excludeKeywords || '')
    .split(',')
    .map(s => s.trim().toLowerCase())
    .filter(Boolean);

  if (exc.some(k => hay.includes(k))) return false;
  if (inc.length === 0) return true;
  return inc.some(k => hay.includes(k));
}

interface PersistedRssState {
  feeds: RssFeedRule[];
  seenGuids: string[];
}

export function createRssManager(deps: {
  storageDir: string;
  onEnqueue: (entry: { url: string; title: string; outDir?: string; feedName: string }) => void;
  fetchFn?: typeof fetch;
}) {
  const filePath = path.join(deps.storageDir, 'rss.json');
  const fetchFn = deps.fetchFn || globalThis.fetch;
  let state: PersistedRssState = { feeds: [], seenGuids: [] };
  let timer: NodeJS.Timeout | null = null;

  function load() {
    try {
      if (fs.existsSync(filePath)) {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        state = {
          feeds: Array.isArray(parsed.feeds) ? parsed.feeds : [],
          seenGuids: Array.isArray(parsed.seenGuids) ? parsed.seenGuids.slice(-2000) : [],
        };
      }
    } catch {}
  }

  function save() {
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(
        filePath,
        JSON.stringify({ feeds: state.feeds, seenGuids: state.seenGuids.slice(-2000) }, null, 2)
      );
    } catch {}
  }

  load();

  async function pollFeed(feed: RssFeedRule): Promise<{ matched: number; error?: string }> {
    try {
      const res = await fetchFn(feed.url, {
        headers: { 'User-Agent': 'VoltGet-RSS/1.6' },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const xml = await res.text();
      const items = parseRssOrAtom(xml);
      const seenSet = new Set(state.seenGuids);
      let matched = 0;

      for (const item of items) {
        const key = `${feed.id}:${item.guid}`;
        if (seenSet.has(key)) continue;
        seenSet.add(key);
        state.seenGuids.push(key);
        if (matchesRssKeywords(item.title, feed.includeKeywords, feed.excludeKeywords)) {
          matched++;
          deps.onEnqueue({
            url: item.url,
            title: item.title,
            outDir: feed.outDir || undefined,
            feedName: feed.name,
          });
        }
      }
      feed.lastCheckedAt = Date.now();
      feed.lastError = undefined;
      feed.lastMatchCount = matched;
      save();
      return { matched };
    } catch (e: any) {
      feed.lastCheckedAt = Date.now();
      feed.lastError = String(e?.message || e).slice(0, 200);
      save();
      return { matched: 0, error: feed.lastError };
    }
  }

  async function pollDueFeeds(forceId?: string) {
    const now = Date.now();
    let totalMatched = 0;
    for (const feed of state.feeds) {
      if (forceId && feed.id !== forceId) continue;
      if (!forceId && !feed.enabled) continue;
      const intervalMs = Math.max(5, feed.intervalMinutes || 30) * 60_000;
      if (!forceId && feed.lastCheckedAt && now - feed.lastCheckedAt < intervalMs) continue;
      const r = await pollFeed(feed);
      totalMatched += r.matched;
    }
    return { feeds: state.feeds, totalMatched };
  }

  return {
    getFeeds: () => state.feeds,
    saveFeeds: (feeds: RssFeedRule[]) => {
      state.feeds = Array.isArray(feeds) ? feeds : [];
      save();
      return state.feeds;
    },
    pollNow: (feedId?: string) => pollDueFeeds(feedId),
    start: () => {
      if (timer) return;
      timer = setInterval(() => {
        void pollDueFeeds();
      }, 60_000);
      timer.unref?.();
    },
    stop: () => {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    },
  };
}
