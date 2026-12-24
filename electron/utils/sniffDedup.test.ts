import { describe, expect, it } from 'vitest';
import { canonicalMediaKey, mergeSniffItem, type DedupableSniffItem } from './sniffDedup.js';

describe('canonical media sniffer deduplication', () => {
  it('collapses rotating ?verify= / ?token= signed HLS URLs and sub-variants into one key', () => {
    const page = 'https://www.hdfilmcehennemi.is/evil-dead-burn-13/';
    const k1 = canonicalMediaKey(
      'https://fastplay.mom/manifests/Mu4wCENMkFG3/master.txt?verify=111-aaa',
      page,
      'm3u8'
    );
    const k2 = canonicalMediaKey(
      'https://fastplay.mom/manifests/Mu4wCENMkFG3/master.txt?verify=222-bbb',
      page,
      'm3u8'
    );
    const k3 = canonicalMediaKey(
      'https://fastplay.mom/manifests/Mu4wCENMkFG3/1080p/index.m3u8?verify=222-bbb',
      page,
      'm3u8'
    );
    expect(k1).toBe(k2);
    expect(k1).toBe(k3);
  });

  it('collapses YouTube watch URLs with different timestamps and googlevideo chunks', () => {
    const a = canonicalMediaKey('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=12s');
    const b = canonicalMediaKey('https://youtu.be/dQw4w9WgXcQ?si=xyz');
    expect(a).toBe('yt:dQw4w9WgXcQ');
    expect(b).toBe('yt:dQw4w9WgXcQ');
  });

  it('upgrades sub-variant to master in-place and refuses downgrading master to sub-variant', () => {
    const page = 'https://site.test/watch/1';
    const r1 = mergeSniffItem<DedupableSniffItem>([], {
      url: 'https://cdn.test/hls/abc/720p/index.m3u8?token=1',
      type: 'm3u8',
      pageUrl: page,
    });
    expect(r1.items).toHaveLength(1);
    expect(r1.isNew).toBe(true);

    // Master arrives -> upgrades existing row instead of duplicating
    const r2 = mergeSniffItem(r1.items, {
      url: 'https://cdn.test/hls/abc/master.m3u8?token=2',
      type: 'm3u8',
      pageUrl: page,
      referer: 'https://player.test/',
    });
    expect(r2.items).toHaveLength(1);
    expect(r2.upgraded).toBe(true);
    expect(r2.items[0].url).toContain('master.m3u8?token=2');
    expect(r2.items[0].hits).toBe(2);

    // Another sub-variant (audio track) arrives -> does NOT overwrite master or add row!
    const r3 = mergeSniffItem(r2.items, {
      url: 'https://cdn.test/hls/abc/tracks-a1/index.m3u8?token=3',
      type: 'm3u8',
      pageUrl: page,
    });
    expect(r3.items).toHaveLength(1);
    expect(r3.items[0].url).toContain('master.m3u8?token=2');
    expect(r3.items[0].hits).toBe(3);

    // Refreshed master with newer token -> updates token in-place, still 1 row!
    const r4 = mergeSniffItem(r3.items, {
      url: 'https://cdn.test/hls/abc/master.m3u8?token=4',
      type: 'm3u8',
      pageUrl: page,
    });
    expect(r4.items).toHaveLength(1);
    expect(r4.items[0].url).toContain('master.m3u8?token=4');
  });
});
