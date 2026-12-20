import { execFile } from 'child_process';

let cachedResult = false;
let cachedAt = 0;

/**
 * Windows'ta ön plandaki pencerenin tam ekran (oyun, film, sunum) olup olmadığını kontrol eder.
 * Masaüstü (Explorer) hariç tam ekran uygulama varsa true döner. 2.5 sn önbelleklidir.
 */
export async function isFullscreenAppActive(): Promise<boolean> {
  if (process.platform !== 'win32') return false;
  if (Date.now() - cachedAt < 2500) return cachedResult;

  const psScript = [
    'Add-Type -TypeDefinition @"',
    'using System; using System.Runtime.InteropServices;',
    'public class VgFsCheck {',
    '  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L; public int T; public int R; public int B; }',
    '  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
    '  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);',
    '  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);',
    '  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int n);',
    '}',
    '"@',
    '$h = [VgFsCheck]::GetForegroundWindow()',
    'if ($h -eq [IntPtr]::Zero) { "0"; exit }',
    '$r = New-Object VgFsCheck+RECT',
    '[void][VgFsCheck]::GetWindowRect($h, [ref]$r)',
    '$pidVal = 0; [void][VgFsCheck]::GetWindowThreadProcessId($h, [ref]$pidVal)',
    '$proc = (Get-Process -Id $pidVal -ErrorAction SilentlyContinue).ProcessName',
    'if ($proc -in @("explorer","SearchHost","ShellExperienceHost","VoltGet","electron")) { "0"; exit }',
    '$sw = [VgFsCheck]::GetSystemMetrics(0); $sh = [VgFsCheck]::GetSystemMetrics(1)',
    '$w = $r.R - $r.L; $ht = $r.B - $r.T',
    'if ($w -ge ($sw - 4) -and $ht -ge ($sh - 4)) { "1" } else { "0" }',
  ].join('\n');

  return new Promise(resolve => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psScript],
      { timeout: 1500, windowsHide: true },
      (err, stdout) => {
        cachedAt = Date.now();
        cachedResult = !err && stdout.trim() === '1';
        resolve(cachedResult);
      }
    );
  });
}
