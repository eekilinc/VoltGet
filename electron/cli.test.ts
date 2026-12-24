import { describe, expect, it } from 'vitest';
import { parseCliArgs } from './cli.js';

describe('CLI argument parser', () => {
  it('parses --add, --out, --checksum, --filename flags and positional magnet/torrent args', () => {
    expect(
      parseCliArgs([
        'VoltGet.exe',
        '--add',
        'https://dl.test/app.exe',
        '--out',
        'D:\\Downloads',
        '--checksum',
        'sha256:abcd',
      ])
    ).toEqual({
      url: 'https://dl.test/app.exe',
      outDir: 'D:\\Downloads',
      expectedHash: 'sha256:abcd',
      filename: undefined,
      referer: undefined,
    });

    expect(
      parseCliArgs(['VoltGet.exe', 'magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567'])
        ?.url
    ).toContain('magnet:?xt=');

    expect(parseCliArgs(['VoltGet.exe', 'C:\\tmp\\ubuntu.torrent'])?.url).toBe(
      'C:\\tmp\\ubuntu.torrent'
    );

    expect(parseCliArgs(['VoltGet.exe', '--minimized'])).toBeNull();
  });
});
