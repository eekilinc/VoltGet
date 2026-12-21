import { execFile } from 'child_process';
import type { ChildProcess } from 'child_process';

/**
 * Süreci ve tüm alt süreçlerini (process tree — örn. PyInstaller yt-dlp.exe + alt python/ffmpeg süreçleri)
 * güvenli ve kesin şekilde sonlandırır.
 *
 * KRİTİK (Windows): Önce `taskkill.exe /PID <PID> /T /F` çalıştırılıp tamamlanması beklenir;
 * `proc.kill('SIGKILL')` kesinlikle taskkill'den ÖNCE çağrılmaz, aksi halde üst bootloader süreci
 * ölür ve alt yt-dlp/ffmpeg süreçleri yetim (orphan) kalarak arka planda indirmeye devam eder!
 */
export function killProcessTree(proc?: ChildProcess | null): Promise<void> {
  if (!proc) return Promise.resolve();
  const pid = proc.pid;

  const cleanupStreams = () => {
    try {
      proc.stdout?.removeAllListeners('data');
      proc.stderr?.removeAllListeners('data');
      proc.stdout?.destroy();
      proc.stderr?.destroy();
    } catch {}
  };

  if (pid && process.platform === 'win32') {
    return new Promise(resolve => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        try {
          if (proc.exitCode === null && !proc.killed) {
            proc.kill('SIGKILL');
          }
        } catch {}
        cleanupStreams();
        resolve();
      };

      const safetyTimer = setTimeout(done, 3500);
      try {
        execFile(
          'taskkill.exe',
          ['/PID', String(pid), '/T', '/F'],
          { windowsHide: true, timeout: 3000 },
          () => {
            clearTimeout(safetyTimer);
            done();
          }
        );
      } catch {
        clearTimeout(safetyTimer);
        done();
      }
    });
  }

  // POSIX: varsa süreç grubunu (-pid), yoksa doğrudan süreci sonlandır
  if (pid) {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {}
  }
  try {
    proc.kill('SIGKILL');
  } catch {}
  cleanupStreams();
  return Promise.resolve();
}
