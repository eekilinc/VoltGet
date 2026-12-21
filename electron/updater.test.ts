import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  setFeedURL: vi.fn(),
  on: vi.fn(),
  checkForUpdates: vi.fn(),
  quitAndInstall: vi.fn(),
}));

vi.mock('electron-updater', () => ({
  default: {
    autoUpdater: {
      autoDownload: false,
      autoInstallOnAppQuit: false,
      setFeedURL: mocks.setFeedURL,
      on: mocks.on,
      checkForUpdates: mocks.checkForUpdates,
      quitAndInstall: mocks.quitAndInstall,
    },
  },
}));

import { compareVersions, setupAutoUpdater } from './updater.js';

describe('updater', () => {
  it('compares semantic versions with or without v prefix', () => {
    expect(compareVersions('1.4.4', '1.4.3')).toBe(1);
    expect(compareVersions('v1.5.0', '1.4.9')).toBe(1);
    expect(compareVersions('1.4.3', 'v1.4.3')).toBe(0);
    expect(compareVersions('1.4.2', '1.4.3')).toBe(-1);
    expect(compareVersions('2.0.0', '1.99.99')).toBe(1);
  });

  it('configures GitHub release feed URL explicitly during setupAutoUpdater', () => {
    setupAutoUpdater({});
    expect(mocks.setFeedURL).toHaveBeenCalledWith({
      provider: 'github',
      owner: 'eekilinc',
      repo: 'VoltGet',
      releaseType: 'release',
    });
  });
});
