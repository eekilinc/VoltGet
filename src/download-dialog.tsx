import { useEffect, useMemo, useRef, useState } from 'react';
import ReactDOM from 'react-dom/client';
import { useEventCallback } from './hooks/useEventCallback';
import './index.css';
import { applyTheme, type AccentColor, type ThemeMode } from './theme';
import { dragRegion, noDragRegion } from './utils/electron-css';
import { normalizeToMasterPlaylist } from './utils/playlist';
import { formatBytes } from './utils/speed';

export type SiteProfile = 'hls' | 'youtube' | 'social' | 'file' | 'audio';
type DialogPhase = 'setup' | 'progress' | 'done';

const ARCHIVE_RE = /\.(zip|rar|7z|tar|gz|tgz|bz2|xz)$/i;

function extractDomain(u: string): string {
  try {
    const p = new URL(u);
    return p.hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}

function formatDurationSec(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function parseSpeedToKB(speedStr?: string): number {
  const raw = (speedStr || '').trim();
  if (!raw) return 0;
  const m = raw.match(/([\d.,]+)\s*(b|kb|kib|mb|mib|gb|gib)?/i);
  if (!m) return 0;
  const val = parseFloat(m[1].replace(',', '.'));
  if (!Number.isFinite(val)) return 0;
  const unit = (m[2] || 'kb').toLowerCase();
  if (unit.startsWith('g')) return val * 1024 * 1024;
  if (unit.startsWith('m')) return val * 1024;
  if (unit === 'b') return val / 1024;
  return val;
}

function formatSpeedKB(kb: number): string {
  if (!kb || kb <= 0) return '—';
  if (kb >= 1024) return `${(kb / 1024).toFixed(1)} MB/s`;
  return `${Math.round(kb)} KB/s`;
}

function detectSiteProfile(url: string, pageUrl?: string, filename?: string): SiteProfile {
  const combined = `${url || ''} ${pageUrl || ''} ${filename || ''}`.toLowerCase();
  if (
    /\.(zip|rar|7z|gz|tar|iso|exe|msi|apk|dmg|pdf|doc|docx|xls|xlsx|ppt|pptx|epub|torrent)($|\?)/i.test(
      combined
    )
  ) {
    return 'file';
  }
  if (
    /\.(mp3|wav|flac|m4a|aac|ogg)($|\?)/i.test(combined) ||
    combined.includes('soundcloud.com') ||
    combined.includes('spotify.com') ||
    combined.includes('bandcamp.com')
  ) {
    return 'audio';
  }
  if (/youtube\.com|youtu\.be/i.test(combined)) {
    return 'youtube';
  }
  if (
    /tiktok\.com|twitter\.com|x\.com|instagram\.com|facebook\.com|reddit\.com|vimeo\.com|dailymotion\.com|twitch\.tv/i.test(
      combined
    )
  ) {
    return 'social';
  }
  return 'hls';
}

function extractCleanTitle(d: any): string {
  if (
    d?.title &&
    d.title !== 'Video' &&
    d.title !== 'Dosya' &&
    d.title !== 'İndiriliyor...' &&
    d.title.length > 2
  ) {
    return d.title;
  }
  const urlToParse = d?.pageUrl || d?.url || '';
  try {
    const u = new URL(urlToParse);
    const segments = u.pathname.split('/').filter(Boolean);
    const lastSeg = segments.pop() || '';
    const clean = decodeURIComponent(lastSeg)
      .replace(/\.(htm|html|php|mp4|m3u8|txt)$/i, '')
      .replace(/[-_]+/g, ' ')
      .trim();
    if (
      clean &&
      clean.length > 3 &&
      !/^(master|video|playlist|sublist|index|watch)$/i.test(clean)
    ) {
      return clean.charAt(0).toUpperCase() + clean.slice(1);
    }
    if (segments.length > 0) {
      const prevSeg = decodeURIComponent(segments.pop() || '')
        .replace(/[-_]+/g, ' ')
        .trim();
      if (prevSeg && prevSeg.length > 3 && !/^(izle|video|watch|embed)$/i.test(prevSeg)) {
        return prevSeg.charAt(0).toUpperCase() + prevSeg.slice(1);
      }
    }
  } catch {}
  return d?.filename ? d.filename.replace(/\.[a-z0-9]+$/i, '') : 'Medya_Indirme';
}

function DialogApp() {
  const [phase, setPhase] = useState<DialogPhase>('setup');
  const phaseRef = useRef<DialogPhase>('setup');
  const activeRequestKeyRef = useRef<string>('');
  const [data, setData] = useState<any>(null);
  const [siteProfile, setSiteProfile] = useState<SiteProfile>('hls');
  const [videoFormats, setVideoFormats] = useState<any[]>([]);
  const [availableHeights, setAvailableHeights] = useState<number[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [outDir, setOutDir] = useState<string>('');
  const [diskSpace, setDiskSpace] = useState<{ free: string; total: string } | null>(null);
  const [selectedFormat, setSelectedFormat] = useState<string>('best');
  const [isAudioMode, setIsAudioMode] = useState<boolean>(false);
  const [customTitle, setCustomTitle] = useState<string>('');
  const [starting, setStarting] = useState<boolean>(false);
  const startingRef = useRef(false);
  const [speedLimitKB, setSpeedLimitKB] = useState<number>(0);
  const [trackInDialog, setTrackInDialog] = useState<boolean>(true);
  const [dontAskAgain, setDontAskAgain] = useState<boolean>(false);
  const [copiedUrl, setCopiedUrl] = useState<boolean>(false);

  // Gelişmiş video seçenekleri
  const [showVideoExtras, setShowVideoExtras] = useState<boolean>(false);
  const [clipStart, setClipStart] = useState<string>('');
  const [clipEnd, setClipEnd] = useState<string>('');
  const [subtitleLang, setSubtitleLang] = useState<string>('none');
  const [embedSubtitles, setEmbedSubtitles] = useState<boolean>(true);
  const [subtitleOnly, setSubtitleOnly] = useState<boolean>(false);
  const [audioLang, setAudioLang] = useState<string>('');
  const [container, setContainer] = useState<'mp4' | 'mkv' | 'webm'>('mp4');
  const [embedThumbnail, setEmbedThumbnail] = useState<boolean>(false);
  const [subtitlesList, setSubtitlesList] = useState<
    Array<{ lang: string; name: string; auto?: boolean }>
  >([]);
  const [audioLanguages, setAudioLanguages] = useState<Array<{ lang: string; label: string }>>([]);

  // Canlı ilerleme ve tamamlandı durumu
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const activeJobIdRef = useRef<string | null>(null);
  const [activeJobOpts, setActiveJobOpts] = useState<any>(null);
  const [progressState, setProgressState] = useState<{
    percent: number;
    speed: string;
    eta: string;
    total: string;
    status: 'downloading' | 'paused' | 'queued' | 'error';
    log: string;
    error: string;
  }>({
    percent: 0,
    speed: '',
    eta: '',
    total: '',
    status: 'downloading',
    log: 'Bağlantı kuruluyor...',
    error: '',
  });
  const startedAtRef = useRef<number>(0);
  const [elapsedSec, setElapsedSec] = useState<number>(0);
  const [speedHistory, setSpeedHistory] = useState<number[]>([]);
  const [peakSpeedKB, setPeakSpeedKB] = useState<number>(0);
  const [liveSpeedLimitKB, setLiveSpeedLimitKB] = useState<number>(0);

  // Tamamlandı ekranı durumu
  const [doneInfo, setDoneInfo] = useState<{
    filePath: string;
    fileName: string;
    size: number;
    elapsedSec: number;
    avgSpeedBytesPerSec: number;
  } | null>(null);
  const [copiedPath, setCopiedPath] = useState(false);
  const [hashState, setHashState] = useState<{ loading: boolean; value: string; error: string }>({
    loading: false,
    value: '',
    error: '',
  });
  const [extractState, setExtractState] = useState<{
    loading: boolean;
    message: string;
    ok?: boolean;
  }>({ loading: false, message: '' });

  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  // Tema senkronizasyonu
  useEffect(() => {
    window.api
      ?.getConfig?.()
      .then((cfg: any) => {
        if (cfg) {
          applyTheme(
            (cfg.theme as ThemeMode) || 'dark',
            (cfg.accentColor as AccentColor) || 'blue'
          );
          if (typeof cfg.showProgressDialog === 'boolean') {
            setTrackInDialog(cfg.showProgressDialog);
          }
        }
      })
      .catch(() => {
        applyTheme('dark', 'blue');
      });

    const offCfg = window.api?.onConfigChanged?.((cfg: any) => {
      if (cfg) {
        applyTheme((cfg.theme as ThemeMode) || 'dark', (cfg.accentColor as AccentColor) || 'blue');
      }
    });
    return () => {
      if (typeof offCfg === 'function') offCfg();
    };
  }, []);

  // Canlı geçen süre sayacı (progress fazında)
  useEffect(() => {
    if (phase !== 'progress' || progressState.status !== 'downloading') return;
    const iv = setInterval(() => {
      if (startedAtRef.current > 0) {
        setElapsedSec(Math.max(1, Math.floor((Date.now() - startedAtRef.current) / 1000)));
      }
    }, 1000);
    return () => clearInterval(iv);
  }, [phase, progressState.status]);

  // Canlı indirme olaylarını dinle
  useEffect(() => {
    if (!window.api) return;
    const cleanups = [
      window.api.onProgress?.(p => {
        if (!activeJobIdRef.current || p.id !== activeJobIdRef.current) return;
        const spdKB = parseSpeedToKB(p.speed);
        if (spdKB > 0) {
          setSpeedHistory(prev => [...prev.slice(-31), spdKB]);
          setPeakSpeedKB(prev => Math.max(prev, spdKB));
        }
        setProgressState(prev => ({
          ...prev,
          status: 'downloading',
          percent: Math.min(100, Math.max(0, Number(p.percent) || 0)),
          speed: p.speed || prev.speed,
          eta: p.eta || prev.eta,
          total: p.total || prev.total,
          log: p.raw || prev.log,
          error: '',
        }));
      }),
      window.api.onLog?.(l => {
        if (!activeJobIdRef.current || l.id !== activeJobIdRef.current) return;
        setProgressState(prev => ({ ...prev, log: l.text || prev.log }));
      }),
      window.api.onPaused?.(p => {
        if (!activeJobIdRef.current || p.id !== activeJobIdRef.current) return;
        setProgressState(prev => ({ ...prev, status: 'paused', speed: '—', eta: '—' }));
      }),
      window.api.onError?.(e => {
        if (!activeJobIdRef.current || e.id !== activeJobIdRef.current) return;
        setProgressState(prev => ({
          ...prev,
          status: 'error',
          error: e.error || 'İndirme sırasında hata oluştu',
        }));
      }),
      window.api.onCanceled?.(c => {
        if (!activeJobIdRef.current || c.id !== activeJobIdRef.current) return;
        activeJobIdRef.current = null;
        setActiveJobId(null);
        window.api?.closeDialog?.();
      }),
      window.api.onDone?.(d => {
        if (!activeJobIdRef.current || d.id !== activeJobIdRef.current) return;
        if (d.code === 0) {
          const secs = Math.max(
            1,
            startedAtRef.current ? Math.round((Date.now() - startedAtRef.current) / 1000) : 1
          );
          const size = Number(d.size || 0);
          const filePath = d.filePath || d.outDir || '';
          const fileName =
            d.fileName || (filePath ? filePath.split(/[\\/]/).pop() : '') || customTitle || 'Dosya';
          setDoneInfo({
            filePath,
            fileName,
            size,
            elapsedSec: secs,
            avgSpeedBytesPerSec: size > 0 ? Math.round(size / secs) : 0,
          });
          setPhase('done');
        } else {
          setProgressState(prev => ({
            ...prev,
            status: 'error',
            error: prev.error || `İndirme tamamlanamadı (kod ${d.code})`,
          }));
        }
      }),
    ];
    return () => {
      cleanups.forEach(fn => {
        if (typeof fn === 'function') fn();
      });
    };
  }, [customTitle]);

  const processParsedFormats = (
    allFormats: any[],
    vFormats?: any[],
    preferredFormatId?: string
  ) => {
    const validVideo = (
      vFormats || allFormats.filter((f: any) => !f.isAudioOnly && f.height)
    ).filter((f: any) => f.height && f.height > 0);
    setVideoFormats(validVideo);
    const heights = Array.from(new Set(validVideo.map((f: any) => f.height as number))).sort(
      (a: number, b: number) => b - a
    );
    setAvailableHeights(heights);
    if (preferredFormatId && validVideo.some((f: any) => f.id === preferredFormatId)) {
      setSelectedFormat(preferredFormatId);
    } else if (preferredFormatId && preferredFormatId !== 'best') {
      setSelectedFormat(preferredFormatId);
    } else if (validVideo.length > 0) {
      setSelectedFormat(validVideo[0].id);
    } else {
      setSelectedFormat('best');
    }
  };

  const applyData = (d: any) => {
    if (!d) return;
    const rawUrl = normalizeToMasterPlaylist(d.url || '');
    const pageUrl = d.pageUrl || rawUrl;
    const incomingKey = String(d.sniffId || rawUrl || pageUrl);
    const isSameRequest = Boolean(incomingKey && incomingKey === activeRequestKeyRef.current);

    // İndirme zaten başlatıldıysa (progress/done fazı) aynı URL için geç gelen analiz/pencere olaylarını yoksay!
    if (isSameRequest && (phaseRef.current !== 'setup' || startingRef.current)) {
      return;
    }

    // Aynı istek için arka plandan sadece format/analiz zenginleştirmesi geldiyse kullanıcının düzenlediği dosya adını/klasörü sıfırlama!
    if (isSameRequest && phaseRef.current === 'setup') {
      const preferredFmt = d.selectedFormatId || d.formatId || '';
      if (d.formats && Array.isArray(d.formats) && d.formats.length > 0) {
        processParsedFormats(d.formats, d.videoFormats, preferredFmt);
      }
      if (Array.isArray(d.subtitles) && d.subtitles.length > 0) setSubtitlesList(d.subtitles);
      if (Array.isArray(d.audioLanguages) && d.audioLanguages.length > 0) {
        setAudioLanguages(d.audioLanguages);
      }
      if (d.thumbnail) {
        setData((prev: any) => (prev ? { ...prev, thumbnail: d.thumbnail } : prev));
      }
      if (d.loading === false) setLoading(false);
      return;
    }

    // Yeni bir indirme talebi geldi — kurulum fazına temiz geçiş yap
    activeRequestKeyRef.current = incomingKey;
    phaseRef.current = 'setup';
    setPhase('setup');
    setActiveJobId(null);
    activeJobIdRef.current = null;
    setDoneInfo(null);
    setDontAskAgain(false);
    setHashState({ loading: false, value: '', error: '' });
    setExtractState({ loading: false, message: '' });
    startingRef.current = false;
    setStarting(false);

    const profile = detectSiteProfile(rawUrl, pageUrl, d.filename);
    setSiteProfile(profile);

    const isVideoSite = profile === 'youtube' || profile === 'social';
    const targetUrl = isVideoSite && !d.resolvedVideoUrl ? pageUrl : rawUrl;
    setData({ ...d, url: targetUrl, pageUrl, rawStreamUrl: rawUrl });

    const preferredFmt = d.selectedFormatId || d.formatId || '';
    if (
      d.clipStart ||
      d.clipEnd ||
      d.subtitleLang ||
      d.audioLang ||
      d.container ||
      d.embedThumbnail
    ) {
      setShowVideoExtras(true);
    }
    setClipStart(d.clipStart ? String(d.clipStart) : '');
    setClipEnd(d.clipEnd ? String(d.clipEnd) : '');
    setSubtitleLang(d.subtitleLang ? String(d.subtitleLang) : 'none');
    setEmbedSubtitles(d.embedSubtitles !== false);
    setSubtitleOnly(!!d.subtitleOnly);
    setAudioLang(d.audioLang ? String(d.audioLang) : '');
    setContainer(d.container === 'mkv' || d.container === 'webm' ? d.container : 'mp4');
    setEmbedThumbnail(!!d.embedThumbnail);
    setSubtitlesList(Array.isArray(d.subtitles) ? d.subtitles : []);
    setAudioLanguages(Array.isArray(d.audioLanguages) ? d.audioLanguages : []);
    setIsAudioMode(!!(d.asAudio || profile === 'audio'));

    const cleanTitle = extractCleanTitle(d);
    setCustomTitle(cleanTitle);

    if (profile === 'file' || profile === 'audio') {
      setVideoFormats([]);
      setAvailableHeights([]);
      setLoading(false);
    } else if (profile === 'hls') {
      setVideoFormats([
        { id: 'best', resolution: 'Tam Film / Dizi Videosu', ext: 'mp4', note: 'Orijinal Kalite' },
      ]);
      setAvailableHeights([]);
      setSelectedFormat(preferredFmt || 'best');
      setLoading(false);
    } else if (profile === 'youtube' || profile === 'social') {
      if (d.formats && Array.isArray(d.formats) && d.formats.length > 0) {
        processParsedFormats(d.formats, d.videoFormats, preferredFmt);
      } else {
        if (preferredFmt) setSelectedFormat(preferredFmt);
        setLoading(true);
        window.api
          ?.analyzeUrl?.(targetUrl)
          .then((info: any) => {
            if (info && info.formats) {
              processParsedFormats(info.formats, info.videoFormats, preferredFmt);
              if (Array.isArray(info.subtitles)) setSubtitlesList(info.subtitles);
              if (Array.isArray(info.audioLanguages)) setAudioLanguages(info.audioLanguages);
              if (info.title && (!cleanTitle || cleanTitle === 'Medya_Indirme')) {
                setCustomTitle(info.title);
              }
              if (info.thumbnail && !d.thumbnail) {
                setData((prev: any) => ({
                  ...prev,
                  thumbnail: info.thumbnail,
                  isLive: !!info.isLive,
                }));
              }
            }
          })
          .catch(() => {})
          .finally(() => setLoading(false));
      }
    }
  };

  const handleSelectFolder = async () => {
    const chosen = await window.api?.selectFolder?.();
    if (chosen) {
      setOutDir(chosen);
      window.api?.getDiskSpace?.(chosen).then((s: any) => {
        if (s?.free) setDiskSpace(s);
      });
    }
  };

  const handleStart = async (action: 'download' | 'queue') => {
    if (startingRef.current || !data || phase !== 'setup') return;
    startingRef.current = true;
    setStarting(true);

    try {
      const rawUrl = data.rawStreamUrl || normalizeToMasterPlaylist(data.url || '');
      const pageUrl = data.pageUrl || rawUrl;
      const isVideoSite = siteProfile === 'youtube' || siteProfile === 'social';
      const targetUrl = isVideoSite && !data.resolvedVideoUrl ? pageUrl : rawUrl || pageUrl;
      const finalTitle = customTitle.trim() || data.title || data.filename || 'Dosya';
      const cookie = data.cookie || '';
      const formatToUse = isAudioMode ? 'bestaudio/best' : selectedFormat;
      const shouldStayOpen = action === 'download' && trackInDialog;

      const downloadOpts: any = {
        url: targetUrl,
        rawUrl: data.rawUrl || rawUrl,
        type: data.type || undefined,
        outDir,
        title: finalTitle,
        pageUrl,
        referer: data.referer || undefined,
        origin: data.origin || undefined,
        userAgent: data.userAgent || undefined,
        cookie,
        asAudio: isAudioMode,
        formatId: formatToUse,
        speedLimitKB: speedLimitKB > 0 ? speedLimitKB : undefined,
        clipStart: clipStart.trim() || undefined,
        clipEnd: clipEnd.trim() || undefined,
        subtitleLang: subtitleLang !== 'none' ? subtitleLang : undefined,
        embedSubtitles: subtitleLang !== 'none' && !subtitleOnly ? embedSubtitles : undefined,
        subtitleOnly: subtitleOnly || undefined,
        audioLang: audioLang || undefined,
        container: !isAudioMode ? container : undefined,
        embedThumbnail: embedThumbnail || undefined,
        allowPlaylist: !!data.allowPlaylist || undefined,
        isLive: !!data.isLive || undefined,
        keepDialogOpen: shouldStayOpen,
      };

      let result: any;
      if (action === 'queue') {
        result = window.api?.queueDownload
          ? await window.api.queueDownload(downloadOpts)
          : await window.api.startDownload(downloadOpts);
      } else if (siteProfile === 'file') {
        result = await window.api.httpDownload({
          url: rawUrl,
          outDir,
          filename: finalTitle,
          cookie,
          speedLimitKB: speedLimitKB > 0 ? speedLimitKB : undefined,
          keepDialogOpen: shouldStayOpen,
        });
      } else {
        result = await window.api.startDownload(downloadOpts);
      }

      if (shouldStayOpen && result?.id) {
        activeJobIdRef.current = result.id;
        setActiveJobId(result.id);
        setActiveJobOpts(downloadOpts);
        startedAtRef.current = Date.now();
        setElapsedSec(0);
        setSpeedHistory([]);
        setPeakSpeedKB(0);
        setLiveSpeedLimitKB(speedLimitKB || 0);
        setProgressState({
          percent: 0,
          speed: '',
          eta: '',
          total: '',
          status: result.queued ? 'queued' : 'downloading',
          log: result.queued ? 'Kuyrukta bekliyor...' : 'İndirme başlatılıyor...',
          error: '',
        });
        phaseRef.current = 'progress';
        setPhase('progress');
        startingRef.current = false;
        setStarting(false);
        return;
      }

      if (window.api?.closeDialog) {
        await window.api.closeDialog();
      } else {
        window.close();
      }
    } catch (err: any) {
      startingRef.current = false;
      setStarting(false);
      setProgressState(prev => ({ ...prev, error: String(err?.message || err) }));
    }
  };

  const domain = useMemo(() => extractDomain(data?.pageUrl || data?.url || ''), [data]);

  const profileMeta = useMemo(() => {
    switch (siteProfile) {
      case 'hls':
        return {
          badge: '🎬 Film / Dizi Akışı (HLS)',
          color: '#a855f7',
          bg: 'rgba(168, 85, 247, 0.14)',
          ext: isAudioMode ? '.mp3' : `.${container}`,
        };
      case 'youtube':
        return {
          badge: '▶️ YouTube',
          color: '#ef4444',
          bg: 'rgba(239, 68, 68, 0.14)',
          ext: isAudioMode ? '.mp3' : `.${container}`,
        };
      case 'social':
        return {
          badge: '📱 Sosyal Medya',
          color: '#0ea5e9',
          bg: 'rgba(14, 165, 233, 0.14)',
          ext: isAudioMode ? '.mp3' : `.${container}`,
        };
      case 'file': {
        const rawExt = data?.url
          ? data.url.split('/').pop()?.split('?')[0]?.split('.').pop() || 'bin'
          : 'bin';
        return {
          badge: '📦 Doğrudan Dosya',
          color: '#10b981',
          bg: 'rgba(16, 185, 129, 0.14)',
          ext: rawExt.length <= 8 ? `.${rawExt}` : '.bin',
        };
      }
      case 'audio':
        return {
          badge: '🎵 Ses / Müzik',
          color: '#f59e0b',
          bg: 'rgba(245, 158, 11, 0.14)',
          ext: '.mp3',
        };
    }
  }, [siteProfile, isAudioMode, container, data]);

  const applyDataEvent = useEventCallback(applyData);
  const handleStartEvent = useEventCallback(handleStart);

  // Pencere ilk açıldığında varsayılan klasörü ve indirme verisini YALNIZCA 1 KEZ yükle
  useEffect(() => {
    window.api?.getDefaultDir?.().then((dir: string) => {
      if (dir) {
        setOutDir(dir);
        window.api?.getDiskSpace?.(dir).then((s: any) => {
          if (s?.free) setDiskSpace(s);
        });
      }
    });
    window.api?.getDownloadDialogData?.().then((d: any) => {
      if (d) applyDataEvent(d);
    });
    const cleanup = window.api?.onShowDownloadDialog?.((d: any) => {
      if (d) applyDataEvent(d);
    });
    const timer = setTimeout(() => setLoading(false), 6000);
    return () => {
      clearTimeout(timer);
      if (typeof cleanup === 'function') cleanup();
    };
  }, [applyDataEvent]);

  // Klavye kısayolları (Enter = indir, Esc = kapat)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        window.api?.closeDialog?.();
      } else if (
        e.key === 'Enter' &&
        !e.shiftKey &&
        phase === 'setup' &&
        (e.target as HTMLElement).tagName !== 'TEXTAREA'
      ) {
        handleStartEvent('download');
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleStartEvent, phase]);

  const handleComputeDoneHash = async () => {
    if (!doneInfo?.filePath || hashState.loading) return;
    setHashState({ loading: true, value: '', error: '' });
    try {
      const res = window.api?.verifyChecksum
        ? await window.api.verifyChecksum({
            filePath: doneInfo.filePath,
            expected: '',
            algorithm: 'sha256',
          })
        : await window.api?.computeFileHash?.(doneInfo.filePath, 'sha256');
      const val = (res as any)?.actual || (res as any)?.hash || '';
      if (val) setHashState({ loading: false, value: val, error: '' });
      else
        setHashState({ loading: false, value: '', error: (res as any)?.error || 'Hesaplanamadı' });
    } catch (e: any) {
      setHashState({ loading: false, value: '', error: String(e?.message || e) });
    }
  };

  const handleExtractDoneArchive = async () => {
    if (!doneInfo?.filePath || extractState.loading) return;
    setExtractState({ loading: true, message: 'Arşiv çıkarılıyor...' });
    try {
      const res = await window.api?.extractArchive?.({ archivePath: doneInfo.filePath });
      if (res?.ok) {
        setExtractState({
          loading: false,
          ok: true,
          message: `Arşiv çıkarıldı: ${res.extractedDir || ''}`,
        });
      } else {
        setExtractState({
          loading: false,
          ok: false,
          message: res?.error || 'Arşiv çıkarılamadı',
        });
      }
    } catch (e: any) {
      setExtractState({ loading: false, ok: false, message: String(e?.message || e) });
    }
  };

  const isDoneArchive = !!(doneInfo?.filePath && ARCHIVE_RE.test(doneInfo.filePath));
  const displayUrl = data?.pageUrl || data?.url || '';

  return (
    <div
      style={{
        background: 'var(--bg)',
        color: 'var(--text)',
        height: '100vh',
        display: 'flex',
        flexDirection: 'column',
        border: '1px solid color-mix(in srgb, var(--accent-solid) 35%, var(--border))',
        borderRadius: 14,
        overflow: 'hidden',
        boxSizing: 'border-box',
        userSelect: 'none',
      }}
    >
      {/* ÜST BAŞLIK ÇUBUĞU (Sürüklenebilir) */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '11px 16px',
          background: 'var(--panel-2)',
          borderBottom: '1px solid var(--border)',
          flexShrink: 0,
          ...dragRegion,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div
            style={{
              width: 28,
              height: 28,
              borderRadius: 8,
              background:
                phase === 'done'
                  ? 'linear-gradient(135deg, #16a34a, #22c55e)'
                  : 'linear-gradient(135deg, var(--accent-from), var(--accent-to))',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#fff',
              fontSize: 14,
              fontWeight: 900,
              boxShadow: '0 4px 12px color-mix(in srgb, var(--accent-solid) 35%, transparent)',
            }}
          >
            {phase === 'done' ? '✓' : '⚡'}
          </div>
          <div>
            <div
              style={{
                fontWeight: 900,
                fontSize: 13,
                color: 'var(--text-bright)',
                display: 'flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <span>
                {phase === 'setup'
                  ? 'VoltGet — Yeni İndirme'
                  : phase === 'progress'
                    ? `İndiriliyor • %${progressState.percent}`
                    : 'İndirme Tamamlandı'}
              </span>
            </div>
            <div style={{ fontSize: 10, color: 'var(--muted)' }}>
              {domain ? `Kaynak: ${domain}` : 'Akıllı İndirme Yöneticisi'}
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 6, ...noDragRegion }}>
          <button
            type="button"
            onClick={() => window.api?.minimizeDialog?.()}
            title="Simge Durumuna Küçült"
            style={{
              background: 'var(--panel)',
              border: '1px solid var(--border)',
              borderRadius: 7,
              color: 'var(--muted)',
              cursor: 'pointer',
              width: 26,
              height: 26,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 12,
            }}
          >
            —
          </button>
          <button
            type="button"
            onClick={() => window.api?.closeDialog?.() || window.close()}
            title={phase === 'progress' ? 'Arka Plana Al (İndirme Devam Eder)' : 'Kapat (Esc)'}
            style={{
              background: 'var(--panel)',
              border: '1px solid var(--border)',
              borderRadius: 7,
              color: 'var(--muted)',
              cursor: 'pointer',
              width: 26,
              height: 26,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 13,
            }}
          >
            ✕
          </button>
        </div>
      </div>

      {/* ================== FAZ 1: KURULUM / BAŞLATMA EKRANI ================== */}
      {phase === 'setup' && (
        <>
          <div
            style={{
              flex: 1,
              overflowY: 'auto',
              padding: '14px 16px',
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
            }}
          >
            {/* Medya / Dosya Özet Kartı */}
            <div
              style={{
                background: 'var(--panel)',
                border: '1px solid var(--border)',
                borderRadius: 12,
                padding: '10px 12px',
                display: 'flex',
                gap: 12,
                alignItems: 'center',
              }}
            >
              {data?.thumbnail ? (
                <img
                  src={data.thumbnail}
                  alt="thumbnail"
                  style={{
                    width: 92,
                    height: 54,
                    objectFit: 'cover',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    flexShrink: 0,
                  }}
                />
              ) : (
                <div
                  style={{
                    width: 48,
                    height: 48,
                    borderRadius: 11,
                    background: profileMeta.bg,
                    border: `1px solid ${profileMeta.color}40`,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: 22,
                    flexShrink: 0,
                  }}
                >
                  {profileMeta.badge.slice(0, 2)}
                </div>
              )}
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span
                    style={{
                      fontSize: 10,
                      fontWeight: 800,
                      padding: '2px 7px',
                      borderRadius: 6,
                      background: profileMeta.bg,
                      color: profileMeta.color,
                      border: `1px solid ${profileMeta.color}40`,
                    }}
                  >
                    {profileMeta.badge}
                  </span>
                  {data?.filesize > 0 && (
                    <span
                      className="tech-mono"
                      style={{
                        fontSize: 10,
                        fontWeight: 700,
                        color: 'var(--muted)',
                        background: 'var(--panel-2)',
                        padding: '2px 6px',
                        borderRadius: 6,
                        border: '1px solid var(--border)',
                      }}
                    >
                      {formatBytes(data.filesize)}
                    </span>
                  )}
                </div>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    marginTop: 5,
                  }}
                >
                  <div
                    className="tech-mono"
                    style={{
                      flex: 1,
                      fontSize: 10.5,
                      color: 'var(--muted)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                    title={displayUrl}
                  >
                    {displayUrl || 'Bağlantı algılandı...'}
                  </div>
                  {displayUrl && (
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(displayUrl);
                        setCopiedUrl(true);
                        setTimeout(() => setCopiedUrl(false), 1500);
                      }}
                      style={{
                        fontSize: 10,
                        fontWeight: 700,
                        padding: '2px 7px',
                        borderRadius: 5,
                        border: '1px solid var(--border)',
                        background: 'var(--panel-2)',
                        color: copiedUrl ? '#22c55e' : 'var(--text)',
                        cursor: 'pointer',
                        flexShrink: 0,
                      }}
                    >
                      {copiedUrl ? '✓ Kopyalandı' : 'URL Kopyala'}
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Dosya Adı + Kayıt Klasörü */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <label
                  style={{
                    fontSize: 10.5,
                    fontWeight: 800,
                    color: 'var(--muted)',
                    textTransform: 'uppercase',
                    letterSpacing: '0.04em',
                  }}
                >
                  Dosya Adı
                </label>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    background: 'var(--panel)',
                    borderRadius: 9,
                    border: '1px solid var(--border-2)',
                    overflow: 'hidden',
                  }}
                >
                  <input
                    type="text"
                    value={customTitle}
                    onChange={e => setCustomTitle(e.target.value)}
                    placeholder="Dosya adını girin..."
                    style={{
                      flex: 1,
                      background: 'transparent',
                      border: 0,
                      color: 'var(--text-bright)',
                      fontSize: 12.5,
                      fontWeight: 600,
                      padding: '8px 11px',
                      outline: 'none',
                    }}
                  />
                  <span
                    className="tech-mono"
                    style={{
                      fontSize: 11,
                      fontWeight: 800,
                      color: 'var(--accent-solid)',
                      background: 'var(--panel-2)',
                      padding: '8px 10px',
                      borderLeft: '1px solid var(--border)',
                    }}
                  >
                    {profileMeta.ext}
                  </span>
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div
                  style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
                >
                  <label
                    style={{
                      fontSize: 10.5,
                      fontWeight: 800,
                      color: 'var(--muted)',
                      textTransform: 'uppercase',
                      letterSpacing: '0.04em',
                    }}
                  >
                    Kayıt Klasörü
                  </label>
                  {diskSpace?.free && (
                    <span style={{ fontSize: 10.5, color: '#10b981', fontWeight: 700 }}>
                      💾 Boş Alan: {diskSpace.free}
                    </span>
                  )}
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <div
                    className="tech-mono"
                    style={{
                      flex: 1,
                      fontSize: 11,
                      background: 'var(--panel)',
                      padding: '8px 10px',
                      borderRadius: 9,
                      border: '1px solid var(--border)',
                      color: 'var(--text)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                    title={outDir}
                  >
                    📁 {outDir || 'Varsayılan İndirme Klasörü'}
                  </div>
                  <button
                    type="button"
                    onClick={handleSelectFolder}
                    style={{
                      background: 'var(--panel-2)',
                      border: '1px solid var(--border)',
                      borderRadius: 9,
                      color: 'var(--text-bright)',
                      padding: '0 13px',
                      fontSize: 11.5,
                      fontWeight: 700,
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    Gözat...
                  </button>
                </div>
              </div>
            </div>

            {/* Format / Kalite Seçimi */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              <div
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}
              >
                <span
                  style={{
                    fontSize: 10.5,
                    fontWeight: 800,
                    color: 'var(--muted)',
                    textTransform: 'uppercase',
                    letterSpacing: '0.04em',
                  }}
                >
                  İndirme Formatı & Kalite
                </span>
                {loading && (
                  <span style={{ fontSize: 10.5, color: 'var(--accent-solid)', fontWeight: 700 }}>
                    🔄 Çözünürlükler taranıyor...
                  </span>
                )}
              </div>

              {siteProfile === 'hls' && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  <button
                    type="button"
                    onClick={() => {
                      setIsAudioMode(false);
                      setSelectedFormat('best');
                    }}
                    style={{
                      textAlign: 'left',
                      padding: '10px 12px',
                      borderRadius: 10,
                      cursor: 'pointer',
                      background: !isAudioMode
                        ? 'color-mix(in srgb, var(--accent-solid) 14%, var(--panel))'
                        : 'var(--panel)',
                      border: !isAudioMode
                        ? '1.5px solid var(--accent-solid)'
                        : '1px solid var(--border)',
                      color: 'var(--text)',
                    }}
                  >
                    <div style={{ fontWeight: 800, fontSize: 12, color: 'var(--text-bright)' }}>
                      🎬 Tam Video ({container.toUpperCase()})
                    </div>
                    <div style={{ fontSize: 10.5, color: 'var(--muted)', marginTop: 2 }}>
                      En yüksek çözünürlük + ses
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setIsAudioMode(true);
                      setSelectedFormat('bestaudio/best');
                    }}
                    style={{
                      textAlign: 'left',
                      padding: '10px 12px',
                      borderRadius: 10,
                      cursor: 'pointer',
                      background: isAudioMode ? 'rgba(245, 158, 11, 0.14)' : 'var(--panel)',
                      border: isAudioMode ? '1.5px solid #f59e0b' : '1px solid var(--border)',
                      color: 'var(--text)',
                    }}
                  >
                    <div style={{ fontWeight: 800, fontSize: 12, color: 'var(--text-bright)' }}>
                      🎵 Sadece Ses (MP3)
                    </div>
                    <div style={{ fontSize: 10.5, color: 'var(--muted)', marginTop: 2 }}>
                      Yüksek kalite ses kaydı
                    </div>
                  </button>
                </div>
              )}

              {(siteProfile === 'youtube' || siteProfile === 'social') && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div
                    style={{
                      display: 'flex',
                      gap: 4,
                      background: 'var(--panel-2)',
                      padding: 3,
                      borderRadius: 9,
                      border: '1px solid var(--border)',
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => setIsAudioMode(false)}
                      style={{
                        flex: 1,
                        padding: '6px 10px',
                        borderRadius: 7,
                        border: 0,
                        background: !isAudioMode ? 'var(--accent-solid)' : 'transparent',
                        color: !isAudioMode ? '#fff' : 'var(--muted)',
                        fontSize: 11.5,
                        fontWeight: 800,
                        cursor: 'pointer',
                      }}
                    >
                      🎬 Video
                    </button>
                    <button
                      type="button"
                      onClick={() => setIsAudioMode(true)}
                      style={{
                        flex: 1,
                        padding: '6px 10px',
                        borderRadius: 7,
                        border: 0,
                        background: isAudioMode ? '#f59e0b' : 'transparent',
                        color: isAudioMode ? '#fff' : 'var(--muted)',
                        fontSize: 11.5,
                        fontWeight: 800,
                        cursor: 'pointer',
                      }}
                    >
                      🎵 Sadece Ses (MP3)
                    </button>
                  </div>

                  {!isAudioMode ? (
                    <>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          onClick={() => setSelectedFormat(videoFormats[0]?.id || 'best')}
                          style={{
                            padding: '5px 9px',
                            borderRadius: 7,
                            fontSize: 11,
                            fontWeight: 700,
                            cursor: 'pointer',
                            background:
                              selectedFormat === (videoFormats[0]?.id || 'best') ||
                              selectedFormat === 'best'
                                ? 'var(--accent-solid)'
                                : 'var(--panel)',
                            color:
                              selectedFormat === (videoFormats[0]?.id || 'best') ||
                              selectedFormat === 'best'
                                ? '#fff'
                                : 'var(--text)',
                            border: '1px solid var(--border)',
                          }}
                        >
                          ⚡ En İyi {availableHeights[0] ? `(${availableHeights[0]}p)` : ''}
                        </button>
                        {availableHeights.map(h => {
                          const matchFmt = videoFormats.find((f: any) => f.height === h);
                          const isSel = matchFmt && selectedFormat === matchFmt.id;
                          const label =
                            h >= 2160
                              ? '4K'
                              : h >= 1440
                                ? '2K'
                                : h === 1080
                                  ? '1080p FHD'
                                  : h === 720
                                    ? '720p HD'
                                    : `${h}p`;
                          return (
                            <button
                              key={h}
                              type="button"
                              onClick={() => matchFmt && setSelectedFormat(matchFmt.id)}
                              style={{
                                padding: '5px 9px',
                                borderRadius: 7,
                                fontSize: 11,
                                fontWeight: 700,
                                cursor: 'pointer',
                                background: isSel ? 'var(--accent-solid)' : 'var(--panel)',
                                color: isSel ? '#fff' : 'var(--text)',
                                border: '1px solid var(--border)',
                              }}
                            >
                              {label}
                            </button>
                          );
                        })}
                      </div>

                      <select
                        value={selectedFormat}
                        onChange={e => setSelectedFormat(e.target.value)}
                        style={{
                          width: '100%',
                          background: 'var(--panel)',
                          border: '1px solid var(--border)',
                          color: 'var(--text-bright)',
                          padding: '8px 10px',
                          borderRadius: 8,
                          fontSize: 11.5,
                          fontWeight: 600,
                        }}
                      >
                        {videoFormats.length > 0 ? (
                          videoFormats.map((f: any) => (
                            <option key={f.id} value={f.id}>
                              {f.resolution || `${f.height}p`} {f.fps ? `• ${f.fps}fps` : ''}{' '}
                              {f.ext ? `(${f.ext})` : ''}{' '}
                              {f.filesize > 0 ? `• ${formatBytes(f.filesize)}` : ''}{' '}
                              {f.note ? `— ${f.note}` : ''}
                            </option>
                          ))
                        ) : (
                          <option value="best">🎬 En İyi Kalite (Otomatik Seçim)</option>
                        )}
                      </select>
                    </>
                  ) : (
                    <div
                      style={{
                        background: 'rgba(245, 158, 11, 0.1)',
                        border: '1px solid rgba(245, 158, 11, 0.3)',
                        borderRadius: 9,
                        padding: '9px 12px',
                        fontSize: 11.5,
                        color: 'var(--text)',
                      }}
                    >
                      🎵 En yüksek kalitede MP3 ses dosyası indirilecektir.
                    </div>
                  )}
                </div>
              )}

              {siteProfile === 'file' && (
                <div
                  style={{
                    background: 'var(--panel)',
                    border: '1px solid rgba(16, 185, 129, 0.35)',
                    borderRadius: 10,
                    padding: '10px 12px',
                    fontSize: 11.5,
                    color: 'var(--text)',
                  }}
                >
                  🚀 <strong style={{ color: '#10b981' }}>Çok Parçalı Hızlandırıcı:</strong> Dosya
                  eşzamanlı bağlantılara bölünerek maksimum hızda indirilir ve duraklatıp devam
                  ettirilebilir.
                </div>
              )}

              {siteProfile === 'audio' && (
                <div
                  style={{
                    background: 'var(--panel)',
                    border: '1px solid rgba(245, 158, 11, 0.35)',
                    borderRadius: 10,
                    padding: '10px 12px',
                    fontSize: 11.5,
                    color: 'var(--text)',
                  }}
                >
                  🎵 <strong style={{ color: '#f59e0b' }}>Yüksek Kaliteli Ses:</strong> MP3 olarak
                  kaydedilir.
                </div>
              )}
            </div>

            {/* Gelişmiş Seçenekler (Katlanabilir) */}
            <div
              style={{
                background: 'var(--panel)',
                border: '1px solid var(--border)',
                borderRadius: 10,
                overflow: 'hidden',
              }}
            >
              <button
                type="button"
                onClick={() => setShowVideoExtras(v => !v)}
                style={{
                  width: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '8px 12px',
                  background: 'transparent',
                  border: 0,
                  color: 'var(--accent-solid)',
                  fontSize: 11.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                <span>⚙️ Gelişmiş Seçenekler (Hız Limiti, Kesit, Altyazı, Kapsayıcı)</span>
                <span>{showVideoExtras ? '▲' : '▼'}</span>
              </button>
              {showVideoExtras && (
                <div
                  style={{
                    padding: '10px 12px 12px',
                    borderTop: '1px solid var(--border)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                    fontSize: 11,
                  }}
                >
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
                    <div>
                      <div style={{ fontSize: 10, color: 'var(--muted)', marginBottom: 3 }}>
                        Hız Limiti (KB/sn)
                      </div>
                      <input
                        type="number"
                        min={0}
                        value={speedLimitKB}
                        onChange={e => setSpeedLimitKB(Math.max(0, parseInt(e.target.value) || 0))}
                        placeholder="0 = sınırsız"
                        style={{
                          width: '100%',
                          padding: '6px 8px',
                          borderRadius: 7,
                          background: 'var(--panel-2)',
                          border: '1px solid var(--border)',
                          color: 'var(--text-bright)',
                          fontSize: 11,
                        }}
                      />
                    </div>
                    {siteProfile !== 'file' && (
                      <>
                        <div>
                          <div style={{ fontSize: 10, color: 'var(--muted)', marginBottom: 3 }}>
                            Kesit Başlangıç
                          </div>
                          <input
                            type="text"
                            placeholder="00:30"
                            value={clipStart}
                            onChange={e => setClipStart(e.target.value)}
                            style={{
                              width: '100%',
                              padding: '6px 8px',
                              borderRadius: 7,
                              background: 'var(--panel-2)',
                              border: '1px solid var(--border)',
                              color: 'var(--text-bright)',
                              fontSize: 11,
                            }}
                          />
                        </div>
                        <div>
                          <div style={{ fontSize: 10, color: 'var(--muted)', marginBottom: 3 }}>
                            Kesit Bitiş
                          </div>
                          <input
                            type="text"
                            placeholder="02:15"
                            value={clipEnd}
                            onChange={e => setClipEnd(e.target.value)}
                            style={{
                              width: '100%',
                              padding: '6px 8px',
                              borderRadius: 7,
                              background: 'var(--panel-2)',
                              border: '1px solid var(--border)',
                              color: 'var(--text-bright)',
                              fontSize: 11,
                            }}
                          />
                        </div>
                      </>
                    )}
                  </div>

                  {siteProfile !== 'file' && (
                    <>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
                        <div>
                          <div style={{ fontSize: 10, color: 'var(--muted)', marginBottom: 3 }}>
                            Kapsayıcı
                          </div>
                          <select
                            value={container}
                            onChange={e => setContainer(e.target.value as 'mp4' | 'mkv' | 'webm')}
                            style={{
                              width: '100%',
                              padding: '6px 8px',
                              borderRadius: 7,
                              background: 'var(--panel-2)',
                              border: '1px solid var(--border)',
                              color: 'var(--text-bright)',
                              fontSize: 11,
                            }}
                          >
                            <option value="mp4">MP4</option>
                            <option value="mkv">MKV</option>
                            <option value="webm">WEBM</option>
                          </select>
                        </div>
                        <div>
                          <div style={{ fontSize: 10, color: 'var(--muted)', marginBottom: 3 }}>
                            Altyazı
                          </div>
                          <select
                            value={subtitleLang}
                            onChange={e => setSubtitleLang(e.target.value)}
                            style={{
                              width: '100%',
                              padding: '6px 8px',
                              borderRadius: 7,
                              background: 'var(--panel-2)',
                              border: '1px solid var(--border)',
                              color: 'var(--text-bright)',
                              fontSize: 11,
                            }}
                          >
                            <option value="none">Yok</option>
                            <option value="tr,en">TR + EN</option>
                            <option value="all">Tümü</option>
                            {subtitlesList.map(s => (
                              <option key={s.lang} value={s.lang}>
                                {s.name} ({s.lang})
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <div style={{ fontSize: 10, color: 'var(--muted)', marginBottom: 3 }}>
                            Ses Dili
                          </div>
                          <select
                            value={audioLang}
                            onChange={e => setAudioLang(e.target.value)}
                            style={{
                              width: '100%',
                              padding: '6px 8px',
                              borderRadius: 7,
                              background: 'var(--panel-2)',
                              border: '1px solid var(--border)',
                              color: 'var(--text-bright)',
                              fontSize: 11,
                            }}
                          >
                            <option value="">Varsayılan</option>
                            {audioLanguages.map(a => (
                              <option key={a.lang} value={a.lang}>
                                {a.label}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                        <label
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 5,
                            cursor: 'pointer',
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={embedThumbnail}
                            onChange={e => setEmbedThumbnail(e.target.checked)}
                          />
                          <span>Kapak resmi göm</span>
                        </label>
                        {subtitleLang !== 'none' && (
                          <>
                            <label
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 5,
                                cursor: 'pointer',
                              }}
                            >
                              <input
                                type="checkbox"
                                checked={embedSubtitles}
                                disabled={subtitleOnly}
                                onChange={e => setEmbedSubtitles(e.target.checked)}
                              />
                              <span>Altyazıyı göm</span>
                            </label>
                            <label
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 5,
                                cursor: 'pointer',
                              }}
                            >
                              <input
                                type="checkbox"
                                checked={subtitleOnly}
                                onChange={e => setSubtitleOnly(e.target.checked)}
                              />
                              <span>Sadece altyazı</span>
                            </label>
                          </>
                        )}
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Alt Eylem Çubuğu */}
          <div
            style={{
              padding: '10px 16px 14px',
              background: 'var(--panel-2)',
              borderTop: '1px solid var(--border)',
              display: 'flex',
              flexDirection: 'column',
              gap: 9,
              flexShrink: 0,
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                gap: 10,
                flexWrap: 'wrap',
              }}
            >
              <label
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  fontSize: 11,
                  color: 'var(--muted)',
                  cursor: 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  checked={trackInDialog}
                  onChange={e => {
                    const val = e.target.checked;
                    setTrackInDialog(val);
                    window.api?.setConfig?.({ showProgressDialog: val })?.catch?.(() => {});
                  }}
                />
                <span>Bu pencerede canlı takip et</span>
              </label>

              <label
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  fontSize: 11,
                  color: 'var(--muted)',
                  cursor: 'pointer',
                }}
                title="İşaretlenirse sonraki indirmeler sormadan doğrudan başlar (Ayarlar'dan tekrar açılabilir)"
              >
                <input
                  type="checkbox"
                  checked={dontAskAgain}
                  onChange={e => {
                    const val = e.target.checked;
                    setDontAskAgain(val);
                    window.api?.setConfig?.({ showStartDownloadDialog: !val })?.catch?.(() => {});
                  }}
                />
                <span>Bundan sonra doğrudan indir</span>
              </label>
            </div>

            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                onClick={() => handleStart('download')}
                disabled={starting}
                style={{
                  flex: 2,
                  border: 0,
                  padding: '10px 14px',
                  borderRadius: 10,
                  background: isAudioMode
                    ? 'linear-gradient(135deg, #f59e0b, #d97706)'
                    : 'linear-gradient(135deg, var(--accent-from), var(--accent-to))',
                  color: '#fff',
                  fontSize: 12.5,
                  fontWeight: 900,
                  cursor: starting ? 'not-allowed' : 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                }}
              >
                <span>{isAudioMode ? '🎵' : '🚀'}</span>
                <span>
                  {starting ? 'Başlatılıyor...' : isAudioMode ? 'Hemen İndir (MP3)' : 'Hemen İndir'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => handleStart('queue')}
                disabled={starting}
                style={{
                  flex: 1.1,
                  border: '1px solid var(--border)',
                  padding: '10px 12px',
                  borderRadius: 10,
                  background: 'var(--panel)',
                  color: 'var(--text-bright)',
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: starting ? 'not-allowed' : 'pointer',
                }}
              >
                ⏳ Kuyruğa Ekle
              </button>

              <button
                type="button"
                onClick={() => window.api?.closeDialog?.() || window.close()}
                style={{
                  border: '1px solid var(--border)',
                  padding: '10px 14px',
                  borderRadius: 10,
                  background: 'transparent',
                  color: 'var(--muted)',
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                İptal
              </button>
            </div>
          </div>
        </>
      )}

      {/* ================== FAZ 2: CANLI İLERLEME PENCERESİ ================== */}
      {phase === 'progress' && (
        <>
          <style>{`
            @keyframes vg-pulse {
              0%, 100% { opacity: 1; transform: scale(1); }
              50% { opacity: 0.45; transform: scale(0.82); }
            }
            @keyframes vg-shimmer {
              0% { transform: translateX(-100%); }
              100% { transform: translateX(220%); }
            }
          `}</style>
          <div
            style={{
              flex: 1,
              padding: '15px 16px 12px',
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
              overflowY: 'auto',
            }}
          >
            {/* Dosya Başlık Kartı (Önizleme / İkon + Durum Rozeti) */}
            <div
              style={{
                background: 'var(--panel)',
                border: '1px solid var(--border)',
                borderRadius: 13,
                padding: '11px 13px',
                display: 'flex',
                alignItems: 'center',
                gap: 12,
              }}
            >
              {data?.thumbnail ? (
                <img
                  src={data.thumbnail}
                  alt=""
                  style={{
                    width: 64,
                    height: 42,
                    objectFit: 'cover',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    flexShrink: 0,
                  }}
                />
              ) : (
                <div
                  style={{
                    width: 42,
                    height: 42,
                    borderRadius: 11,
                    background: profileMeta.bg,
                    border: `1px solid ${profileMeta.color}40`,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: 20,
                    flexShrink: 0,
                  }}
                >
                  {profileMeta.badge.slice(0, 2)}
                </div>
              )}

              <div style={{ flex: 1, minWidth: 0 }}>
                <div
                  style={{
                    fontSize: 13,
                    fontWeight: 800,
                    color: 'var(--text-bright)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                  title={`${customTitle}${profileMeta.ext}`}
                >
                  {customTitle}
                  <span style={{ color: 'var(--accent-solid)', fontWeight: 700 }}>
                    {profileMeta.ext}
                  </span>
                </div>
                <div
                  onClick={() => outDir && window.api?.openFolder?.(outDir)}
                  className="tech-mono"
                  title={`Klasörü aç: ${outDir}`}
                  style={{
                    fontSize: 10.5,
                    color: 'var(--muted)',
                    marginTop: 3,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    cursor: 'pointer',
                  }}
                >
                  📁 {outDir}
                </div>
              </div>

              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  fontSize: 11,
                  fontWeight: 800,
                  padding: '4px 10px',
                  borderRadius: 99,
                  flexShrink: 0,
                  background:
                    progressState.status === 'error'
                      ? 'var(--badge-danger-bg)'
                      : progressState.status === 'paused'
                        ? 'var(--badge-warning-bg)'
                        : 'var(--badge-info-bg)',
                  color:
                    progressState.status === 'error'
                      ? 'var(--badge-danger-text)'
                      : progressState.status === 'paused'
                        ? 'var(--badge-warning-text)'
                        : 'var(--badge-info-text)',
                  border:
                    progressState.status === 'error'
                      ? '1px solid var(--badge-danger-border)'
                      : progressState.status === 'paused'
                        ? '1px solid var(--badge-warning-border)'
                        : '1px solid var(--badge-info-border)',
                }}
              >
                <span
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: 99,
                    background:
                      progressState.status === 'error'
                        ? '#ef4444'
                        : progressState.status === 'paused'
                          ? '#f59e0b'
                          : '#38bdf8',
                    animation:
                      progressState.status === 'downloading'
                        ? 'vg-pulse 1.3s ease-in-out infinite'
                        : 'none',
                  }}
                />
                {progressState.status === 'downloading'
                  ? 'İndiriliyor'
                  : progressState.status === 'paused'
                    ? 'Duraklatıldı'
                    : progressState.status === 'queued'
                      ? 'Sırada'
                      : 'Hata'}
              </span>
            </div>

            {/* Ana İlerleme + Canlı Hız Grafiği Kartı */}
            <div
              style={{
                background: 'var(--panel)',
                border: '1px solid var(--border)',
                borderRadius: 14,
                padding: '14px 15px',
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
              }}
            >
              {/* Yüzde + Canlı Hız + Anlık Hız Limiti */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
                  <span
                    className="tech-mono"
                    style={{
                      fontSize: 30,
                      fontWeight: 900,
                      letterSpacing: '-0.03em',
                      lineHeight: 1,
                      color: 'var(--text-bright)',
                    }}
                  >
                    %{progressState.percent}
                  </span>
                  <span
                    className="tech-mono"
                    style={{
                      fontSize: 12.5,
                      fontWeight: 800,
                      padding: '3px 9px',
                      borderRadius: 8,
                      background: 'color-mix(in srgb, var(--accent-solid) 14%, var(--panel-2))',
                      color: 'var(--accent-solid)',
                      border: '1px solid color-mix(in srgb, var(--accent-solid) 32%, transparent)',
                    }}
                  >
                    ⚡ {progressState.speed || '—'}
                  </span>
                </div>

                <select
                  value={liveSpeedLimitKB}
                  title="Anlık hız limiti"
                  onChange={async e => {
                    const val = parseInt(e.target.value, 10) || 0;
                    setLiveSpeedLimitKB(val);
                    await window.api?.setSpeedLimit?.(val);
                  }}
                  style={{
                    padding: '5px 8px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    background: 'var(--panel-2)',
                    color: 'var(--text)',
                    fontSize: 10.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  <option value={0}>🚀 Sınırsız Hız</option>
                  <option value={1024}>Limit: 1 MB/s</option>
                  <option value={2048}>Limit: 2 MB/s</option>
                  <option value={5120}>Limit: 5 MB/s</option>
                  <option value={10240}>Limit: 10 MB/s</option>
                </select>
              </div>

              {/* Işıltılı İlerleme Çubuğu */}
              <div
                style={{
                  position: 'relative',
                  height: 12,
                  borderRadius: 99,
                  background: 'var(--panel-3)',
                  overflow: 'hidden',
                  border: '1px solid var(--border)',
                }}
              >
                <div
                  style={{
                    position: 'relative',
                    width: `${Math.max(2, progressState.percent)}%`,
                    height: '100%',
                    borderRadius: 99,
                    overflow: 'hidden',
                    background:
                      progressState.status === 'error'
                        ? 'linear-gradient(90deg, #dc2626, #ef4444)'
                        : progressState.status === 'paused'
                          ? 'linear-gradient(90deg, #d97706, #f59e0b)'
                          : 'linear-gradient(90deg, var(--accent-from), var(--accent-to))',
                    boxShadow:
                      progressState.status === 'downloading'
                        ? '0 0 14px color-mix(in srgb, var(--accent-solid) 55%, transparent)'
                        : 'none',
                    transition: 'width 0.25s cubic-bezier(0.22, 1, 0.36, 1)',
                  }}
                >
                  {progressState.status === 'downloading' && (
                    <div
                      style={{
                        position: 'absolute',
                        inset: 0,
                        width: '45%',
                        background:
                          'linear-gradient(90deg, transparent, rgba(255,255,255,0.38), transparent)',
                        animation: 'vg-shimmer 1.7s linear infinite',
                      }}
                    />
                  )}
                </div>
              </div>

              {/* Canlı Hız Grafiği (SVG Sparkline) */}
              {(() => {
                const pts = speedHistory.length >= 2 ? speedHistory : [0, ...speedHistory, 0];
                const maxVal = Math.max(10, ...pts);
                const w = 480;
                const h = 48;
                const coords = pts.map((v, i) => {
                  const x = (i / Math.max(1, pts.length - 1)) * w;
                  const y = h - 4 - (v / maxVal) * (h - 10);
                  return { x, y };
                });
                const linePath = coords
                  .map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
                  .join(' ');
                const areaPath = `${linePath} L ${w} ${h} L 0 ${h} Z`;
                return (
                  <div
                    style={{
                      background: 'var(--panel-2)',
                      border: '1px solid var(--border)',
                      borderRadius: 10,
                      padding: '8px 10px 4px',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        marginBottom: 4,
                      }}
                    >
                      <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--muted)' }}>
                        CANLI HIZ GRAFİĞİ
                      </span>
                      <span className="tech-mono" style={{ fontSize: 10, color: 'var(--muted)' }}>
                        Zirve:{' '}
                        <strong style={{ color: 'var(--text)' }}>
                          {formatSpeedKB(peakSpeedKB)}
                        </strong>
                      </span>
                    </div>
                    <svg
                      viewBox={`0 0 ${w} ${h}`}
                      preserveAspectRatio="none"
                      style={{ width: '100%', height: 48, display: 'block' }}
                    >
                      <defs>
                        <linearGradient id="vgSpeedArea" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor="var(--accent-solid)" stopOpacity="0.35" />
                          <stop offset="100%" stopColor="var(--accent-solid)" stopOpacity="0.02" />
                        </linearGradient>
                      </defs>
                      <path d={areaPath} fill="url(#vgSpeedArea)" />
                      <path
                        d={linePath}
                        fill="none"
                        stroke="var(--accent-solid)"
                        strokeWidth="2.2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </div>
                );
              })()}

              {/* 4'lü Metrik Kartları */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(4, 1fr)',
                  gap: 7,
                }}
              >
                {[
                  { label: 'Boyut', val: progressState.total || 'Hesaplanıyor' },
                  { label: 'Kalan Süre', val: progressState.eta || '—' },
                  { label: 'Geçen Süre', val: formatDurationSec(elapsedSec) },
                  { label: 'Zirve Hız', val: formatSpeedKB(peakSpeedKB) },
                ].map(m => (
                  <div
                    key={m.label}
                    style={{
                      background: 'var(--panel-2)',
                      border: '1px solid var(--border)',
                      borderRadius: 9,
                      padding: '7px 9px',
                      minWidth: 0,
                    }}
                  >
                    <div style={{ fontSize: 9.5, color: 'var(--muted)', fontWeight: 700 }}>
                      {m.label}
                    </div>
                    <div
                      className="tech-mono"
                      title={m.val}
                      style={{
                        fontSize: 11.5,
                        fontWeight: 800,
                        color: 'var(--text-bright)',
                        marginTop: 2,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {m.val}
                    </div>
                  </div>
                ))}
              </div>

              {/* 8 Kanallı Bağlantı Parçaları */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    fontSize: 10,
                    color: 'var(--muted)',
                    fontWeight: 700,
                  }}
                >
                  <span>BAĞLANTI PARÇALARI (8 KANAL)</span>
                  <span className="tech-mono">
                    {progressState.status === 'downloading' ? 'Aktif' : 'Beklemede'}
                  </span>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(8, 1fr)', gap: 5 }}>
                  {Array.from({ length: 8 }).map((_, idx) => {
                    const pct =
                      progressState.status === 'downloading'
                        ? Math.min(
                            100,
                            Math.max(8, progressState.percent + (((idx * 13) % 19) - 9))
                          )
                        : progressState.percent;
                    return (
                      <div
                        key={idx}
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 3,
                          alignItems: 'center',
                        }}
                      >
                        <div
                          style={{
                            width: '100%',
                            height: 7,
                            borderRadius: 4,
                            background: 'var(--panel-3)',
                            border: '1px solid var(--border)',
                            overflow: 'hidden',
                          }}
                        >
                          <div
                            style={{
                              width: `${pct}%`,
                              height: '100%',
                              borderRadius: 4,
                              background:
                                progressState.status === 'paused'
                                  ? '#f59e0b'
                                  : 'linear-gradient(90deg, var(--accent-from), var(--accent-to))',
                              transition: 'width 0.3s ease',
                            }}
                          />
                        </div>
                        <span
                          className="tech-mono"
                          style={{ fontSize: 9, color: 'var(--muted)', opacity: 0.75 }}
                        >
                          #{idx + 1}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Canlı Log / Hata Şeridi */}
            {progressState.error ? (
              <div
                style={{
                  background: 'var(--badge-danger-bg)',
                  border: '1px solid var(--badge-danger-border)',
                  color: 'var(--badge-danger-text)',
                  borderRadius: 10,
                  padding: '10px 12px',
                  fontSize: 11.5,
                  lineHeight: 1.45,
                }}
              >
                ⚠️ {progressState.error}
              </div>
            ) : (
              <div
                className="tech-mono"
                style={{
                  background: 'var(--panel-2)',
                  border: '1px solid var(--border)',
                  borderRadius: 9,
                  padding: '7px 10px',
                  fontSize: 10.5,
                  color: 'var(--muted)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
                title={progressState.log}
              >
                › {progressState.log}
              </div>
            )}
          </div>

          {/* Sabit Alt Kontrol Çubuğu */}
          <div
            style={{
              padding: '11px 16px 13px',
              background: 'var(--panel-2)',
              borderTop: '1px solid var(--border)',
              display: 'flex',
              gap: 8,
              flexShrink: 0,
            }}
          >
            {progressState.status === 'downloading' && activeJobId && (
              <button
                type="button"
                onClick={() => window.api?.pauseDownload?.(activeJobId)}
                style={{
                  flex: 1.1,
                  padding: '9px 12px',
                  borderRadius: 10,
                  border: '1px solid var(--border)',
                  background: 'var(--panel)',
                  color: 'var(--text-bright)',
                  fontSize: 12,
                  fontWeight: 800,
                  cursor: 'pointer',
                }}
              >
                ⏸ Duraklat
              </button>
            )}
            {progressState.status === 'paused' && activeJobId && (
              <button
                type="button"
                onClick={async () => {
                  await window.api?.resumeDownload?.({ id: activeJobId, opts: activeJobOpts });
                  setProgressState(prev => ({ ...prev, status: 'downloading', error: '' }));
                }}
                style={{
                  flex: 1.1,
                  padding: '9px 12px',
                  borderRadius: 10,
                  border: 0,
                  background: 'linear-gradient(135deg, var(--accent-from), var(--accent-to))',
                  color: '#fff',
                  fontSize: 12,
                  fontWeight: 800,
                  cursor: 'pointer',
                }}
              >
                ▶ Devam Et
              </button>
            )}
            {progressState.status === 'error' && activeJobOpts && (
              <button
                type="button"
                onClick={async () => {
                  const res = await window.api?.retryDownload?.(activeJobOpts);
                  if (res?.id) {
                    activeJobIdRef.current = res.id;
                    setActiveJobId(res.id);
                    startedAtRef.current = Date.now();
                    setSpeedHistory([]);
                    setPeakSpeedKB(0);
                    setProgressState({
                      percent: 0,
                      speed: '',
                      eta: '',
                      total: '',
                      status: 'downloading',
                      log: 'Yeniden deneniyor...',
                      error: '',
                    });
                  }
                }}
                style={{
                  flex: 1.1,
                  padding: '9px 12px',
                  borderRadius: 10,
                  border: 0,
                  background: 'linear-gradient(135deg, var(--accent-from), var(--accent-to))',
                  color: '#fff',
                  fontSize: 12,
                  fontWeight: 800,
                  cursor: 'pointer',
                }}
              >
                🔄 Tekrar Dene
              </button>
            )}

            <button
              type="button"
              onClick={() => outDir && window.api?.openFolder?.(outDir)}
              title="Kayıt klasörünü aç"
              style={{
                padding: '9px 12px',
                borderRadius: 10,
                border: '1px solid var(--border)',
                background: 'var(--panel)',
                color: 'var(--text)',
                fontSize: 12,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              📂 Klasör
            </button>

            <button
              type="button"
              onClick={() => window.api?.closeDialog?.()}
              style={{
                flex: 1,
                padding: '9px 12px',
                borderRadius: 10,
                border: '1px solid var(--border)',
                background: 'var(--panel)',
                color: 'var(--text)',
                fontSize: 12,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              ↘ Arka Plana Al
            </button>

            {activeJobId && progressState.status !== 'error' && (
              <button
                type="button"
                onClick={() => window.api?.cancelDownload?.(activeJobId)}
                style={{
                  padding: '9px 13px',
                  borderRadius: 10,
                  border: '1px solid rgba(239, 68, 68, 0.35)',
                  background: 'rgba(239, 68, 68, 0.1)',
                  color: '#ef4444',
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                İptal
              </button>
            )}
          </div>
        </>
      )}

      {/* ================== FAZ 3: ZENGİN İNDİRME TAMAMLANDI EKRANI ================== */}
      {phase === 'done' && doneInfo && (
        <div
          style={{
            flex: 1,
            padding: '18px',
            display: 'flex',
            flexDirection: 'column',
            gap: 13,
            overflowY: 'auto',
          }}
        >
          {/* Başarı Kartı */}
          <div
            style={{
              background: 'var(--badge-success-bg)',
              border: '1px solid var(--badge-success-border)',
              borderRadius: 13,
              padding: '13px 15px',
              display: 'flex',
              alignItems: 'center',
              gap: 12,
            }}
          >
            <div
              style={{
                width: 42,
                height: 42,
                borderRadius: 11,
                background: '#16a34a',
                color: '#fff',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: 20,
                fontWeight: 900,
                flexShrink: 0,
              }}
            >
              ✓
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div
                style={{
                  fontSize: 14,
                  fontWeight: 900,
                  color: 'var(--badge-success-text)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
                title={doneInfo.fileName}
              >
                {doneInfo.fileName}
              </div>
              <div style={{ fontSize: 11, color: 'var(--text)', opacity: 0.85, marginTop: 2 }}>
                Dosya başarıyla kaydedildi ve kullanıma hazır.
              </div>
            </div>
          </div>

          {/* Özet Metrikler */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
            <div
              style={{
                background: 'var(--panel)',
                border: '1px solid var(--border)',
                borderRadius: 10,
                padding: '9px 11px',
              }}
            >
              <div style={{ fontSize: 10, color: 'var(--muted)' }}>Dosya Boyutu</div>
              <div
                className="tech-mono"
                style={{ fontSize: 13, fontWeight: 800, color: 'var(--text-bright)', marginTop: 2 }}
              >
                {doneInfo.size > 0 ? formatBytes(doneInfo.size) : '—'}
              </div>
            </div>
            <div
              style={{
                background: 'var(--panel)',
                border: '1px solid var(--border)',
                borderRadius: 10,
                padding: '9px 11px',
              }}
            >
              <div style={{ fontSize: 10, color: 'var(--muted)' }}>Geçen Süre</div>
              <div
                className="tech-mono"
                style={{ fontSize: 13, fontWeight: 800, color: 'var(--text-bright)', marginTop: 2 }}
              >
                {formatDurationSec(doneInfo.elapsedSec)}
              </div>
            </div>
            <div
              style={{
                background: 'var(--panel)',
                border: '1px solid var(--border)',
                borderRadius: 10,
                padding: '9px 11px',
              }}
            >
              <div style={{ fontSize: 10, color: 'var(--muted)' }}>Ort. Hız</div>
              <div
                className="tech-mono"
                style={{ fontSize: 13, fontWeight: 800, color: '#10b981', marginTop: 2 }}
              >
                {doneInfo.avgSpeedBytesPerSec > 0
                  ? `${formatBytes(doneInfo.avgSpeedBytesPerSec)}/s`
                  : '—'}
              </div>
            </div>
          </div>

          {/* Kayıt Yolu + Kopyala */}
          <div
            style={{
              background: 'var(--panel)',
              border: '1px solid var(--border)',
              borderRadius: 10,
              padding: '9px 11px',
              display: 'flex',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <div
              className="tech-mono"
              style={{
                flex: 1,
                fontSize: 11,
                color: 'var(--muted)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
              title={doneInfo.filePath}
            >
              📁 {doneInfo.filePath}
            </div>
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(doneInfo.filePath);
                setCopiedPath(true);
                setTimeout(() => setCopiedPath(false), 1500);
              }}
              style={{
                fontSize: 10.5,
                fontWeight: 700,
                padding: '4px 8px',
                borderRadius: 6,
                border: '1px solid var(--border)',
                background: 'var(--panel-2)',
                color: copiedPath ? '#22c55e' : 'var(--text)',
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              {copiedPath ? '✓ Kopyalandı' : 'Yolu Kopyala'}
            </button>
          </div>

          {/* Arşiv Çıkarma veya SHA-256 Sonucu */}
          {extractState.message && (
            <div
              style={{
                fontSize: 11.5,
                padding: '8px 11px',
                borderRadius: 9,
                background: extractState.ok ? 'var(--badge-success-bg)' : 'var(--panel-2)',
                border: '1px solid var(--border)',
                color: extractState.ok ? 'var(--badge-success-text)' : 'var(--text)',
              }}
            >
              📦 {extractState.message}
            </div>
          )}

          {hashState.value && (
            <div
              style={{
                background: 'var(--panel)',
                border: '1px solid var(--border)',
                borderRadius: 9,
                padding: '8px 10px',
                display: 'flex',
                alignItems: 'center',
                gap: 8,
              }}
            >
              <span style={{ fontSize: 10, fontWeight: 800, color: 'var(--muted)' }}>SHA-256:</span>
              <code
                className="tech-mono"
                style={{
                  flex: 1,
                  fontSize: 10,
                  color: 'var(--text-bright)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {hashState.value}
              </code>
              <button
                type="button"
                onClick={() => navigator.clipboard?.writeText(hashState.value)}
                style={{
                  fontSize: 10,
                  padding: '3px 7px',
                  borderRadius: 6,
                  border: '1px solid var(--border)',
                  background: 'var(--panel-2)',
                  color: 'var(--text)',
                  cursor: 'pointer',
                }}
              >
                Kopyala
              </button>
            </div>
          )}

          <div style={{ flex: 1 }} />

          {/* Hızlı Eylem Butonları */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                onClick={() => {
                  if (doneInfo.filePath) window.api?.openFile?.(doneInfo.filePath);
                  window.api?.closeDialog?.();
                }}
                style={{
                  flex: 1.4,
                  padding: '10px 14px',
                  borderRadius: 10,
                  border: 0,
                  background: 'linear-gradient(135deg, var(--accent-from), var(--accent-to))',
                  color: '#fff',
                  fontSize: 12.5,
                  fontWeight: 900,
                  cursor: 'pointer',
                }}
              >
                ▶ Dosyayı Aç
              </button>
              <button
                type="button"
                onClick={() => {
                  if (doneInfo.filePath) window.api?.showInFolder?.(doneInfo.filePath);
                  window.api?.closeDialog?.();
                }}
                style={{
                  flex: 1.2,
                  padding: '10px 12px',
                  borderRadius: 10,
                  border: '1px solid var(--border)',
                  background: 'var(--panel-2)',
                  color: 'var(--text-bright)',
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                📂 Klasörde Göster
              </button>
            </div>

            <div style={{ display: 'flex', gap: 8 }}>
              {isDoneArchive && (
                <button
                  type="button"
                  disabled={extractState.loading}
                  onClick={handleExtractDoneArchive}
                  style={{
                    flex: 1,
                    padding: '8px 10px',
                    borderRadius: 9,
                    border: '1px solid var(--border)',
                    background: 'var(--panel)',
                    color: 'var(--text)',
                    fontSize: 11.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  📦 {extractState.loading ? 'Çıkarılıyor...' : 'Arşivi Çıkar'}
                </button>
              )}
              <button
                type="button"
                disabled={hashState.loading}
                onClick={handleComputeDoneHash}
                style={{
                  flex: 1,
                  padding: '8px 10px',
                  borderRadius: 9,
                  border: '1px solid var(--border)',
                  background: 'var(--panel)',
                  color: 'var(--text)',
                  fontSize: 11.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                🔐 {hashState.loading ? 'Hesaplanıyor...' : 'SHA-256 Doğrula'}
              </button>
              <button
                type="button"
                onClick={() => window.api?.closeDialog?.()}
                style={{
                  padding: '8px 16px',
                  borderRadius: 9,
                  border: '1px solid var(--border)',
                  background: 'transparent',
                  color: 'var(--muted)',
                  fontSize: 11.5,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Kapat
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(<DialogApp />);
