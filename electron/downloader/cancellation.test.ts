import { spawn } from 'child_process';
import { describe, it, expect, vi } from 'vitest';
import {
  scheduleRetry,
  cancelScheduledRetry,
  resetRetryAttempts,
  type RetryPolicy,
} from './retry.ts';
import { killProcessTree } from '../utils/process.ts';

vi.unmock('child_process');

describe('cancellation & retry prevention', () => {
  const testPolicy: RetryPolicy = {
    enabled: true,
    maxRetries: 3,
    baseDelaySec: 1,
  };

  it('cancelScheduledRetry cancels pending retry timer and prevents restart callback', async () => {
    vi.useFakeTimers();
    const restartMock = vi.fn();
    const scheduled = scheduleRetry('job-hls-1', testPolicy, restartMock);
    expect(scheduled).toBe(true);

    // Cancel retry before timer fires
    cancelScheduledRetry('job-hls-1');

    // Advance time past the retry delay
    vi.advanceTimersByTime(5000);

    expect(restartMock).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('resetRetryAttempts also cancels scheduled retry timer', async () => {
    vi.useFakeTimers();
    const restartMock = vi.fn();
    scheduleRetry('job-hls-2', testPolicy, restartMock);

    resetRetryAttempts('job-hls-2');

    vi.advanceTimersByTime(5000);
    expect(restartMock).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('cancelledIds guard prevents restart callback even if timer fires concurrently', () => {
    const cancelledIds = new Set<string>(['job-hls-3']);
    const downloadStarter = vi.fn();

    const restartCallback = () => {
      if (cancelledIds.has('job-hls-3')) return;
      downloadStarter();
    };

    restartCallback();
    expect(downloadStarter).not.toHaveBeenCalled();
  });

  it('killProcessTree handles null, undefined and dead processes gracefully', async () => {
    await expect(killProcessTree(null)).resolves.toBeUndefined();
    await expect(killProcessTree(undefined)).resolves.toBeUndefined();
    await expect(
      killProcessTree({
        pid: 999999999,
        kill: vi.fn(),
      } as any)
    ).resolves.toBeUndefined();
  });

  it('killProcessTree terminates both parent and spawned child processes without orphaning', async () => {
    // PyInstaller yt-dlp.exe gibi üst süreç + alt süreç ağacı simülasyonu
    const childCode = [
      'const { spawn } = require("child_process");',
      'const sub = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", windowsHide: true });',
      'process.stdout.write("CHILD_PID:" + sub.pid + "\\n");',
      'setInterval(() => {}, 1000);',
    ].join(' ');
    const parent = spawn(process.execPath, ['--input-type=commonjs', '-e', childCode], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let childPid = 0;
    try {
      childPid = await new Promise<number>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`timeout waiting for child pid (stderr: ${errBuf})`)),
          8000
        );
        let buf = '';
        let errBuf = '';
        parent.stderr.on('data', (chunk: Buffer) => {
          errBuf += chunk.toString();
        });
        parent.stdout.on('data', (chunk: Buffer) => {
          buf += chunk.toString();
          const m = buf.match(/CHILD_PID:(\d+)/);
          if (m) {
            clearTimeout(timer);
            resolve(Number(m[1]));
          }
        });
      });

      await killProcessTree(parent);
      // Kısa bir süre sonra hem üst hem alt PID'in tamamen öldüğünü doğrula
      await new Promise(r => setTimeout(r, 300));
      const isAlive = (pid: number) => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      };
      expect(isAlive(parent.pid!)).toBe(false);
      expect(isAlive(childPid)).toBe(false);
    } finally {
      await killProcessTree(parent);
      if (childPid > 0) {
        try {
          process.kill(childPid, 'SIGKILL');
        } catch {}
      }
    }
  });
});
