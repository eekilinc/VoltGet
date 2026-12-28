import { useEffect, useRef, useState } from 'react';
import {
  Archive,
  Download,
  Folder,
  Layers,
  Link2,
  Music,
  Plus,
  Sparkles,
  Video,
  X,
  Gauge,
  FileCheck,
  AlertCircle,
  Loader2,
  ClipboardPaste,
  ChevronDown,
  ChevronUp,
  Globe,
  ShieldCheck,
} from './icons';
import { useAppSettings } from '../context/AppSettingsContext';
import { useToast } from '../context/ToastContext';
import { parseBatchInput } from '../utils/batch';
import { formatBytes } from '../utils/speed';

type Format = {
  id: string;
  ext: string;
  resolution: string;
  height: number;
  filesize: number;
  tbr: number;
  note: string;
  isAudioOnly?: boolean;
};

type Info = {
  title: string;
  thumbnail: string;
  duration: number;
  uploader: string;
  extractor: string;
  isLive?: boolean;
  debridUrl?: string;
  debridProvider?: string;
  subtitles?: Array<{ lang: string; name: string; auto?: boolean }>;
  audioLanguages?: Array<{ lang: string; label: string; formatId: string }>;
  formats: Format[];
};

interface NewDownloadModalProps {
  isOpen: boolean;
  onClose: () => void;
  outDir: string;
  initialUrl?: string;
  initialMode?: 'single' | 'batch' | 'grabber';
  initialGrabCategory?: string;
  onStartDownload: (opts: any) => Promise<any>;
}

