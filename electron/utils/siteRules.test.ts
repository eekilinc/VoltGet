import { describe, expect, it } from 'vitest';
import { matchHostPattern, matchSiteRule, parseCustomHeaders } from './siteRules.js';

describe('siteRules', () => {
  it('matches wildcard and exact host patterns', () => {
    expect(matchHostPattern('cdn.example.com', '*.example.com')).toBe(true);
    expect(matchHostPattern('example.com', '*.example.com')).toBe(true);
    expect(matchHostPattern('badexample.com', '*.example.com')).toBe(false);
  });

  it('prefers exact host rule over wildcard rule', () => {
    const rules = [
      { id: '1', pattern: '*.example.com', maxConnections: 4 },
      { id: '2', pattern: 'dl.example.com', maxConnections: 2, userAgent: 'CustomUA' },
    ];
    const matched = matchSiteRule('https://dl.example.com/file.zip', rules);
    expect(matched?.id).toBe('2');
    expect(matched?.userAgent).toBe('CustomUA');

    const fallback = matchSiteRule('https://other.example.com/file.zip', rules);
    expect(fallback?.id).toBe('1');
  });

  it('parses custom HTTP headers safely', () => {
    const headers = parseCustomHeaders('Referer: https://site.test/\nX-Key: 12345\ninvalidline');
    expect(headers).toEqual({
      Referer: 'https://site.test/',
      'X-Key': '12345',
    });
  });
});
