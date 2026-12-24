import { describe, expect, it } from 'vitest';
import { testDebridAccount, unrestrictDebridLink } from './debrid.js';

describe('debrid service unlockers', () => {
  it('unrestricts Real-Debrid and AllDebrid links cleanly', async () => {
    const rdFetch = (async (url: string) => {
      if (url.includes('/rest/1.0/unrestrict/link')) {
        return new Response(
          JSON.stringify({
            download: 'https://rd-cdn.example/files/archive.7z',
            filename: 'archive.7z',
            filesize: 52428800,
            host: 'rapidgator.net',
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({ username: 'ekrem', type: 'premium', expiration: '2027-01-01T00:00:00Z' }),
        { status: 200 }
      );
    }) as unknown as typeof fetch;

    const testRes = await testDebridAccount({
      provider: 'realdebrid',
      apiKey: 'rd-token',
      fetchFn: rdFetch,
    });
    expect(testRes.ok).toBe(true);
    expect(testRes.username).toBe('ekrem');

    const unlock = await unrestrictDebridLink({
      provider: 'realdebrid',
      apiKey: 'rd-token',
      url: 'https://rapidgator.net/file/123',
      fetchFn: rdFetch,
    });
    expect(unlock.ok).toBe(true);
    expect(unlock.url).toBe('https://rd-cdn.example/files/archive.7z');
    expect(unlock.filename).toBe('archive.7z');

    const adFetch = (async () =>
      new Response(
        JSON.stringify({
          status: 'success',
          data: { link: 'https://ad-cdn.example/movie.mkv', filename: 'movie.mkv', filesize: 1000 },
        }),
        { status: 200 }
      )) as unknown as typeof fetch;

    const adRes = await unrestrictDebridLink({
      provider: 'alldebrid',
      apiKey: 'ad-token',
      url: 'https://1fichier.com/?xyz',
      fetchFn: adFetch,
    });
    expect(adRes.ok).toBe(true);
    expect(adRes.url).toBe('https://ad-cdn.example/movie.mkv');
  });
});
