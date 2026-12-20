import { ChildProcess, spawn } from 'child_process';
import path from 'path';

export function spawnYtDlp(ytdlp: string, args: string[]): ChildProcess {
  try {
    return spawn(ytdlp, args, { shell: false });
  } catch (err) {
    console.error('[VoltGet] spawn failed with primary ytdlp:', ytdlp, err);
    return spawn('yt-dlp', args, { shell: false, windowsHide: true });
  }
}

export function extractDestinationFromOutput(text: string, outDir: string): string {
  const mDest = text.match(
    /\[(?:download|Merger|ExtractAudio)\]\s+(?:Destination:\s+|Merging formats into\s+["']?|)(.+?\.[a-zA-Z0-9]{2,5})(?:["']|\s*$)/m
  );
  if (!mDest?.[1]) return '';
  const cand = mDest[1].trim();
  return path.isAbsolute(cand) ? cand : path.join(outDir, cand);
}

function sanitizeTemplateName(name: string): string {
  return (name || '')
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_')
    .replace(/[.\s]+$/g, '')
    .trim()
    .slice(0, 180);
}

export function buildOutputTemplate(
  opts: { filename?: string; title?: string },
  filenameTemplate: string
): { filename?: string; tmpl: string } {
  let filename = opts.filename ? sanitizeTemplateName(opts.filename) : undefined;
  if (!filename && opts.title && opts.title !== 'Video' && opts.title !== 'Dosya') {
    const cleanTitle = sanitizeTemplateName(opts.title);
    if (cleanTitle) filename = `${cleanTitle}.%(ext)s`;
  }
  return { filename, tmpl: filename || filenameTemplate || '%(title)s.%(ext)s' };
}

export function appendFormatArgs(
  args: string[],
  opts: {
    asAudio?: boolean;
    formatId?: string;
    isAudioOnly?: boolean;
    audioLang?: string;
    container?: 'mp4' | 'mkv' | 'webm';
    subtitleOnly?: boolean;
  }
): void {
  if (opts.subtitleOnly) return;
  const mergeContainer = opts.container || 'mp4';
  const langFilter =
    opts.audioLang && /^[a-zA-Z0-9_-]{2,16}$/.test(opts.audioLang)
      ? `ba[language=${opts.audioLang}]/bestaudio`
      : 'bestaudio';

  if (opts.asAudio) {
    if (opts.audioLang && /^[a-zA-Z0-9_-]{2,16}$/.test(opts.audioLang)) {
      args.push('-f', `ba[language=${opts.audioLang}]/ba/b`);
    }
    args.push('-x', '--audio-format', 'mp3', '--audio-quality', '0');
  } else if (opts.formatId && opts.formatId !== 'best' && opts.formatId !== 'direct') {
    const isAudio = opts.isAudioOnly || opts.formatId.includes('audio');
    if (isAudio) {
      args.push('-f', opts.formatId);
    } else if (opts.formatId.includes('+') || opts.formatId.includes('/')) {
      args.push('-f', opts.formatId);
    } else {
      args.push('-f', `${opts.formatId}+${langFilter}/best`);
    }
    args.push('--merge-output-format', mergeContainer);
  } else {
    args.push(
      '-f',
      opts.audioLang && /^[a-zA-Z0-9_-]{2,16}$/.test(opts.audioLang)
        ? `bv*+ba[language=${opts.audioLang}]/bv*+ba/b`
        : 'bv*+ba/b'
    );
    args.push('--merge-output-format', mergeContainer);
  }
}
