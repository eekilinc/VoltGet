import { describe, expect, it } from 'vitest';
import { isKnownFileHosterUrl, testDebridAccount, unrestrictDebridLink } from './debrid.js';

describe('debrid service unlockers', () => {
  it('recognizes Turbobit, Rapidgator, 1fichier, Katfile and other file hosters', () => {
    expect(isKnownFileHosterUrl('https://turbobit.net/abc12345.html')).toBe(true);
    expect(isKnownFileHosterUrl('https://www.rapidgator.net/file/xyz/pack.rar.html')).toBe(true);
    expect(isKnownFileHosterUrl('https://1fichier.com/?abcdef')).toBe(true);
    expect(isKnownFileHosterUrl('https://www.youtube.com/watch?v=123')).toBe(false);
  });

  it('unrestricts Real-Debrid and AllDebrid links (including AllDebrid delayed polling)', async () => {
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

    // AllDebrid delayed link flow (typical for Turbobit!)
    let delayedPolls = 0;
    const adFetch = (async (url: string, init?: RequestInit) => {
      const auth = (init?.headers as Record<string, string>)?.Authorization;
      expect(auth).toBe('Bearer ad-token');
      if (url.includes('/v4/link/unlock')) {
        return new Response(
          JSON.stringify({
            status: 'success',
            data: { filename: 'movie.rar', filesize: 999999, host: 'turbobit.net', delayed: 4242 },
          }),
          { status: 200 }
        );
      }
      if (url.includes('/v4/link/delayed') && url.includes('id=4242')) {
        delayedPolls++;
        return new Response(
          JSON.stringify({
            status: 'success',
            data:
              delayedPolls === 1
                ? { status: 1, time_left: 5 }
                : { status: 2, link: 'https://ad-cdn.example/turbobit/movie.rar' },
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;

    const adRes = await unrestrictDebridLink({
      provider: 'alldebrid',
      apiKey: 'ad-token',
      url: 'https://turbobit.net/xyz987.html',
      fetchFn: adFetch,
      pollDelayMs: 5,
    });
    expect(adRes.ok).toBe(true);
    expect(adRes.url).toBe('https://ad-cdn.example/turbobit/movie.rar');
    expect(adRes.filename).toBe('movie.rar');
    expect(delayedPolls).toBe(2);
  });
});
