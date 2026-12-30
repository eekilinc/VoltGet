import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildChromiumOrigins,
  DEFAULT_CHROMIUM_EXTENSION_ID,
  detectInstalledBrowsers,
  getNativeHostStatus,
  registerNativeMessagingHost,
} from './extensionInstaller.js';

const tmpDirs: string[] = [];

afterEach(() => {
  for (const d of tmpDirs.splice(0)) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {}
  }
});

describe('extensionInstaller', () => {
  it('detects installed Windows browsers from candidate paths', () => {
    const existing = new Set([
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files\\Mozilla Firefox\\firefox.exe',
    ]);
    const browsers = detectInstalledBrowsers(
      {
        ProgramFiles: 'C:\\Program Files',
        'ProgramFiles(x86)': 'C:\\Program Files (x86)',
        LOCALAPPDATA: 'C:\\Users\\Test\\AppData\\Local',
      },
      p => existing.has(p)
    );
    expect(browsers.map(b => b.id)).toEqual(['chrome', 'firefox']);
    expect(browsers[0].extensionsUrl).toBe('chrome://extensions');
    expect(browsers[1].engine).toBe('firefox');
  });

  it('validates chromium extension IDs into chrome-extension origins', () => {
    const validId = 'a'.repeat(32);
    expect(buildChromiumOrigins([validId, 'invalid-id', ' '])).toEqual([
      `chrome-extension://${validId}/`,
    ]);
  });

  it('writes native messaging manifests, token file, and registers keys', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voltget-nm-test-'));
    tmpDirs.push(dir);
    const runner = vi.fn(() => true);
    const validId = 'b'.repeat(32);
    const token = 'f'.repeat(64);

    const res = registerNativeMessagingHost(
      {
        userDataDir: dir,
        appExePath: 'C:\\VoltGet\\VoltGet.exe',
        nmHostJsPath: 'C:\\VoltGet\\dist\\electron\\nm_host.js',
        token,
        chromiumExtensionIds: [validId],
      },
      runner
    );

    expect(res.success).toBe(true);
    expect(res.registeredBrowsers).toEqual([
      'Firefox',
      'Chrome',
      'Edge',
      'Brave',
      'Opera',
      'Opera GX',
      'Vivaldi',
      'Chromium',
    ]);
    expect(runner).toHaveBeenCalledTimes(8);

    const status = getNativeHostStatus(dir);
    expect(status.installed).toBe(true);
    expect(status.chromiumOriginsCount).toBe(2);
    expect(status.defaultExtensionId).toBe(DEFAULT_CHROMIUM_EXTENSION_ID);

    const savedToken = fs.readFileSync(
      path.join(dir, 'native-messaging', 'nm-pairing.token'),
      'utf8'
    );
    expect(savedToken).toBe(token);
  });

  it('registers all Chromium browsers automatically using the fixed default extension ID when no custom ID is provided', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voltget-nm-default-'));
    tmpDirs.push(dir);
    const runner = vi.fn(() => true);
    const res = registerNativeMessagingHost(
      {
        userDataDir: dir,
        appExePath: 'C:\\VoltGet\\VoltGet.exe',
        nmHostJsPath: 'C:\\VoltGet\\dist\\electron\\nm_host.js',
        token: 'a'.repeat(64),
      },
      runner
    );
    expect(res.success).toBe(true);
    expect(res.registeredBrowsers).toContain('Chrome');
    expect(res.registeredBrowsers).toContain('Edge');
    expect(res.registeredBrowsers).toContain('Opera');
    expect(res.registeredBrowsers).toContain('Vivaldi');
    const chromeManifest = JSON.parse(
      fs.readFileSync(path.join(dir, 'native-messaging', 'com.voltget.nm.chrome.json'), 'utf8')
    );
    expect(chromeManifest.allowed_origins).toEqual([
      `chrome-extension://${DEFAULT_CHROMIUM_EXTENSION_ID}/`,
    ]);
  });
});
