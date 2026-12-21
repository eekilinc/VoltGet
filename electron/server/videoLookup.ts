import type { AnalyzeInfo } from '../analyze.js';

export interface CompactVideoChoice {
  id: string;
  label: string;
  ext: string;
  height: number;
  fps: number;
  filesize: number;
  tbr: number;
  isAudioOnly?: boolean;
  hasAudio?: boolean;
  language?: string;
  note?: string;
}

export interface VideoLookupResponse {
  ok: true;
  url: string;
  title: string;
  duration: number;
  thumbnail: string;
  isLive: boolean;
  extractor: string;
  video: CompactVideoChoice[];
  videoOnly: CompactVideoChoice[];
  audio: CompactVideoChoice[];
  subtitles: Array<{ lang: string; name: string; auto?: boolean }>;
  audioLanguages: Array<{ lang: string; label: string; formatId: string }>;
  bestLabel: string;
  cached?: boolean;
}

export function buildCompactLookupResponse(url: string, info: AnalyzeInfo): VideoLookupResponse {
  const seenHeights = new Map<string, CompactVideoChoice>();
  const videoList = Array.isArray(info.videoFormats) ? info.videoFormats : [];

  for (const f of videoList) {
    const h = Number(f.height || 0);
    const fps = Number(f.fps || 0);
    const key = h > 0 ? `${h}_${fps >= 50 ? '60' : '30'}` : String(f.id);
    const existing = seenHeights.get(key);
    // Prefer MP4/H264 or higher bitrate or known filesize for same height bucket
    const score = (x: any) =>
      (x.ext === 'mp4' ? 4 : 0) +
      (x.hasAudio ? 2 : 0) +
      (x.filesize > 0 ? 1 : 0) +
      Math.min(1, (x.tbr || 0) / 10000);
    if (!existing || score(f) > score(existing)) {
      const fpsTag = fps >= 50 ? `${Math.round(fps)}fps` : '';
      const label =
        h > 0
          ? `${h}p${fpsTag ? ' ' + fpsTag : ''}`
          : String(f.resolution || f.note || 'En İyi Kalite');
      seenHeights.set(key, {
        id: String(f.id || 'best'),
        label,
        ext: String(f.ext || 'mp4'),
        height: h,
        fps,
        filesize: Number(f.filesize || 0),
        tbr: Number(f.tbr || 0),
        hasAudio: Boolean(f.hasAudio),
        note: String(f.note || ''),
      });
    }
  }

  const video = [...seenHeights.values()]
    .sort((a, b) => b.height - a.height || b.fps - a.fps || b.tbr - a.tbr)
    .slice(0, 10);

  if (video.length === 0) {
    video.push({
      id: 'best',
      label: 'En İyi Kalite',
      ext: 'mp4',
      height: 1080,
      fps: 0,
      filesize: 0,
      tbr: 0,
      hasAudio: true,
      note: 'Otomatik',
    });
  }

  const audioRaw = Array.isArray(info.audioFormats) ? info.audioFormats : [];
  const audio: CompactVideoChoice[] = [];
  const seenAudio = new Set<string>();
  for (const f of audioRaw) {
    const k = `${f.ext || 'm4a'}_${Math.round((f.tbr || 0) / 32)}_${f.language || ''}`;
    if (seenAudio.has(k)) continue;
    seenAudio.add(k);
    const kbps = f.tbr ? `${Math.round(f.tbr)} kbps` : '';
    const langTag = f.language ? ` [${String(f.language).toUpperCase()}]` : '';
    audio.push({
      id: String(f.id || 'bestaudio/best'),
      label: `${String(f.ext || 'm4a').toUpperCase()}${kbps ? ' • ' + kbps : ''}${langTag}`,
      ext: String(f.ext || 'm4a'),
      height: 0,
      fps: 0,
      filesize: Number(f.filesize || 0),
      tbr: Number(f.tbr || 0),
      isAudioOnly: true,
      language: f.language || undefined,
      note: String(f.note || 'Ses'),
    });
    if (audio.length >= 6) break;
  }
  if (audio.length === 0) {
    audio.push({
      id: 'bestaudio/best',
      label: 'MP3 • En İyi Ses',
      ext: 'mp3',
      height: 0,
      fps: 0,
      filesize: 0,
      tbr: 0,
      isAudioOnly: true,
      note: 'MP3 Dönüştürme',
    });
  }

  const bestLabel = video[0]?.height ? `${video[0].height}p` : video[0]?.label || 'İndir';
  const videoOnlyRaw = Array.isArray(info.videoOnlyFormats) ? info.videoOnlyFormats : [];
  const seenSilent = new Set<string>();
  const videoOnly: CompactVideoChoice[] = [];
  for (const f of videoOnlyRaw) {
    const h = Number(f.height || 0);
    const fps = Number(f.fps || 0);
    const k = `${h}_${fps >= 50 ? '60' : '30'}_${f.ext || 'mp4'}`;
    if (seenSilent.has(k)) continue;
    seenSilent.add(k);
    const fpsTag = fps >= 50 ? `${Math.round(fps)}fps` : '';
    videoOnly.push({
      id: String(f.id || 'bestvideo'),
      label: h > 0 ? `${h}p${fpsTag ? ' ' + fpsTag : ''} (Sessiz)` : 'Sessiz Video',
      ext: String(f.ext || 'mp4'),
      height: h,
      fps,
      filesize: Number(f.filesize || 0),
      tbr: Number(f.tbr || 0),
      hasAudio: false,
      note: 'Sadece görüntü',
    });
    if (videoOnly.length >= 8) break;
  }

  return {
    ok: true,
    url,
    title: info.title || 'Video',
    duration: Number(info.duration || 0),
    thumbnail: info.thumbnail || '',
    isLive: Boolean(info.isLive),
    extractor: info.extractor || '',
    video,
    videoOnly,
    audio,
    subtitles: Array.isArray(info.subtitles) ? info.subtitles.slice(0, 20) : [],
    audioLanguages: Array.isArray(info.audioLanguages) ? info.audioLanguages.slice(0, 15) : [],
    bestLabel,
  };
}

export function createVideoLookupService(deps: {
  analyzeUrl: (url: string) => Promise<AnalyzeInfo>;
  ttlMs?: number;
}) {
  const ttlMs = deps.ttlMs ?? 180_000; // 3 dakika önbellek
  const cache = new Map<string, { at: number; data: VideoLookupResponse }>();
  const inflight = new Map<string, Promise<VideoLookupResponse>>();

  async function lookup(url: string): Promise<VideoLookupResponse> {
    const key = url.trim();
    const cached = cache.get(key);
    if (cached && Date.now() - cached.at < ttlMs) {
      return { ...cached.data, cached: true };
    }
    const existing = inflight.get(key);
    if (existing) return existing;

    const promise = deps
      .analyzeUrl(key)
      .then(info => {
        const res = buildCompactLookupResponse(key, info);
        cache.set(key, { at: Date.now(), data: res });
        if (cache.size > 80) {
          const oldest = cache.keys().next().value;
          if (oldest) cache.delete(oldest);
        }
        return res;
      })
      .finally(() => {
        inflight.delete(key);
      });

    inflight.set(key, promise);
    return promise;
  }

  function clear() {
    cache.clear();
    inflight.clear();
  }

  return { lookup, clear };
}
