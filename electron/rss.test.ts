import { afterEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRssManager, matchesRssKeywords, parseRssOrAtom } from './rss.js';

const tmpDirs: string[] = [];
afterEach(() => {
  tmpDirs.splice(0).forEach(d => fs.rmSync(d, { recursive: true, force: true }));
});

describe('RSS / Atom feed parser and manager', () => {
  it('parses RSS 2.0 enclosures and Atom entries cleanly', () => {
    const rssXml = `<?xml version="1.0"?><rss><channel>
      <item>
        <title><![CDATA[Ubuntu 26.04 LTS x64 ISO]]></title>
        <enclosure url="https://releases.ubuntu.com/26.04/ubuntu.iso" type="application/octet-stream"/>
        <guid>ubuntu-2604</guid>
      </item>
      <item>
        <title>Sample Show S01E05 1080p</title>
        <link>magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567</link>
      </item>
    </channel></rss>`;
    const items = parseRssOrAtom(rssXml);
    expect(items).toHaveLength(2);
    expect(items[0].title).toBe('Ubuntu 26.04 LTS x64 ISO');
    expect(items[0].url).toBe('https://releases.ubuntu.com/26.04/ubuntu.iso');
    expect(items[1].url).toContain('magnet:?xt=');

    expect(matchesRssKeywords('Ubuntu 26.04 LTS x64', 'ubuntu, 1080p', 'arm64')).toBe(true);
    expect(matchesRssKeywords('Ubuntu 26.04 ARM64', 'ubuntu', 'arm64')).toBe(false);
  });

  it('deduplicates seen GUIDs across consecutive polls', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vg-rss-'));
    tmpDirs.push(dir);
    const enqueued: string[] = [];
    const mgr = createRssManager({
      storageDir: dir,
      onEnqueue: e => enqueued.push(e.url),
      fetchFn: (async () =>
        new Response(
          `<rss><channel><item><title>Release 1080p</title><link>https://dl.test/ep1.mp4</link><guid>g1</guid></item></channel></rss>`,
          { status: 200 }
        )) as unknown as typeof fetch,
    });
    mgr.saveFeeds([
      {
        id: 'f1',
        name: 'Test Feed',
        url: 'https://feed.test/rss.xml',
        enabled: true,
        includeKeywords: '1080p',
        excludeKeywords: 'cam',
        intervalMinutes: 15,
      },
    ]);
    await mgr.pollNow('f1');
    await mgr.pollNow('f1');
    expect(enqueued).toEqual(['https://dl.test/ep1.mp4']);
  });
});
