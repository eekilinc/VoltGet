export interface CliDownloadCommand {
  url: string;
  outDir?: string;
  filename?: string;
  expectedHash?: string;
  referer?: string;
}

/**
 * Komut satırı argümanlarından (ilk açılış veya `second-instance`) indirme isteği çıkarır.
 * Desteklenen biçimler:
 *   VoltGet.exe --add "https://..." --out "D:\Downloads" --checksum "sha256:..."
 *   VoltGet.exe "https://example.com/file.zip"
 *   VoltGet.exe "magnet:?xt=urn:btih:..."
 *   VoltGet.exe "C:\path\to\movie.torrent"
 */
export function parseCliArgs(argv: string[]): CliDownloadCommand | null {
  const args = (argv || []).slice(1).filter(Boolean);
  let url = '';
  let outDir: string | undefined;
  let filename: string | undefined;
  let expectedHash: string | undefined;
  let referer: string | undefined;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const next = args[i + 1];
    if ((a === '--add' || a === '-u' || a === '--url') && next) {
      url = next;
      i++;
    } else if ((a === '--out' || a === '-d' || a === '--dir') && next) {
      outDir = next;
      i++;
    } else if ((a === '--filename' || a === '-o') && next) {
      filename = next;
      i++;
    } else if ((a === '--checksum' || a === '--hash') && next) {
      expectedHash = next;
      i++;
    } else if (a === '--referer' && next) {
      referer = next;
      i++;
    } else if (
      !a.startsWith('-') &&
      !url &&
      (/^(https?:\/\/|magnet:\?)/i.test(a) || /\.torrent$/i.test(a))
    ) {
      url = a;
    }
  }

  if (!url) return null;
  return { url, outDir, filename, expectedHash, referer };
}
