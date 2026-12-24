import { describe, expect, it } from 'vitest';
import { buildListBackupPayload, mergeListBackup, parseIdmOrTextList } from './listBackup.js';

describe('IDM .ef2 import & full list backup', () => {
  it('parses IDM .ef2 blocks preserving URL, referer, cookie, and User-Agent', () => {
    const ef2 = `<
https://cdn.example.com/setup.exe
referer: https://example.com/downloads
cookie: session=abc; theme=dark
User-Agent: Mozilla/5.0 Chrome/134
>
<
https://cdn.example.com/archive.zip
referer: https://example.com/files
>
`;
    const parsed = parseIdmOrTextList(ef2);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toEqual({
      url: 'https://cdn.example.com/setup.exe',
      referer: 'https://example.com/downloads',
      cookie: 'session=abc; theme=dark',
      userAgent: 'Mozilla/5.0 Chrome/134',
    });
    expect(parsed[1].url).toBe('https://cdn.example.com/archive.zip');
  });

  it('parses plain text URL lists and deduplicates', () => {
    const txt = 'https://a.test/1.zip\n# comment\nhttps://a.test/1.zip\nhttps://b.test/2.iso\n';
    expect(parseIdmOrTextList(txt).map(x => x.url)).toEqual([
      'https://a.test/1.zip',
      'https://b.test/2.iso',
    ]);
  });

  it('builds backup without secrets and merges without duplicating existing entries', () => {
    const backup = buildListBackupPayload({
      appVersion: '1.6.0',
      history: [{ id: 'h1', url: 'https://a.test/1.zip', filePath: 'C:\\1.zip' }],
      queue: [{ id: 'q1', url: 'https://b.test/2.zip', cookie: 'secret=1' }],
    });
    expect(backup.queue[0].cookie).toBeUndefined();

    const merged = mergeListBackup(
      backup,
      [{ id: 'h1', url: 'https://a.test/1.zip', filePath: 'C:\\1.zip' }],
      []
    );
    expect(merged.addedHistory).toBe(0);
    expect(merged.addedQueue).toBe(1);
    expect(merged.queue).toHaveLength(1);
  });
});