export default function NewDownloadModal({
  isOpen,
  onClose,
  outDir,
  initialUrl = '',
  initialMode = 'single',
  initialGrabCategory = 'all',
  onStartDownload,
}: NewDownloadModalProps) {
  const { t } = useAppSettings();
  const toast = useToast();
  const [panelMode, setPanelMode] = useState<'single' | 'batch' | 'grabber'>(initialMode);
  const [url, setUrl] = useState(initialUrl);
  const [batchText, setBatchText] = useState('');
  // Akıllı Link Yakalayıcı (Grabber) durumu
  const [grabUrl, setGrabUrl] = useState('');
  const [grabLoading, setGrabLoading] = useState(false);
  const [grabResult, setGrabResult] = useState<{
    pageUrl: string;
    pageTitle: string;
    sourceType: string;
    items: Array<{ url: string; name: string; ext: string; category: string; size?: number }>;
  } | null>(null);
  const [grabCategory, setGrabCategory] = useState<string>('all');
  const [grabSearch, setGrabSearch] = useState<string>('');
  const [selectedGrabUrls, setSelectedGrabUrls] = useState<Set<string>>(new Set());
  const [grabAdding, setGrabAdding] = useState(false);
  const [info, setInfo] = useState<Info | null>(null);
  const [selectedFormat, setSelectedFormat] = useState<string>('');
  const [asAudio, setAsAudio] = useState(false);
  const [formatTab, setFormatTab] = useState<'video' | 'audio'>('video');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [speedLimitKB, setSpeedLimitKB] = useState(0);
  const [starting, setStarting] = useState(false);
  const [batchAdding, setBatchAdding] = useState(false);
  const [segments, setSegments] = useState<number>(8);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [mirrorUrlsText, setMirrorUrlsText] = useState('');
  const [expectedHash, setExpectedHash] = useState('');
  const [hashAlgorithm, setHashAlgorithm] = useState<
    'crc32' | 'md5' | 'sha1' | 'sha256' | 'sha512'
  >('sha256');
  const [useDebrid, setUseDebrid] = useState(false);
  const [targetDir, setTargetDir] = useState(outDir);
  // Paket 2: Video Seçenekleri
  const [clipStart, setClipStart] = useState('');
  const [clipEnd, setClipEnd] = useState('');
  const [subtitleLang, setSubtitleLang] = useState('none');
  const [embedSubtitles, setEmbedSubtitles] = useState(true);
  const [subtitleOnly, setSubtitleOnly] = useState(false);
  const [audioLang, setAudioLang] = useState('');
  const [container, setContainer] = useState<'mp4' | 'mkv' | 'webm'>('mp4');
  const [embedThumbnail, setEmbedThumbnail] = useState(false);
  // Paket 3: Uzak ZIP Seçici Önizleme
  const [zipLoading, setZipLoading] = useState(false);
  const [zipInfo, setZipInfo] = useState<{
    url: string;
    totalSize: number;
    entries: Array<{
      name: string;
      compressedSize: number;
      uncompressedSize: number;
      compressionMethod: number;
      localHeaderOffset: number;
      crc32: number;
      isDirectory: boolean;
    }>;
  } | null>(null);
  const [selectedZipNames, setSelectedZipNames] = useState<Set<string>>(new Set());
  const [zipDownloading, setZipDownloading] = useState(false);
  // BitTorrent / Magnet önizleme & seçici dosya indirme
  const [torrentLoading, setTorrentLoading] = useState(false);
  const [torrentInfo, setTorrentInfo] = useState<{
    kind: 'magnet' | 'torrent';
    name: string;
    infoHash: string;
    totalSize?: number;
    trackers?: string[];
    aria2Installed: boolean;
    files: Array<{ index: number; path: string; length: number }>;
  } | null>(null);
  const [selectedTorrentIndices, setSelectedTorrentIndices] = useState<Set<number>>(new Set());
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setTargetDir(outDir);
  }, [outDir]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (isOpen) {
      setTargetDir(outDir);
      setPanelMode(initialMode || 'single');
      if (initialMode === 'grabber' && initialUrl) {
        setGrabUrl(initialUrl);
        setGrabCategory(initialGrabCategory || 'all');
        void handleGrabScan(initialUrl, initialGrabCategory || 'all');
      } else if (initialUrl) {
        setUrl(initialUrl);
        analyze(initialUrl);
      } else {
        // Auto-check clipboard for link
        window.api
          ?.readClipboard?.()
          .then((text: string) => {
            if (
              text &&
              (text.startsWith('http://') ||
                text.startsWith('https://') ||
                text.startsWith('magnet:?'))
            ) {
              setUrl(text);
            }
          })
          .catch(() => {});
      }
      setTimeout(() => inputRef.current?.focus(), 80);
    } else {
      setError('');
      setLoading(false);
      setStarting(false);
      setTorrentInfo(null);
      setSelectedTorrentIndices(new Set());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, initialUrl, initialMode, initialGrabCategory]);

  if (!isOpen) return null;

  async function analyze(targetUrl?: string) {
    const u = (targetUrl || url).trim();
    if (!u) return;
    if (/^magnet:\?|\.torrent($|\?)/i.test(u)) {
      await handleInspectTorrent(u);
      return;
    }
    if (!window.api) {
      setError(t('apiMissing') || 'API not available');
      return;
    }
    setError('');
    setInfo(null);
    setTorrentInfo(null);
    setSelectedTorrentIndices(new Set());
    setLoading(true);
    try {
      const r = await window.api.analyzeUrl(u);
      setInfo(r);
      const bestMp4 =
        r.formats?.find((f: Format) => !f.isAudioOnly && f.height > 0) || r.formats?.[0];
      setSelectedFormat(bestMp4?.id || '');
      setAsAudio(false);
    } catch (e: any) {
      setError(String(e?.message || e).slice(0, 400));
    } finally {
      setLoading(false);
    }
  }

  async function handleStart() {
    if (!url.trim() || starting) return;
    if (torrentInfo && torrentInfo.files.length > 0 && selectedTorrentIndices.size === 0) {
      setError('Lütfen torrent içinden en az bir dosya seçin.');
      return;
    }
    setStarting(true);
    try {
      const chosenFormat = info?.formats?.find(f => f.id === selectedFormat);
      const mirrors = mirrorUrlsText
        .split(/\r?\n/)
        .map(s => s.trim())
        .filter(s => s.startsWith('http://') || s.startsWith('https://'));

      const resolvedDownloadUrl = info?.debridUrl || url.trim();
      const selectedTorrentFiles =
        torrentInfo &&
        torrentInfo.files.length > 0 &&
        selectedTorrentIndices.size > 0 &&
        selectedTorrentIndices.size < torrentInfo.files.length
          ? Array.from(selectedTorrentIndices).sort((a, b) => a - b)
          : undefined;
      await onStartDownload({
        url: resolvedDownloadUrl,
        isHttp: info?.debridUrl ? true : undefined,
        filename: info?.debridUrl ? info.title : undefined,
        mirrors: mirrors.length ? mirrors : undefined,
        expectedHash: expectedHash.trim() ? expectedHash.trim() : undefined,
        hashAlgorithm: expectedHash.trim() ? hashAlgorithm : undefined,
        selectedTorrentFiles,
        formatId: asAudio ? undefined : selectedFormat,
        outDir: targetDir || outDir,
        asAudio,
        isAudioOnly: chosenFormat?.isAudioOnly,
        title: info?.title || torrentInfo?.name,
        speedLimitKB: speedLimitKB > 0 ? speedLimitKB : undefined,
        segments,
        clipStart: clipStart.trim() || undefined,
        clipEnd: clipEnd.trim() || undefined,
        subtitleLang: subtitleLang !== 'none' ? subtitleLang : undefined,
        embedSubtitles: subtitleLang !== 'none' && !subtitleOnly ? embedSubtitles : undefined,
        subtitleOnly: subtitleOnly || undefined,
        audioLang: audioLang || undefined,
        container: !asAudio ? container : undefined,
        embedThumbnail: embedThumbnail || undefined,
        isLive: info?.isLive || undefined,
        useDebrid: info?.debridUrl ? false : useDebrid || undefined,
      });
      toast.success(t('statusDownloading') || 'İndirme kuyruğa eklendi');
      onClose();
    } catch (e: any) {
      setError(String(e?.message || e));
    } finally {
      setStarting(false);
    }
  }

  async function handleBatchAdd() {
    const parsed = parseBatchInput(batchText);
    if (!parsed.length) {
      toast.warning('Geçerli URL bulunamadı');
      return;
    }
    setBatchAdding(true);
    try {
      for (const itemUrl of parsed) {
        await onStartDownload({
          url: itemUrl,
          asAudio,
          outDir: targetDir || outDir,
          speedLimitKB: speedLimitKB > 0 ? speedLimitKB : undefined,
          segments,
        });
      }
      toast.success(`${parsed.length} indirme kuyruğa eklendi`);
      onClose();
    } catch (e: any) {
      toast.error(String(e?.message || e));
    } finally {
      setBatchAdding(false);
    }
  }

  async function handlePaste() {
    try {
      const clip = await window.api?.readClipboard?.();
      if (clip) {
        setUrl(clip);
        analyze(clip);
      }
    } catch {}
  }

  async function handleInspectZip() {
    const u = url.trim();
    if (!u || !window.api?.inspectRemoteZip) return;
    setError('');
    setZipLoading(true);
    setZipInfo(null);
    try {
      const res = await window.api.inspectRemoteZip(u);
      setZipInfo(res);
      setSelectedZipNames(new Set(res.entries.map(e => e.name)));
      toast.success(`ZIP içinde ${res.entries.length} dosya bulundu`);
    } catch (e: any) {
      setError(`Uzak ZIP önizlenemedi: ${String(e?.message || e)}`);
    } finally {
      setZipLoading(false);
    }
  }

  async function handleDownloadSelectedZip() {
    if (!zipInfo || selectedZipNames.size === 0 || zipDownloading) return;
    setZipDownloading(true);
    setError('');
    try {
      const picked = zipInfo.entries.filter(e => selectedZipNames.has(e.name));
      const res = await window.api.downloadRemoteZipEntries({
        url: zipInfo.url,
        entries: picked,
        outDir: targetDir || outDir,
      });
      toast.success(`${res.count} dosya ZIP arşivinden seçilerek indirildi`);
      onClose();
    } catch (e: any) {
      setError(`ZIP dosyaları indirilemedi: ${String(e?.message || e)}`);
    } finally {
      setZipDownloading(false);
    }
  }

  async function handleGrabScan(targetUrl?: string, forcedCat?: string) {
    const u = (targetUrl ?? grabUrl).trim();
    if (!u || !window.api?.grabLinksFromUrl) return;
    setError('');
    setGrabLoading(true);
    setGrabResult(null);
    try {
      const res = await window.api.grabLinksFromUrl(u);
      setGrabResult(res);
      const catFilter = forcedCat ?? grabCategory;
      const matching = res.items.filter(it => catFilter === 'all' || it.category === catFilter);
      setSelectedGrabUrls(new Set(matching.map(it => it.url)));
      if (res.items.length === 0) {
        toast.warning('Bu sayfada indirilebilir dosya bağlantısı bulunamadı');
      } else {
        toast.success(`${res.items.length} indirilebilir dosya bulundu`);
      }
    } catch (e: any) {
      setError(`Sayfa taranamadı: ${String(e?.message || e)}`);
    } finally {
      setGrabLoading(false);
    }
  }

  async function handleGrabEnqueue() {
    if (!grabResult || selectedGrabUrls.size === 0 || grabAdding) return;
    setGrabAdding(true);
    try {
      const picked = grabResult.items.filter(it => selectedGrabUrls.has(it.url));
      for (const item of picked) {
        await onStartDownload({
          url: item.url,
          title: item.name,
          filename: item.name,
          outDir: targetDir || outDir,
          speedLimitKB: speedLimitKB > 0 ? speedLimitKB : undefined,
          segments,
        });
      }
      toast.success(`${picked.length} dosya kuyruğa eklendi`);
      onClose();
    } catch (e: any) {
      toast.error(String(e?.message || e));
    } finally {
      setGrabAdding(false);
    }
  }

  const filteredGrabItems =
    grabResult?.items.filter(it => {
      if (grabCategory !== 'all' && it.category !== grabCategory) return false;
      if (
        grabSearch.trim() &&
        !it.name.toLowerCase().includes(grabSearch.trim().toLowerCase()) &&
        !it.ext.toLowerCase().includes(grabSearch.trim().toLowerCase())
      ) {
        return false;
      }
      return true;
    }) || [];

  async function handleInspectTorrent(targetSource?: string) {
    const src = (targetSource ?? url).trim();
    if (!src || !window.api?.inspectTorrent) return;
    setError('');
    setInfo(null);
    setZipInfo(null);
    setTorrentLoading(true);
    setTorrentInfo(null);
    try {
      const res = await window.api.inspectTorrent(src);
      if (!res?.ok) {
        setError(`Torrent incelenemedi: ${res?.error || 'Bilinmeyen hata'}`);
        return;
      }
      const files = Array.isArray(res.files) ? res.files : [];
      setTorrentInfo({
        kind: res.kind === 'magnet' ? 'magnet' : 'torrent',
        name: res.name || 'Torrent',
        infoHash: res.infoHash || '',
        totalSize: typeof res.totalSize === 'number' ? res.totalSize : undefined,
        trackers: Array.isArray(res.trackers) ? res.trackers : [],
        aria2Installed: !!res.aria2Installed,
        files,
      });
      setSelectedTorrentIndices(new Set(files.map((f: any) => Number(f.index))));
      if (files.length > 0) {
        toast.success(`Torrent içinde ${files.length} dosya bulundu`);
      } else {
        toast.success(`Magnet bağlantısı çözümlendi: ${res.name || 'Torrent'}`);
      }
    } catch (e: any) {
      setError(`Torrent incelenemedi: ${String(e?.message || e)}`);
    } finally {
      setTorrentLoading(false);
    }
  }

  async function handlePickTorrentFile() {
    try {
      const picked = await window.api?.selectTorrentFile?.();
      if (picked) {
        setUrl(picked);
        await handleInspectTorrent(picked);
      }
    } catch (e: any) {
      setError(String(e?.message || e));
    }
  }

  const looksLikeZip = /\.zip($|\?)/i.test(url.trim());
  const looksLikeTorrent = /^magnet:\?|\.torrent($|\?)/i.test(url.trim());
  const videoFormats = info?.formats?.filter(f => !f.isAudioOnly && f.height > 0) || [];
  const audioFormats = info?.formats?.filter(f => f.isAudioOnly) || [];

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        background: 'rgba(5, 7, 13, 0.75)',
        backdropFilter: 'blur(8px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
        animation: 'fadeIn 0.15s ease',
      }}
      onClick={e => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: 680,
          background: 'var(--panel)',
          border: '1px solid var(--border-2)',
          borderRadius: 16,
          boxShadow: '0 25px 60px -15px rgba(0, 0, 0, 0.7), 0 0 0 1px rgba(255, 255, 255, 0.08)',
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
          maxHeight: '90vh',
        }}
      >
        {/* Modal Başlık */}
        <div
          style={{
            padding: '16px 20px',
            borderBottom: '1px solid var(--border)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            background: 'var(--panel-2)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div
              style={{
                width: 32,
                height: 32,
                borderRadius: 8,
                background: 'color-mix(in srgb, var(--accent-solid) 15%, transparent)',
                color: 'var(--accent-solid)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Download size={18} />
            </div>
            <div>
              <div style={{ fontWeight: 800, fontSize: 15, color: 'var(--text-bright)' }}>
                {t('singleLinkDownload') || 'Yeni İndirme Ekle'}
              </div>
              <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                Çok parçalı hızlı indirme ve yt-dlp medya desteği
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <div
              style={{
                display: 'flex',
                background: 'var(--panel-3)',
                padding: 3,
                borderRadius: 8,
                border: '1px solid var(--border)',
              }}
            >
              <button
                type="button"
                onClick={() => setPanelMode('single')}
                style={{
                  padding: '4px 10px',
                  borderRadius: 6,
                  border: 0,
                  fontSize: 11,
                  fontWeight: 700,
                  background: panelMode === 'single' ? 'var(--accent-solid)' : 'transparent',
                  color: panelMode === 'single' ? '#fff' : 'var(--muted)',
                }}
              >
                {t('singleLinkDownload') || 'Tekli'}
              </button>
              <button
                type="button"
                onClick={() => setPanelMode('batch')}
                style={{
                  padding: '4px 10px',
                  borderRadius: 6,
                  border: 0,
                  fontSize: 11,
                  fontWeight: 700,
                  background: panelMode === 'batch' ? 'var(--accent-solid)' : 'transparent',
                  color: panelMode === 'batch' ? '#fff' : 'var(--muted)',
                }}
              >
                {t('batchExtractor') || 'Toplu (Batch)'}
              </button>
              <button
                type="button"
                onClick={() => setPanelMode('grabber')}
                style={{
                  padding: '4px 10px',
                  borderRadius: 6,
                  border: 0,
                  fontSize: 11,
                  fontWeight: 700,
                  background: panelMode === 'grabber' ? 'var(--accent-solid)' : 'transparent',
                  color: panelMode === 'grabber' ? '#fff' : 'var(--muted)',
                }}
              >
                🔗 Link Tara
              </button>
            </div>

            <button
              type="button"
              onClick={onClose}
              style={{
                background: 'transparent',
                border: 0,
                color: 'var(--muted)',
                padding: 6,
                borderRadius: 8,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Modal Gövde */}
        <div
          style={{
            padding: 20,
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
          }}
        >
          {panelMode === 'single' ? (
            <>
              {/* URL Giriş Alanı */}
              <div>
                <label
                  style={{
                    display: 'block',
                    fontSize: 11,
                    fontWeight: 700,
                    color: 'var(--muted)',
                    marginBottom: 6,
                    textTransform: 'uppercase',
                    letterSpacing: '0.04em',
                  }}
                >
                  {t('pasteLink') || 'İndirme Bağlantısı'}
                </label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <div style={{ position: 'relative', flex: 1 }}>
                    <input
                      ref={inputRef}
                      type="text"
                      value={url}
                      onChange={e => setUrl(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter') analyze();
                      }}
                      placeholder="https://... doğrudan dosya veya video bağlantısı"
                      style={{
                        width: '100%',
                        padding: '10px 12px 10px 36px',
                        borderRadius: 10,
                        fontSize: 13,
                        background: 'var(--panel-2)',
                        border: '1px solid var(--border)',
                        color: 'var(--text-bright)',
                      }}
                    />
                    <Link2
                      size={16}
                      style={{
                        position: 'absolute',
                        left: 12,
                        top: '50%',
                        transform: 'translateY(-50%)',
                        color: 'var(--muted)',
                      }}
                    />
                  </div>

                  <button
                    type="button"
                    onClick={handlePaste}
                    title="Panodan Yapıştır"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '0 12px',
                      background: 'var(--panel-2)',
                      border: '1px solid var(--border)',
                      borderRadius: 10,
                      color: 'var(--text)',
                      fontSize: 12,
                      fontWeight: 600,
                    }}
                  >
                    <ClipboardPaste size={15} />
                    <span>Yapıştır</span>
                  </button>

                  <button
                    type="button"
                    onClick={handlePickTorrentFile}
                    title="Bilgisayardan .torrent dosyası seç"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 5,
                      padding: '0 10px',
                      background: 'var(--panel-2)',
                      border: '1px solid var(--border)',
                      borderRadius: 10,
                      color: 'var(--text)',
                      fontSize: 12,
                      fontWeight: 600,
                    }}
                  >
                    <Folder size={14} />
                    <span>.torrent</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => analyze()}
                    disabled={loading || torrentLoading || !url.trim()}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '0 16px',
                      background: 'var(--accent-solid)',
                      border: 0,
                      borderRadius: 10,
                      color: '#fff',
                      fontSize: 12,
                      fontWeight: 700,
                    }}
                  >
                    {loading || torrentLoading ? (
                      <Loader2 size={15} style={{ animation: 'spin 1s linear infinite' }} />
                    ) : (
                      <Sparkles size={15} />
                    )}
                    <span>
                      {loading || torrentLoading
                        ? t('scanningState') || 'Analiz...'
                        : looksLikeTorrent
                          ? 'Torrent Önizle'
                          : t('analyzeBtn') || 'Analiz Et'}
                    </span>
                  </button>

                  {looksLikeZip && (
                    <button
                      type="button"
                      onClick={handleInspectZip}
                      disabled={zipLoading || !url.trim()}
                      title="Tüm ZIP'i indirmeden içindeki dosyaları gör ve seçerek indir"
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        padding: '0 12px',
                        background: 'var(--panel-2)',
                        border: '1px solid var(--accent-solid)',
                        borderRadius: 10,
                        color: 'var(--accent-solid)',
                        fontSize: 12,
                        fontWeight: 700,
                      }}
                    >
                      {zipLoading ? (
                        <Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} />
                      ) : (
                        <Archive size={14} />
                      )}
                      <span>ZIP Önizle</span>
                    </button>
                  )}
                </div>
              </div>

              {/* BitTorrent / Magnet Seçici Dosya Önizlemesi */}
              {torrentInfo && (
                <div
                  style={{
                    background: 'var(--panel-2)',
                    border: '1px solid var(--accent-solid)',
                    borderRadius: 12,
                    padding: 12,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      flexWrap: 'wrap',
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div
                        style={{
                          fontSize: 12,
                          fontWeight: 800,
                          color: 'var(--text-bright)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                        title={torrentInfo.name}
                      >
                        🧲 {torrentInfo.name}
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 2 }}>
                        {torrentInfo.kind === 'magnet' ? 'Magnet Bağlantısı' : '.torrent Dosyası'}
                        {torrentInfo.totalSize ? ` • ${formatBytes(torrentInfo.totalSize)}` : ''}
                        {torrentInfo.infoHash
                          ? ` • Hash: ${torrentInfo.infoHash.slice(0, 12)}…`
                          : ''}
                      </div>
                    </div>
                    <span
                      style={{
                        fontSize: 11,
                        fontWeight: 700,
                        padding: '3px 8px',
                        borderRadius: 999,
                        background: torrentInfo.aria2Installed
                          ? 'rgba(16, 185, 129, 0.14)'
                          : 'rgba(239, 68, 68, 0.14)',
                        color: torrentInfo.aria2Installed ? '#10b981' : '#ef4444',
                      }}
                    >
                      {torrentInfo.aria2Installed ? '✓ aria2c hazır' : '✗ aria2c kurulu değil'}
                    </span>
                  </div>

                  {!torrentInfo.aria2Installed && (
                    <div
                      style={{
                        fontSize: 11,
                        color: '#f59e0b',
                        background: 'rgba(245, 158, 11, 0.1)',
                        border: '1px solid rgba(245, 158, 11, 0.25)',
                        borderRadius: 8,
                        padding: '6px 10px',
                      }}
                    >
                      BitTorrent indirmek için <code>aria2c</code> gereklidir: terminalde{' '}
                      <code>winget install aria2.aria2</code> çalıştırabilirsiniz.
                    </div>
                  )}

                  {torrentInfo.files.length > 0 ? (
                    <>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                        }}
                      >
                        <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text)' }}>
                          Seçili dosyalar: {selectedTorrentIndices.size}/{torrentInfo.files.length}{' '}
                          (
                          {formatBytes(
                            torrentInfo.files
                              .filter(f => selectedTorrentIndices.has(f.index))
                              .reduce((sum, f) => sum + (f.length || 0), 0)
                          )}
                          )
                        </div>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedTorrentIndices(
                                new Set(torrentInfo.files.map(f => f.index))
                              )
                            }
                            style={{
                              fontSize: 11,
                              padding: '3px 8px',
                              borderRadius: 6,
                              border: '1px solid var(--border)',
                              background: 'var(--panel-3)',
                              color: 'var(--text)',
                            }}
                          >
                            Tümünü Seç
                          </button>
                          <button
                            type="button"
                            onClick={() => setSelectedTorrentIndices(new Set())}
                            style={{
                              fontSize: 11,
                              padding: '3px 8px',
                              borderRadius: 6,
                              border: '1px solid var(--border)',
                              background: 'var(--panel-3)',
                              color: 'var(--text)',
                            }}
                          >
                            Temizle
                          </button>
                        </div>
                      </div>
                      <div
                        style={{
                          maxHeight: 165,
                          overflowY: 'auto',
                          border: '1px solid var(--border)',
                          borderRadius: 8,
                          background: 'var(--panel-3)',
                        }}
                      >
                        {torrentInfo.files.map(file => {
                          const checked = selectedTorrentIndices.has(file.index);
                          return (
                            <label
                              key={file.index}
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: 8,
                                padding: '6px 10px',
                                borderBottom: '1px solid var(--border)',
                                fontSize: 11,
                                cursor: 'pointer',
                              }}
                            >
                              <span
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: 8,
                                  minWidth: 0,
                                  overflow: 'hidden',
                                }}
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={e => {
                                    const next = new Set(selectedTorrentIndices);
                                    if (e.target.checked) next.add(file.index);
                                    else next.delete(file.index);
                                    setSelectedTorrentIndices(next);
                                  }}
                                />
                                <span
                                  style={{
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap',
                                  }}
                                  title={file.path}
                                >
                                  {file.path}
                                </span>
                              </span>
                              <span
                                style={{
                                  color: 'var(--muted)',
                                  fontFamily: 'var(--font-mono)',
                                  flexShrink: 0,
                                }}
                              >
                                {formatBytes(file.length)}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </>
                  ) : (
                    <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                      Magnet bağlantısının dosya listesi indirme başladığında eşlerden otomatik
                      alınır.
                    </div>
                  )}
                </div>
              )}

              {/* Uzak ZIP Seçici İndirme Listesi */}
              {zipInfo && (
                <div
                  style={{
                    background: 'var(--panel-2)',
                    border: '1px solid var(--accent-solid)',
                    borderRadius: 12,
                    padding: 12,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                    }}
                  >
                    <div style={{ fontSize: 12, fontWeight: 800, color: 'var(--text-bright)' }}>
                      📦 Uzak ZIP İçeriği ({selectedZipNames.size}/{zipInfo.entries.length} seçili •{' '}
                      {formatBytes(zipInfo.totalSize)})
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedZipNames(new Set(zipInfo.entries.map(e => e.name)))
                        }
                        style={{
                          fontSize: 11,
                          padding: '3px 8px',
                          borderRadius: 6,
                          border: '1px solid var(--border)',
                          background: 'var(--panel-3)',
                          color: 'var(--text)',
                        }}
                      >
                        Tümünü Seç
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedZipNames(new Set())}
                        style={{
                          fontSize: 11,
                          padding: '3px 8px',
                          borderRadius: 6,
                          border: '1px solid var(--border)',
                          background: 'var(--panel-3)',
                          color: 'var(--text)',
                        }}
                      >
                        Temizle
                      </button>
                    </div>
                  </div>
                  <div
                    style={{
                      maxHeight: 160,
                      overflowY: 'auto',
                      border: '1px solid var(--border)',
                      borderRadius: 8,
                      background: 'var(--panel-3)',
                    }}
                  >
                    {zipInfo.entries.map(entry => {
                      const checked = selectedZipNames.has(entry.name);
                      return (
                        <label
                          key={entry.name}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                            padding: '6px 10px',
                            borderBottom: '1px solid var(--border)',
                            fontSize: 11,
                            cursor: 'pointer',
                          }}
                        >
                          <span
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 8,
                              minWidth: 0,
                              overflow: 'hidden',
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={e => {
                                const next = new Set(selectedZipNames);
                                if (e.target.checked) next.add(entry.name);
                                else next.delete(entry.name);
                                setSelectedZipNames(next);
                              }}
                            />
                            <span
                              style={{
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                              title={entry.name}
                            >
                              {entry.name}
                            </span>
                          </span>
                          <span
                            className="tech-mono"
                            style={{ color: 'var(--muted)', flexShrink: 0 }}
                          >
                            {formatBytes(entry.uncompressedSize)}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                  <button
                    type="button"
                    onClick={handleDownloadSelectedZip}
                    disabled={zipDownloading || selectedZipNames.size === 0}
                    style={{
                      alignSelf: 'flex-end',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '7px 14px',
                      borderRadius: 8,
                      border: 0,
                      background: 'var(--accent-solid)',
                      color: '#fff',
                      fontSize: 12,
                      fontWeight: 700,
                    }}
                  >
                    {zipDownloading ? (
                      <Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} />
                    ) : (
                      <Download size={14} />
                    )}
                    <span>
                      {zipDownloading
                        ? 'Çıkartılıyor...'
                        : `Seçili ${selectedZipNames.size} Dosyayı İndir`}
                    </span>
                  </button>
                </div>
              )}

              {/* Hata Mesajı */}
              {error && (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '10px 12px',
                    borderRadius: 10,
                    background: 'var(--badge-danger-bg)',
                    border: '1px solid var(--badge-danger-border)',
                    color: 'var(--badge-danger-text)',
                    fontSize: 12,
                  }}
                >
                  <AlertCircle size={16} style={{ flexShrink: 0 }} />
                  <div style={{ flex: 1, wordBreak: 'break-word' }}>{error}</div>
                </div>
              )}

              {/* Analiz Edilen Medya / Dosya Kartı */}
              {info && (
                <div
                  style={{
                    background: 'var(--panel-2)',
                    border: '1px solid var(--border)',
                    borderRadius: 12,
                    padding: 14,
                    display: 'flex',
                    gap: 14,
                  }}
                >
                  {info.thumbnail ? (
                    <img
                      src={info.thumbnail}
                      alt="Thumbnail"
                      style={{
                        width: 120,
                        height: 72,
                        objectFit: 'cover',
                        borderRadius: 8,
                        border: '1px solid var(--border)',
                        flexShrink: 0,
                      }}
                    />
                  ) : (
                    <div
                      style={{
                        width: 72,
                        height: 72,
                        borderRadius: 8,
                        background: 'var(--panel-3)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: 'var(--muted)',
                      }}
                    >
                      <Video size={28} />
                    </div>
                  )}

                  <div
                    style={{
                      flex: 1,
                      minWidth: 0,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                    }}
                  >
                    <div
                      style={{
                        fontSize: 13,
                        fontWeight: 700,
                        color: 'var(--text-bright)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        display: '-webkit-box',
                        WebkitLineClamp: 2,
                        WebkitBoxOrient: 'vertical',
                      }}
                    >
                      {info.title}
                    </div>
                    <div style={{ display: 'flex', gap: 10, fontSize: 11, color: 'var(--muted)' }}>
                      {info.uploader && <span>👤 {info.uploader}</span>}
                      {info.duration > 0 && (
                        <span>
                          ⏱ {Math.floor(info.duration / 60)}:
                          {String(info.duration % 60).padStart(2, '0')}
                        </span>
                      )}
                      {info.extractor && <span>🏷 {info.extractor}</span>}
                    </div>
                  </div>
                </div>
              )}

              {/* Format ve Kalite Seçimi */}
              {info && info.formats && info.formats.length > 0 && (
                <div>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      marginBottom: 8,
                    }}
                  >
                    <div
                      style={{
                        fontSize: 11,
                        fontWeight: 700,
                        color: 'var(--muted)',
                        textTransform: 'uppercase',
                      }}
                    >
                      {t('qualityAndFormatSelection') || 'Format ve Kalite'}
                    </div>

                    {/* Video vs Sadece Ses Sekmeleri */}
                    <div
                      style={{
                        display: 'flex',
                        background: 'var(--panel-3)',
                        padding: 2,
                        borderRadius: 6,
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setFormatTab('video');
                          setAsAudio(false);
                          const bestMp4 = videoFormats[0] || info.formats[0];
                          setSelectedFormat(bestMp4?.id || '');
                        }}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 5,
                          padding: '3px 8px',
                          borderRadius: 4,
                          border: 0,
                          fontSize: 10,
                          fontWeight: 700,
                          background: formatTab === 'video' ? 'var(--accent-solid)' : 'transparent',
                          color: formatTab === 'video' ? '#fff' : 'var(--muted)',
                        }}
                      >
                        <Video size={12} />
                        <span>Video</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setFormatTab('audio');
                          setAsAudio(true);
                          const bestAudio = audioFormats[0] || info.formats[0];
                          setSelectedFormat(bestAudio?.id || '');
                        }}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 5,
                          padding: '3px 8px',
                          borderRadius: 4,
                          border: 0,
                          fontSize: 10,
                          fontWeight: 700,
                          background: formatTab === 'audio' ? 'var(--accent-solid)' : 'transparent',
                          color: formatTab === 'audio' ? '#fff' : 'var(--muted)',
                        }}
                      >
                        <Music size={12} />
                        <span>{t('tabAudioOnly') || 'Sadece Ses'}</span>
                      </button>
                    </div>
                  </div>

                  <div
                    style={{
                      maxHeight: 150,
                      overflowY: 'auto',
                      border: '1px solid var(--border)',
                      borderRadius: 10,
                      background: 'var(--panel-2)',
                    }}
                  >
                    {(formatTab === 'video' ? videoFormats : audioFormats).map(f => {
                      const isSel = selectedFormat === f.id;
                      return (
                        <div
                          key={f.id}
                          onClick={() => setSelectedFormat(f.id)}
                          style={{
                            padding: '8px 12px',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            borderBottom: '1px solid var(--border)',
                            cursor: 'pointer',
                            background: isSel
                              ? 'color-mix(in srgb, var(--accent-solid) 16%, transparent)'
                              : 'transparent',
                            color: isSel ? 'var(--accent-solid)' : 'var(--text)',
                            fontSize: 12,
                          }}
                        >
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 8,
                              fontWeight: isSel ? 700 : 500,
                            }}
                          >
                            <span
                              style={{
                                textTransform: 'uppercase',
                                fontSize: 10,
                                padding: '2px 5px',
                                borderRadius: 4,
                                background: 'var(--panel-3)',
                              }}
                            >
                              {f.ext || 'mp4'}
                            </span>
                            <span>{f.resolution || f.note || f.id}</span>
                          </div>
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 10,
                              color: 'var(--muted)',
                              fontSize: 11,
                            }}
                            className="tech-mono"
                          >
                            {f.filesize
                              ? formatBytes(f.filesize)
                              : f.tbr
                                ? `${Math.round(f.tbr)} kbps`
                                : ''}
                            {isSel && <FileCheck size={14} color="var(--accent-solid)" />}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Paket 2: Video Kesit, Altyazı, Ses Dili, Kapsayıcı ve Kapak Resmi */}
              {info && info.extractor !== 'http' && (
                <div
                  style={{
                    background: 'var(--panel-2)',
                    border: '1px solid var(--border)',
                    borderRadius: 10,
                    padding: 12,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  <div
                    style={{
                      fontSize: 11,
                      fontWeight: 700,
                      color: 'var(--muted)',
                      textTransform: 'uppercase',
                    }}
                  >
                    ✂️ Video Seçenekleri (Kesit, Altyazı, Ses Dili, Kapsayıcı)
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
                    <div>
                      <div style={{ fontSize: 10, color: 'var(--muted)', marginBottom: 4 }}>
                        Kesit Başlangıç
                      </div>
                      <input
                        type="text"
                        value={clipStart}
                        onChange={e => setClipStart(e.target.value)}
                        placeholder="00:30"
                        style={{
                          width: '100%',
                          padding: '6px 8px',
                          borderRadius: 8,
                          background: 'var(--panel-3)',
                          border: '1px solid var(--border)',
                          color: 'var(--text)',
                          fontSize: 12,
                        }}
                      />
                    </div>
                    <div>
                      <div style={{ fontSize: 10, color: 'var(--muted)', marginBottom: 4 }}>
                        Kesit Bitiş
                      </div>
                      <input
                        type="text"
                        value={clipEnd}
                        onChange={e => setClipEnd(e.target.value)}
                        placeholder="02:15"
                        style={{
                          width: '100%',
                          padding: '6px 8px',
                          borderRadius: 8,
                          background: 'var(--panel-3)',
                          border: '1px solid var(--border)',
                          color: 'var(--text)',
                          fontSize: 12,
                        }}
                      />
                    </div>
                    <div>
                      <div style={{ fontSize: 10, color: 'var(--muted)', marginBottom: 4 }}>
                        Kapsayıcı
                      </div>
                      <select
                        value={container}
                        onChange={e => setContainer(e.target.value as 'mp4' | 'mkv' | 'webm')}
                        style={{
                          width: '100%',
                          padding: '6px 8px',
                          borderRadius: 8,
                          background: 'var(--panel-3)',
                          border: '1px solid var(--border)',
                          color: 'var(--text)',
                          fontSize: 12,
                        }}
                      >
                        <option value="mp4">MP4</option>
                        <option value="mkv">MKV</option>
                        <option value="webm">WEBM</option>
                      </select>
                    </div>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                    <div>
                      <div style={{ fontSize: 10, color: 'var(--muted)', marginBottom: 4 }}>
                        Altyazı
                      </div>
                      <select
                        value={subtitleLang}
                        onChange={e => setSubtitleLang(e.target.value)}
                        style={{
                          width: '100%',
                          padding: '6px 8px',
                          borderRadius: 8,
                          background: 'var(--panel-3)',
                          border: '1px solid var(--border)',
                          color: 'var(--text)',
                          fontSize: 12,
                        }}
                      >
                        <option value="none">Altyazı yok</option>
                        <option value="tr,en">Türkçe + İngilizce</option>
                        <option value="all">Tüm mevcut diller</option>
                        {(info.subtitles || []).map(s => (
                          <option key={s.lang} value={s.lang}>
                            {s.name} ({s.lang}){s.auto ? ' [Oto]' : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <div style={{ fontSize: 10, color: 'var(--muted)', marginBottom: 4 }}>
                        Ses Dili
                      </div>
                      <select
                        value={audioLang}
                        onChange={e => setAudioLang(e.target.value)}
                        style={{
                          width: '100%',
                          padding: '6px 8px',
                          borderRadius: 8,
                          background: 'var(--panel-3)',
                          border: '1px solid var(--border)',
                          color: 'var(--text)',
                          fontSize: 12,
                        }}
                      >
                        <option value="">Varsayılan ses</option>
                        {(info.audioLanguages || []).map(a => (
                          <option key={a.lang} value={a.lang}>
                            {a.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 11 }}>
                    <label
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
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
                            gap: 6,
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
                            gap: 6,
                            cursor: 'pointer',
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={subtitleOnly}
                            onChange={e => setSubtitleOnly(e.target.checked)}
                          />
                          <span>Sadece altyazı indir</span>
                        </label>
                      </>
                    )}
                  </div>
                </div>
              )}

              {/* İleri Seviye Seçenekler (Çoklu Bağlantı Parçaları & Hız Limiti) */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr',
                  gap: 12,
                  padding: 12,
                  borderRadius: 10,
                  background: 'var(--panel-2)',
                  border: '1px solid var(--border)',
                }}
              >
                <div>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 5,
                      fontSize: 11,
                      fontWeight: 700,
                      color: 'var(--muted)',
                      marginBottom: 6,
                    }}
                  >
                    <Layers size={13} />
                    <span>Çoklu Bağlantı Parça Sayısı</span>
                  </div>
                  <select
                    value={segments}
                    onChange={e => setSegments(parseInt(e.target.value) || 8)}
                    style={{
                      width: '100%',
                      padding: '7px 10px',
                      borderRadius: 8,
                      background: 'var(--panel-3)',
                      border: '1px solid var(--border)',
                      fontSize: 12,
                      color: 'var(--text)',
                    }}
                  >
                    <option value={1}>1 Bağlantı (Tek Parça)</option>
                    <option value={4}>4 Bağlantı (Standart)</option>
                    <option value={8}>8 Bağlantı (Turbo - Önerilen)</option>
                    <option value={16}>16 Bağlantı (Maksimum Hızlandırma)</option>
                    <option value={32}>32 Bağlantı (Ekstrem Hatlar)</option>
                  </select>
                </div>

                <div>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 5,
                      fontSize: 11,
                      fontWeight: 700,
                      color: 'var(--muted)',
                      marginBottom: 6,
                    }}
                  >
                    <Gauge size={13} />
                    <span>Hız Limiti</span>
                  </div>
                  <select
                    value={speedLimitKB}
                    onChange={e => setSpeedLimitKB(parseInt(e.target.value) || 0)}
                    style={{
                      width: '100%',
                      padding: '7px 10px',
                      borderRadius: 8,
                      background: 'var(--panel-3)',
                      border: '1px solid var(--border)',
                      fontSize: 12,
                      color: 'var(--text)',
                    }}
                  >
                    <option value={0}>⚡ Sınırsız (Tam Hat)</option>
                    <option value={1024}>1 MB/s</option>
                    <option value={2048}>2 MB/s</option>
                    <option value={5120}>5 MB/s</option>
                    <option value={10240}>10 MB/s</option>
                  </select>
                </div>
              </div>

              {/* İndirme Hedef Klasörü */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  fontSize: 11,
                  color: 'var(--muted)',
                  background: 'var(--panel-3)',
                  padding: '8px 12px',
                  borderRadius: 8,
                  border: '1px solid var(--border)',
                }}
              >
                <Folder size={14} style={{ flexShrink: 0 }} />
                <span style={{ fontWeight: 600 }}>Kayıt Yeri:</span>
                <span
                  style={{
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    flex: 1,
                  }}
                  className="tech-mono"
                  title={targetDir || outDir}
                >
                  {targetDir || outDir}
                </span>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      const picked = await window.api?.selectFolder?.();
                      if (picked) setTargetDir(picked);
                    } catch {}
                  }}
                  style={{
                    background: 'var(--panel-2)',
                    border: '1px solid var(--border)',
                    borderRadius: 6,
                    padding: '3px 8px',
                    color: 'var(--text)',
                    fontSize: 11,
                    fontWeight: 600,
                    flexShrink: 0,
                  }}
                >
                  {t('selectFolder') || 'Değiştir'}
                </button>
                <button
                  type="button"
                  onClick={() => window.api?.openFolder?.(targetDir || outDir)}
                  style={{
                    background: 'transparent',
                    border: 0,
                    color: 'var(--accent-solid)',
                    fontSize: 11,
                    fontWeight: 700,
                    flexShrink: 0,
                  }}
                >
                  {t('open') || 'Aç'}
                </button>
              </div>

              {/* Gelişmiş Seçenekler: Çoklu Ayna Linkler & Bütünlük Kontrolü (Checksum) */}
              <div
                style={{
                  background: 'var(--panel-2)',
                  border: '1px solid var(--border)',
                  borderRadius: 10,
                  overflow: 'hidden',
                }}
              >
                <div
                  onClick={() => setShowAdvanced(!showAdvanced)}
                  style={{
                    padding: '9px 12px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    cursor: 'pointer',
                    fontSize: 11,
                    fontWeight: 700,
                    color: 'var(--text)',
                    userSelect: 'none',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <ShieldCheck size={14} color="var(--accent-solid)" />
                    <span>Gelişmiş: Çoklu Ayna Kaynakları (Mirrors) & Bütünlük Kontrolü</span>
                  </div>
                  {showAdvanced ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                </div>

                {showAdvanced && (
                  <div
                    style={{
                      padding: '12px',
                      borderTop: '1px solid var(--border)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 12,
                      background: 'var(--panel-3)',
                    }}
                  >
                    {/* Ayna Linkler */}
                    <div>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          fontSize: 11,
                          fontWeight: 700,
                          color: 'var(--muted)',
                          marginBottom: 4,
                        }}
                      >
                        <Globe size={13} />
                        <span>Alternatif Ayna Linkler (Mirror URLs)</span>
                      </div>
                      <div style={{ fontSize: 10, color: 'var(--muted)', marginBottom: 6 }}>
                        İndirmeyi hızlandırmak veya kesintilere karşı korumak için aynı dosyanın
                        alternatif linklerini ekleyin (her satıra bir link).
                      </div>
                      <textarea
                        value={mirrorUrlsText}
                        onChange={e => setMirrorUrlsText(e.target.value)}
                        placeholder={
                          'https://mirror1.example.com/file.iso\nhttps://mirror2.example.com/file.iso'
                        }
                        rows={2}
                        style={{
                          width: '100%',
                          padding: '6px 10px',
                          borderRadius: 8,
                          background: 'var(--panel-2)',
                          border: '1px solid var(--border)',
                          fontSize: 11,
                          color: 'var(--text)',
                          fontFamily: 'monospace',
                        }}
                      />
                    </div>

                    {/* Checksum / Hash */}
                    <div>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          fontSize: 11,
                          fontWeight: 700,
                          color: 'var(--muted)',
                          marginBottom: 4,
                        }}
                      >
                        <ShieldCheck size={13} />
                        <span>Otomatik Dosya Bütünlük Doğrulama (Checksum)</span>
                      </div>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <select
                          value={hashAlgorithm}
                          onChange={e => setHashAlgorithm(e.target.value as any)}
                          style={{
                            padding: '6px 8px',
                            borderRadius: 8,
                            background: 'var(--panel-2)',
                            border: '1px solid var(--border)',
                            fontSize: 11,
                            fontWeight: 700,
                            color: 'var(--text)',
                          }}
                        >
                          <option value="sha256">SHA-256</option>
                          <option value="sha512">SHA-512</option>
                          <option value="sha1">SHA-1</option>
                          <option value="md5">MD5</option>
                          <option value="crc32">CRC32</option>
                        </select>
                        <input
                          type="text"
                          value={expectedHash}
                          onChange={e => setExpectedHash(e.target.value)}
                          placeholder="İsteğe bağlı beklenen hash değeri (ör: e3b0c44298fc1c149afb...)"
                          style={{
                            flex: 1,
                            padding: '6px 10px',
                            borderRadius: 8,
                            background: 'var(--panel-2)',
                            border: '1px solid var(--border)',
                            fontSize: 11,
                            color: 'var(--text)',
                            fontFamily: 'monospace',
                          }}
                        />
                      </div>
                    </div>

                    {/* Debrid ile Çöz */}
                    <label
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        fontSize: 11,
                        fontWeight: 600,
                        color: 'var(--text)',
                        cursor: 'pointer',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={useDebrid}
                        onChange={e => setUseDebrid(e.target.checked)}
                      />
                      <span>⚡ Debrid hesabı ile doğrudan yüksek hızlı linke çöz</span>
                    </label>
                  </div>
                )}
              </div>
            </>
          ) : panelMode === 'batch' ? (
            /* Batch / Toplu Mod */
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                {t('batchInstruction') ||
                  'İçinde bağlantılar geçen metin yapıştırın. Her satır ayrı bir indirme olarak kuyruğa eklenir.'}
              </div>
              <textarea
                value={batchText}
                onChange={e => setBatchText(e.target.value)}
                placeholder={t('batchPlaceholder') || 'https://...\nhttps://...'}
                rows={7}
                style={{
                  width: '100%',
                  padding: 12,
                  borderRadius: 10,
                  background: 'var(--panel-2)',
                  border: '1px solid var(--border)',
                  color: 'var(--text)',
                  fontSize: 12,
                  fontFamily: 'monospace',
                }}
              />
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    fontSize: 12,
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={asAudio}
                    onChange={e => setAsAudio(e.target.checked)}
                  />
                  <span>Tümünü MP3 / Ses Olarak İndir</span>
                </label>
                <div style={{ flex: 1 }} />
                <button
                  type="button"
                  onClick={async () => {
                    const r = await window.api?.importIdmList?.();
                    if (r && !r.canceled && r.items.length > 0) {
                      setBatchText(prev =>
                        [prev.trim(), ...r.items.map(x => x.url)].filter(Boolean).join('\n')
                      );
                      toast.success(`${r.items.length} bağlantı IDM/dosyadan eklendi`);
                    }
                  }}
                  style={{
                    padding: '6px 12px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    background: 'var(--panel-2)',
                    color: 'var(--text)',
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  📥 IDM (.ef2 / .txt) İçe Aktar
                </button>
              </div>
            </div>
          ) : (
            /* Akıllı Link Yakalayıcı (GitHub Releases, Hugging Face, Index of, Web Sayfası) */
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                GitHub Releases, Hugging Face, <code>Index of /</code> dizini veya herhangi bir web
                sayfasının adresini yapıştırın; tüm indirilebilir dosyaları kategorilere ayırıp
                listeler.
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  type="text"
                  value={grabUrl}
                  onChange={e => setGrabUrl(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') void handleGrabScan();
                  }}
                  placeholder="https://github.com/owner/repo/releases veya https://.../index/"
                  style={{
                    flex: 1,
                    padding: '9px 12px',
                    borderRadius: 10,
                    background: 'var(--panel-2)',
                    border: '1px solid var(--border)',
                    color: 'var(--text-bright)',
                    fontSize: 12,
                  }}
                />
                <button
                  type="button"
                  onClick={() => void handleGrabScan()}
                  disabled={grabLoading || !grabUrl.trim()}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '0 14px',
                    borderRadius: 10,
                    border: 0,
                    background: 'var(--accent-solid)',
                    color: '#fff',
                    fontSize: 12,
                    fontWeight: 700,
                  }}
                >
                  {grabLoading ? (
                    <Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} />
                  ) : (
                    <Sparkles size={14} />
                  )}
                  <span>{grabLoading ? 'Taranıyor...' : 'Sayfayı Tara'}</span>
                </button>
                <button
                  type="button"
                  disabled={grabLoading || !grabUrl.trim()}
                  onClick={async () => {
                    const u = grabUrl.trim();
                    if (!u || !window.api?.grabGallery) return;
                    setError('');
                    setGrabLoading(true);
                    setGrabResult(null);
                    try {
                      const res = await window.api.grabGallery(u);
                      if (!res.ok) {
                        setError(res.error || 'Galeri taranamadı');
                      } else {
                        const mapped = {
                          pageUrl: u,
                          pageTitle: `${res.title} (${res.source})`,
                          sourceType: 'webpage',
                          items: res.items.map(it => ({
                            url: it.url,
                            name: it.filename,
                            ext: it.filename.split('.').pop() || 'jpg',
                            category: it.kind === 'video' ? 'video' : 'image',
                          })),
                        };
                        setGrabResult(mapped);
                        setGrabCategory('all');
                        setSelectedGrabUrls(new Set(mapped.items.map(i => i.url)));
                        toast.success(
                          `Galeri tarandı (${res.source}): ${mapped.items.length} medya bulundu`
                        );
                      }
                    } catch (e: any) {
                      setError(String(e?.message || e));
                    } finally {
                      setGrabLoading(false);
                    }
                  }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '0 12px',
                    borderRadius: 10,
                    border: '1px solid var(--border)',
                    background: 'var(--panel-2)',
                    color: 'var(--text)',
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                  title="gallery-dl veya yerleşik yüksek çözünürlüklü galeri tarayıcısı"
                >
                  <span>🖼️ Galeri</span>
                </button>
              </div>

              {error && (
                <div
                  style={{
                    padding: '8px 10px',
                    borderRadius: 8,
                    background: 'var(--badge-danger-bg)',
                    color: 'var(--badge-danger-text)',
                    fontSize: 11,
                  }}
                >
                  {error}
                </div>
              )}

              {grabResult && (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                    background: 'var(--panel-2)',
                    border: '1px solid var(--border)',
                    borderRadius: 12,
                    padding: 12,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      flexWrap: 'wrap',
                    }}
                  >
                    <div style={{ fontSize: 12, fontWeight: 800, color: 'var(--text-bright)' }}>
                      {grabResult.sourceType === 'github'
                        ? '🐙 '
                        : grabResult.sourceType === 'huggingface'
                          ? '🤗 '
                          : grabResult.sourceType === 'directory'
                            ? '📂 '
                            : '🌐 '}
                      {grabResult.pageTitle} ({filteredGrabItems.length} dosya)
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedGrabUrls(new Set(filteredGrabItems.map(i => i.url)))
                        }
                        style={{
                          fontSize: 11,
                          padding: '3px 8px',
                          borderRadius: 6,
                          border: '1px solid var(--border)',
                          background: 'var(--panel-3)',
                          color: 'var(--text)',
                        }}
                      >
                        Görünürleri Seç
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedGrabUrls(new Set())}
                        style={{
                          fontSize: 11,
                          padding: '3px 8px',
                          borderRadius: 6,
                          border: '1px solid var(--border)',
                          background: 'var(--panel-3)',
                          color: 'var(--text)',
                        }}
                      >
                        Temizle
                      </button>
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    {[
                      ['all', 'Tümü'],
                      ['installer', 'Kurulum'],
                      ['archive', 'Arşiv'],
                      ['video', 'Video'],
                      ['audio', 'Ses'],
                      ['document', 'Belge'],
                      ['image', 'Görsel'],
                    ].map(([k, lbl]) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setGrabCategory(k)}
                        style={{
                          padding: '3px 8px',
                          borderRadius: 6,
                          border: '1px solid var(--border)',
                          background: grabCategory === k ? 'var(--accent-solid)' : 'var(--panel-3)',
                          color: grabCategory === k ? '#fff' : 'var(--muted)',
                          fontSize: 10.5,
                          fontWeight: 700,
                        }}
                      >
                        {lbl}
                      </button>
                    ))}
                    <input
                      type="text"
                      value={grabSearch}
                      onChange={e => setGrabSearch(e.target.value)}
                      placeholder="Filtrele (ör: .exe, 64)..."
                      style={{
                        flex: 1,
                        minWidth: 120,
                        padding: '4px 8px',
                        borderRadius: 6,
                        border: '1px solid var(--border)',
                        background: 'var(--panel-3)',
                        color: 'var(--text)',
                        fontSize: 11,
                      }}
                    />
                  </div>

                  <div
                    style={{
                      maxHeight: 200,
                      overflowY: 'auto',
                      border: '1px solid var(--border)',
                      borderRadius: 8,
                      background: 'var(--panel-3)',
                    }}
                  >
                    {filteredGrabItems.length === 0 ? (
                      <div
                        style={{
                          padding: 14,
                          textAlign: 'center',
                          fontSize: 11,
                          color: 'var(--muted)',
                        }}
                      >
                        Bu filtrede dosya yok.
                      </div>
                    ) : (
                      filteredGrabItems.map(it => {
                        const checked = selectedGrabUrls.has(it.url);
                        return (
                          <label
                            key={it.url}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 8,
                              padding: '6px 10px',
                              borderBottom: '1px solid var(--border)',
                              fontSize: 11,
                              cursor: 'pointer',
                            }}
                          >
                            <span
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 7,
                                minWidth: 0,
                                overflow: 'hidden',
                              }}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={e => {
                                  const next = new Set(selectedGrabUrls);
                                  if (e.target.checked) next.add(it.url);
                                  else next.delete(it.url);
                                  setSelectedGrabUrls(next);
                                }}
                              />
                              <span
                                style={{
                                  fontSize: 9.5,
                                  fontWeight: 800,
                                  padding: '1px 5px',
                                  borderRadius: 4,
                                  background: 'var(--panel-2)',
                                  color: 'var(--muted)',
                                  textTransform: 'uppercase',
                                  flexShrink: 0,
                                }}
                              >
                                {it.ext || 'file'}
                              </span>
                              <span
                                style={{
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                }}
                                title={it.url}
                              >
                                {it.name}
                              </span>
                            </span>
                            <span
                              className="tech-mono"
                              style={{ color: 'var(--muted)', flexShrink: 0 }}
                            >
                              {it.size ? formatBytes(it.size) : it.category}
                            </span>
                          </label>
                        );
                      })
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Modal Alt Kontroller */}
        <div
          style={{
            padding: '14px 20px',
            borderTop: '1px solid var(--border)',
            background: 'var(--panel-2)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'flex-end',
            gap: 10,
          }}
        >
          <button
            type="button"
            onClick={onClose}
            style={{
              padding: '8px 16px',
              borderRadius: 8,
              border: '1px solid var(--border)',
              background: 'transparent',
              color: 'var(--text)',
              fontSize: 12,
              fontWeight: 600,
            }}
          >
            {t('cancel') || 'Vazgeç'}
          </button>

          {panelMode === 'single' ? (
            <button
              type="button"
              onClick={handleStart}
              disabled={starting || !url.trim()}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '8px 20px',
                borderRadius: 8,
                border: 0,
                background: 'var(--accent-solid)',
                color: '#fff',
                fontSize: 12,
                fontWeight: 700,
                boxShadow: '0 4px 12px color-mix(in srgb, var(--accent-solid) 30%, transparent)',
              }}
            >
              {starting ? (
                <Loader2 size={15} style={{ animation: 'spin 1s linear infinite' }} />
              ) : (
                <Download size={15} />
              )}
              <span>{starting ? 'Başlatılıyor...' : 'İndirmeyi Başlat'}</span>
            </button>
          ) : panelMode === 'batch' ? (
            <button
              type="button"
              onClick={handleBatchAdd}
              disabled={batchAdding || !batchText.trim()}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '8px 20px',
                borderRadius: 8,
                border: 0,
                background: 'var(--accent-solid)',
                color: '#fff',
                fontSize: 12,
                fontWeight: 700,
              }}
            >
              {batchAdding ? (
                <Loader2 size={15} style={{ animation: 'spin 1s linear infinite' }} />
              ) : (
                <Plus size={15} />
              )}
              <span>{batchAdding ? 'Ekleniyor...' : 'Kuyruğa Ekle'}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleGrabEnqueue()}
              disabled={grabAdding || selectedGrabUrls.size === 0}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '8px 20px',
                borderRadius: 8,
                border: 0,
                background: 'var(--accent-solid)',
                color: '#fff',
                fontSize: 12,
                fontWeight: 700,
              }}
            >
              {grabAdding ? (
                <Loader2 size={15} style={{ animation: 'spin 1s linear infinite' }} />
              ) : (
                <Download size={15} />
              )}
              <span>
                {grabAdding ? 'Ekleniyor...' : `Seçili ${selectedGrabUrls.size} Dosyayı İndir`}
              </span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
