import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Archive,
  ArrowDownCircle,
  CheckCircle2,
  Cpu,
  Download,
  FileText,
  FolderOpen,
  Info,
  Menu,
  Moon,
  Music,
  Pause,
  PauseCircle,
  Play,
  Plus,
  Puzzle,
  Radio,
  Search,
  Settings,
  Sun,
  Trash2,
  Video,
  X,
  Zap,
} from './components/icons';
import AboutPanel from './components/AboutPanel';
import CompletionDialog, { type CompletedDownloadItem } from './components/CompletionDialog';
import ExtensionInstallModal from './components/ExtensionInstallModal';
import FileConflictDialog from './components/FileConflictDialog';
import FileExplorer from './components/FileExplorer';
import NewDownloadModal from './components/NewDownloadModal';
import QueuePanel, { type Job } from './components/QueuePanel';
import SettingsPanel from './components/SettingsPanel';
import SniffPanel from './components/SniffPanel';
import VoltLogo from './components/VoltLogo';
import { useAppSettings } from './context/AppSettingsContext';
import { useToast } from './context/ToastContext';
import { useAppBootstrap } from './hooks/useAppBootstrap';
import { type JobCategory, type JobFilterTab, useJobFilter } from './hooks/useJobFilter';
import { useJobs } from './hooks/useJobs';

export type { Job };

export default function App() {
  const { t, theme, setTheme } = useAppSettings();
  const toast = useToast();

  // Navigation: 'downloads' is our primary dashboard!
  const [tab, setTab] = useState<'downloads' | 'sniff' | 'explorer' | 'settings' | 'about'>(
    'downloads'
  );
  const [filterTab, setFilterTab] = useState<JobFilterTab>('all');
  const [categoryFilter, setCategoryFilter] = useState<JobCategory>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [focusedJobId, setFocusedJobId] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Modals & Dialogs
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [isNewDownloadOpen, setIsNewDownloadOpen] = useState(false);
  const [newDownloadInitialUrl, setNewDownloadInitialUrl] = useState('');
  const [newDownloadMode, setNewDownloadMode] = useState<'single' | 'batch' | 'grabber'>('single');
  const [newDownloadGrabCat, setNewDownloadGrabCat] = useState<string>('all');
  const [isExtModalOpen, setIsExtModalOpen] = useState(false);
  const [extBannerDismissed, setExtBannerDismissed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('voltget_ext_banner_dismissed') === '1';
    } catch {
      return false;
    }
  });
  const [conflictInfo, setConflictInfo] = useState<any>(null);
  const [completedItems, setCompletedItems] = useState<CompletedDownloadItem[]>([]);
  const jobStartTimesRef = useRef<Map<string, number>>(new Map());
  const jobsRef = useRef<Job[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [filesRefreshKey, setFilesRefreshKey] = useState(0);
  const [sniffCount, setSniffCount] = useState(0);
  const [updateBanner, setUpdateBanner] = useState<{
    state: 'downloaded' | 'portable';
    version: string;
    releaseUrl?: string;
  } | null>(null);
  const bumpFiles = () => setFilesRefreshKey(k => k + 1);

  const hasApi = typeof window !== 'undefined' && !!window.api;
  const {
    jobs,
    setJobs,
    totalSpeed,
    handleStartDownload,
    handleDirectDownload,
    handleHttpDownload,
    handleRetry,
    handleRemoveJob,
    handleDeleteJob,
    handleCancelJob,
    handleMoveJob,
  } = useJobs(hasApi);

  const {
    status,
    setStatus: _setStatus,
    outDir,
    appVersion,
    extConnected,
    clipboardDetectedUrl,
    setClipboardDetectedUrl,
    clipboardWatcherActive,
    toggleClipboardWatcher,
    speedLimitKB,
    setSpeedLimitKB,
  } = useAppBootstrap(hasApi);

  const { counts } = useJobFilter(jobs);

  // Track latest jobs & start timestamps for rich completion stats
  useEffect(() => {
    jobsRef.current = jobs;
    for (const j of jobs) {
      if (j.status === 'downloading' && !jobStartTimesRef.current.has(j.id)) {
        jobStartTimesRef.current.set(j.id, Date.now());
      }
    }
  }, [jobs]);

  // Global IPC listeners
  useEffect(() => {
    if (!hasApi) return;
    const cleanups = [
      window.api.onOpenSniffItem(() => setTab('sniff')),
      window.api.onSwitchToSniffTab(() => setTab('sniff')),
      window.api.onSwitchToDownloadTab((data: any) => {
        setTab('downloads');
        if (data?.jobId) {
          setFilterTab('all');
          setCategoryFilter('all');
          setFocusedJobId(data.jobId);
        }
      }),
      window.api.onSwitchToSettingsTab(() => setTab('settings')),
      window.api.onFileConflict((d: any) => {
        if (d?.conflictId) setConflictInfo(d);
      }),
      window.api.onOpenLinkGrabber?.((d: any) => {
        if (d?.url) {
          setNewDownloadInitialUrl(d.url);
          setNewDownloadMode('grabber');
          setNewDownloadGrabCat(d.filterCategory || 'all');
          setIsNewDownloadOpen(true);
        }
      }),
      window.api.onUpdateAvailable?.((info: any) => {
        if (info?.portable && info?.version) {
          setUpdateBanner({
            state: 'portable',
            version: info.version,
            releaseUrl: info.releaseUrl,
          });
        }
      }),
      window.api.onUpdateDownloaded?.((info: any) => {
        if (info?.version) {
          setUpdateBanner({ state: 'downloaded', version: info.version });
        }
      }),
      window.api.onDone((d: any) => {
        if (d?.code === 0 && d?.filePath) {
          const matchedJob = jobsRef.current.find(j => j.id === d.id);
          const startedAt = jobStartTimesRef.current.get(d.id);
          jobStartTimesRef.current.delete(d.id);
          // Kayan indirme penceresi bu işin canlı ilerleme/tamamlandı ekranını zaten gösteriyorsa ana pencerede çift açma
          if (matchedJob?.opts?.keepDialogOpen) return;
          const elapsedSec = startedAt
            ? Math.max(1, Math.round((Date.now() - startedAt) / 1000))
            : undefined;
          const item: CompletedDownloadItem = {
            id: String(d.id || Date.now()),
            filePath: String(d.filePath),
            fileName:
              d.fileName ||
              matchedJob?.fileName ||
              matchedJob?.title ||
              String(d.filePath).split(/[\\/]/).pop() ||
              'Dosya',
            size: Number(d.size || matchedJob?.size || 0),
            url: matchedJob?.url,
            thumbnail: matchedJob?.thumbnail,
            elapsedSec,
            completedAt: Date.now(),
          };
          window.api
            ?.getConfig?.()
            .then((c: any) => {
              if (c?.completionDialog !== false) {
                setCompletedItems(prev =>
                  [item, ...prev.filter(x => x.id !== item.id)].slice(0, 10)
                );
              }
            })
            .catch(() => {
              setCompletedItems(prev => [item, ...prev.filter(x => x.id !== item.id)].slice(0, 10));
            });
        }
      }),
    ];
    return () => cleanups.forEach(unsubscribe => unsubscribe());
  }, [hasApi]);

  // Global keyboard shortcuts: Ctrl+N (New Download), Ctrl+F (Search), Esc (Close overlays)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        setIsNewDownloadOpen(true);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setTab('downloads');
        setTimeout(() => {
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
        }, 20);
      } else if (e.key === 'Escape') {
        if (completedItems.length > 0) setCompletedItems([]);
        else if (isExtModalOpen) setIsExtModalOpen(false);
        else if (clipboardDetectedUrl) setClipboardDetectedUrl(null);
        else if (sidebarOpen) setSidebarOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    completedItems.length,
    isExtModalOpen,
    clipboardDetectedUrl,
    setClipboardDetectedUrl,
    sidebarOpen,
  ]);

  const getPageTitle = () => {
    if (tab === 'sniff') return t('autoSniffer');
    if (tab === 'explorer') return t('files');
    if (tab === 'settings') return t('settings');
    if (tab === 'about') return t('about');
    if (categoryFilter !== 'all') {
      const catNames: Record<string, string> = {
        video: 'Videolar',
        audio: 'Ses / Müzik',
        document: 'Belgeler',
        archive: 'Sıkıştırılmış Dosyalar',
        program: 'Programlar & Kurulumlar',
      };
      return catNames[categoryFilter] || 'Kategori';
    }
    const filterNames: Record<string, string> = {
      all: t('filterAll'),
      downloading: t('filterDownloading'),
      done: t('filterDone'),
      paused: t('filterPaused'),
      error: t('filterError'),
    };
    return filterNames[filterTab] || t('navDownload');
  };

  const handlePauseAll = async () => {
    try {
      await window.api?.pauseAllDownloads?.();
    } catch {}
    setJobs(j =>
      j.map(x =>
        x.status === 'downloading' || x.status === 'queued'
          ? { ...x, status: 'paused' as const, log: 'Duraklatıldı' }
          : x
      )
    );
  };

  const handleResumeAll = async () => {
    try {
      await window.api?.resumeAllDownloads?.();
    } catch {}
    setJobs(j =>
      j.map(x =>
        x.status === 'paused' ? { ...x, status: 'downloading' as const, log: 'Devam ediyor...' } : x
      )
    );
  };

  const handleClearFinished = () => {
    setJobs(j => {
      const n = j.filter(
        x => x.status === 'downloading' || x.status === 'queued' || x.status === 'paused'
      );
      try {
        window.api?.saveQueue?.(n);
      } catch {}
      return n;
    });
    bumpFiles();
    toast.info('Tamamlananlar listeden temizlendi');
  };

  if (!hasApi) {
    return (
      <div
        style={{ padding: 24, background: 'var(--bg)', color: 'var(--text)', minHeight: '100vh' }}
      >
        <h2 style={{ color: '#f87171' }}>Electron dışında açıldı</h2>
        <div className="card-premium" style={{ marginTop: 12, padding: 12, borderRadius: 12 }}>
          <pre>{`npm run dev`}</pre>
        </div>
      </div>
    );
  }

  return (
    <div
      style={{
        display: 'flex',
        height: '100vh',
        background: 'var(--bg)',
        color: 'var(--text)',
        position: 'relative',
        overflow: 'hidden',
        userSelect: 'none',
      }}
      onDragOver={e => {
        e.preventDefault();
        if (!isDragging) setIsDragging(true);
      }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={e => {
        e.preventDefault();
        setIsDragging(false);
        const url = e.dataTransfer.getData('text/plain');
        if (url && (url.startsWith('http://') || url.startsWith('https://'))) {
          setNewDownloadInitialUrl(url);
          setIsNewDownloadOpen(true);
        }
      }}
    >
      {/* Sürükle Bırak Bildirimi (Drag Overlay) */}
      {isDragging && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            background: 'rgba(5, 7, 14, 0.75)',
            backdropFilter: 'blur(6px)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 10000,
            gap: 16,
          }}
        >
          <div
            style={{
              width: 80,
              height: 80,
              borderRadius: 20,
              background: 'var(--panel)',
              border: '2px dashed var(--accent-solid)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--accent-solid)',
            }}
          >
            <Download size={40} />
          </div>
          <div style={{ fontSize: 20, fontWeight: 800, color: 'var(--text-bright)' }}>
            Bağlantıyı Buraya Bırakın
          </div>
          <div style={{ fontSize: 13, color: 'var(--muted)' }}>
            Çok parçalı hızlı indirme otomatik olarak başlatılacak
          </div>
        </div>
      )}

      {/* Mobil / Dar Ekran Sidebar Arka Planı */}
      <div
        className={`app-sidebar-backdrop ${sidebarOpen ? 'is-open' : ''}`}
        onClick={() => setSidebarOpen(false)}
      />

      {/* SOL SIDEBAR: Marka, Yeni İndirme CTA, Durumlar, Kategoriler, Araçlar */}
      <aside className={`app-sidebar ${sidebarOpen ? 'is-open' : ''}`}>
        {/* Üst Logo ve Başlık */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            padding: '16px 18px',
            borderBottom: '1px solid var(--border)',
            flexShrink: 0,
          }}
        >
          <VoltLogo size={32} />
          <div style={{ minWidth: 0, overflow: 'hidden' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span
                style={{
                  fontWeight: 900,
                  fontSize: 15,
                  letterSpacing: '-0.02em',
                  color: 'var(--text-bright)',
                  whiteSpace: 'nowrap',
                }}
              >
                VoltGet
              </span>
            </div>
            <div style={{ fontSize: 10, color: 'var(--muted)', whiteSpace: 'nowrap' }}>
              Modern İndirme Yöneticisi
            </div>
          </div>
        </div>

        {/* Birincil Eylem Butonu: + Yeni İndirme */}
        <div style={{ padding: '14px 14px 8px 14px', flexShrink: 0 }}>
          <button
            type="button"
            onClick={() => {
              setNewDownloadInitialUrl('');
              setIsNewDownloadOpen(true);
              setSidebarOpen(false);
            }}
            style={{
              width: '100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
              padding: '10px 14px',
              borderRadius: 10,
              border: 0,
              background: 'var(--accent-solid)',
              color: '#fff',
              fontSize: 12.5,
              fontWeight: 800,
              boxShadow: '0 4px 14px color-mix(in srgb, var(--accent-solid) 35%, transparent)',
              cursor: 'pointer',
            }}
          >
            <Plus size={16} strokeWidth={2.5} />
            <span>Yeni İndirme</span>
          </button>
        </div>

        {/* Navigasyon Grupları (Kaydırılabilir Alan) */}
        <div
          style={{
            padding: '8px 10px',
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
          }}
        >
          {/* GRUP 1: DURUMLAR */}
          <div>
            <div
              style={{
                fontSize: 10,
                fontWeight: 700,
                color: 'var(--muted)',
                textTransform: 'uppercase',
                padding: '0 8px',
                marginBottom: 4,
                letterSpacing: '0.04em',
              }}
            >
              Durumlar
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              {[
                {
                  id: 'all',
                  label: t('filterAll'),
                  icon: <Download size={14} />,
                  count: counts.all,
                },
                {
                  id: 'downloading',
                  label: t('filterDownloading'),
                  icon: <ArrowDownCircle size={14} color="#38bdf8" />,
                  count: counts.downloading,
                  pulse: counts.downloading > 0,
                },
                {
                  id: 'done',
                  label: t('filterDone'),
                  icon: <CheckCircle2 size={14} color="#4ade80" />,
                  count: counts.done,
                },
                {
                  id: 'paused',
                  label: t('filterPaused'),
                  icon: <PauseCircle size={14} color="#facc15" />,
                  count: counts.paused,
                },
                {
                  id: 'error',
                  label: t('filterError'),
                  icon: <AlertCircle size={14} color="#f87171" />,
                  count: counts.error,
                },
              ].map(item => {
                const isActive =
                  tab === 'downloads' && categoryFilter === 'all' && filterTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setTab('downloads');
                      setCategoryFilter('all');
                      setFilterTab(item.id as any);
                      setSidebarOpen(false);
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '7px 10px',
                      borderRadius: 8,
                      border: 0,
                      background: isActive
                        ? 'color-mix(in srgb, var(--accent-solid) 16%, transparent)'
                        : 'transparent',
                      color: isActive ? 'var(--accent-solid)' : 'var(--text)',
                      fontWeight: isActive ? 700 : 500,
                      fontSize: 12,
                      cursor: 'pointer',
                      textAlign: 'left',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      {item.icon}
                      <span>{item.label}</span>
                    </div>
                    {item.count > 0 && (
                      <span
                        style={{
                          fontSize: 10,
                          fontWeight: 700,
                          padding: '1px 6px',
                          borderRadius: 99,
                          background: isActive ? 'var(--accent-solid)' : 'var(--panel-2)',
                          color: isActive ? '#fff' : 'var(--muted)',
                        }}
                      >
                        {item.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* GRUP 2: KATEGORİLER */}
          <div>
            <div
              style={{
                fontSize: 10,
                fontWeight: 700,
                color: 'var(--muted)',
                textTransform: 'uppercase',
                padding: '0 8px',
                marginBottom: 4,
                letterSpacing: '0.04em',
              }}
            >
              Kategoriler
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              {[
                { id: 'video', label: 'Videolar', icon: <Video size={14} color="#38bdf8" /> },
                { id: 'audio', label: 'Müzik / Ses', icon: <Music size={14} color="#c084fc" /> },
                { id: 'document', label: 'Belgeler', icon: <FileText size={14} color="#fbbf24" /> },
                {
                  id: 'archive',
                  label: 'Sıkıştırılmış',
                  icon: <Archive size={14} color="#fb923c" />,
                },
                { id: 'program', label: 'Programlar', icon: <Cpu size={14} color="#34d399" /> },
              ].map(item => {
                const isActive = tab === 'downloads' && categoryFilter === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setTab('downloads');
                      setCategoryFilter(item.id as any);
                      setSidebarOpen(false);
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      padding: '7px 10px',
                      borderRadius: 8,
                      border: 0,
                      background: isActive
                        ? 'color-mix(in srgb, var(--accent-solid) 16%, transparent)'
                        : 'transparent',
                      color: isActive ? 'var(--accent-solid)' : 'var(--text)',
                      fontWeight: isActive ? 700 : 500,
                      fontSize: 12,
                      cursor: 'pointer',
                      textAlign: 'left',
                    }}
                  >
                    {item.icon}
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* GRUP 3: ARAÇLAR & MODÜLLER */}
          <div>
            <div
              style={{
                fontSize: 10,
                fontWeight: 700,
                color: 'var(--muted)',
                textTransform: 'uppercase',
                padding: '0 8px',
                marginBottom: 4,
                letterSpacing: '0.04em',
              }}
            >
              Araçlar
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <button
                type="button"
                onClick={() => {
                  setTab('sniff');
                  setSidebarOpen(false);
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  padding: '7px 10px',
                  borderRadius: 8,
                  border: 0,
                  background:
                    tab === 'sniff'
                      ? 'color-mix(in srgb, var(--accent-solid) 16%, transparent)'
                      : 'transparent',
                  color: tab === 'sniff' ? 'var(--accent-solid)' : 'var(--text)',
                  fontWeight: tab === 'sniff' ? 700 : 500,
                  fontSize: 12,
                  cursor: 'pointer',
                  textAlign: 'left',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Radio size={14} color="#f43f5e" />
                  <span>Medya Yakalayıcı (Sniff)</span>
                </div>
                {sniffCount > 0 && (
                  <span
                    style={{
                      fontSize: 10,
                      fontWeight: 700,
                      padding: '1px 6px',
                      borderRadius: 99,
                      background: tab === 'sniff' ? 'var(--accent-solid)' : '#f43f5e',
                      color: '#fff',
                    }}
                  >
                    {sniffCount}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  setTab('explorer');
                  setSidebarOpen(false);
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '7px 10px',
                  borderRadius: 8,
                  border: 0,
                  background:
                    tab === 'explorer'
                      ? 'color-mix(in srgb, var(--accent-solid) 16%, transparent)'
                      : 'transparent',
                  color: tab === 'explorer' ? 'var(--accent-solid)' : 'var(--text)',
                  fontWeight: tab === 'explorer' ? 700 : 500,
                  fontSize: 12,
                  cursor: 'pointer',
                  textAlign: 'left',
                }}
              >
                <FolderOpen size={14} color="#fbbf24" />
                <span>İndirilen Dosyalar</span>
              </button>
            </div>
          </div>
        </div>

        {/* SIDEBAR ALT BÖLÜM: Eklenti & Motor Durumu, Ayarlar, Hakkında */}
        <div
          style={{
            padding: '12px 14px',
            borderTop: '1px solid var(--border)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            flexShrink: 0,
          }}
        >
          {status && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '5px 8px',
                borderRadius: 6,
                background: 'var(--panel-2)',
                border: '1px solid var(--border)',
                fontSize: 10,
                color: 'var(--muted)',
              }}
              className="tech-mono"
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span
                  title={status.binExists || status.pathExists ? 'yt-dlp aktif' : 'yt-dlp eksik'}
                >
                  yt-dlp:{' '}
                  <strong
                    style={{ color: status.binExists || status.pathExists ? '#4ade80' : '#f87171' }}
                  >
                    {status.binExists || status.pathExists ? '✓' : '✗'}
                  </strong>
                </span>
                <span>•</span>
                <span title={status.ffmpegOk ? 'ffmpeg aktif' : 'ffmpeg eksik'}>
                  ffmpeg:{' '}
                  <strong style={{ color: status.ffmpegOk ? '#4ade80' : '#f87171' }}>
                    {status.ffmpegOk ? '✓' : '✗'}
                  </strong>
                </span>
              </div>
              <span
                style={{
                  fontWeight: 700,
                  color: 'var(--accent-solid)',
                  background: 'color-mix(in srgb, var(--accent-solid) 12%, transparent)',
                  padding: '1px 6px',
                  borderRadius: 4,
                }}
              >
                v{appVersion}
              </span>
            </div>
          )}
          {/* Eklenti Durumu */}
          <div
            onClick={() => setIsExtModalOpen(true)}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '6px 10px',
              borderRadius: 8,
              background: extConnected ? 'var(--badge-success-bg)' : 'var(--panel-2)',
              border: extConnected
                ? '1px solid var(--badge-success-border)'
                : '1px solid var(--border)',
              cursor: 'pointer',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11 }}>
              <Puzzle size={13} color={extConnected ? '#4ade80' : 'var(--muted)'} />
              <span style={{ fontWeight: 600, color: extConnected ? '#4ade80' : 'var(--muted)' }}>
                {extConnected ? 'Eklenti Bağlı' : 'Eklenti Kur'}
              </span>
            </div>
            <span style={{ fontSize: 9, opacity: 0.7 }}>{extConnected ? '✓' : '⚡'}</span>
          </div>

          {/* Ayarlar, Hakkında ve Hızlı Tema Butonları */}
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              onClick={() => {
                setTab('settings');
                setSidebarOpen(false);
              }}
              style={{
                flex: 1,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 5,
                padding: '7px 6px',
                borderRadius: 8,
                border: '1px solid var(--border)',
                background: tab === 'settings' ? 'var(--panel-2)' : 'transparent',
                color: tab === 'settings' ? 'var(--accent-solid)' : 'var(--muted)',
                fontSize: 11,
                fontWeight: 600,
              }}
            >
              <Settings size={13} />
              <span>{t('settings')}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setTab('about');
                setSidebarOpen(false);
              }}
              style={{
                flex: 1,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 5,
                padding: '7px 6px',
                borderRadius: 8,
                border: '1px solid var(--border)',
                background: tab === 'about' ? 'var(--panel-2)' : 'transparent',
                color: tab === 'about' ? 'var(--accent-solid)' : 'var(--muted)',
                fontSize: 11,
                fontWeight: 600,
              }}
            >
              <Info size={13} />
              <span>{t('about')}</span>
            </button>

            <button
              type="button"
              onClick={async () => {
                try {
                  const res = await window.api?.toggleMiniMode?.();
                  toast.info(
                    res?.visible ? 'Mini İlerleme Penceresi açıldı' : 'Mini Mod kapatıldı'
                  );
                } catch {}
              }}
              title="Mini İlerleme Penceresi (Her Zaman Üstte)"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '7px 8px',
                borderRadius: 8,
                border: '1px solid var(--border)',
                background: 'var(--panel-2)',
                color: 'var(--text)',
                flexShrink: 0,
              }}
            >
              <Zap size={13} />
            </button>

            <button
              type="button"
              onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
              title={theme === 'dark' ? t('themeLight') : t('themeDark')}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '7px 8px',
                borderRadius: 8,
                border: '1px solid var(--border)',
                background: 'var(--panel-2)',
                color: 'var(--text)',
                flexShrink: 0,
              }}
            >
              {theme === 'dark' ? <Sun size={13} /> : <Moon size={13} />}
            </button>
          </div>
        </div>
      </aside>

      {/* MERKEZ GÖRÜNÜM: Üst Toolbar + Aktif Panel */}
      <main
        style={{
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          minWidth: 0,
          overflow: 'hidden',
        }}
      >
        {/* ÜST TOOLBAR (Modern Header) */}
        <header className="app-topbar">
          {/* Dar Ekran Menü Açma Butonu */}
          <button
            type="button"
            className="app-sidebar-toggle"
            onClick={() => setSidebarOpen(v => !v)}
            title="Menü"
            aria-label="Menüyü aç/kapat"
          >
            <Menu size={16} />
          </button>

          {/* Başlık */}
          <div
            style={{
              fontWeight: 800,
              fontSize: 14,
              color: 'var(--text-bright)',
              minWidth: 0,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {getPageTitle()}
          </div>

          {/* Anlık Hız Rozeti */}
          {totalSpeed && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '4px 10px',
                borderRadius: 99,
                background: 'var(--badge-info-bg)',
                border: '1px solid var(--badge-info-border)',
                color: 'var(--badge-info-text)',
                fontSize: 11,
                fontWeight: 800,
                flexShrink: 0,
              }}
              className="tech-mono"
            >
              <Zap size={13} color="var(--badge-info-text)" />
              <span>{totalSpeed}</span>
              <span style={{ fontSize: 9.5, opacity: 0.7 }} className="hide-md-label">
                • {jobs.filter(j => j.status === 'downloading').length} aktif
              </span>
            </div>
          )}

          {/* Arama Kutusu (yalnızca İndirmeler sekmesinde) */}
          {tab === 'downloads' ? (
            <div className="app-search-box">
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                placeholder={`${t('searchDownloads')} (Ctrl+F)`}
                style={{
                  width: '100%',
                  padding: '6px 28px 6px 30px',
                  borderRadius: 8,
                  fontSize: 11,
                  background: 'var(--panel-2)',
                  border: '1px solid var(--border)',
                  color: 'var(--text)',
                }}
              />
              <Search
                size={14}
                style={{
                  position: 'absolute',
                  left: 9,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  color: 'var(--muted)',
                }}
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  style={{
                    position: 'absolute',
                    right: 6,
                    top: '50%',
                    transform: 'translateY(-50%)',
                    background: 'transparent',
                    border: 0,
                    color: 'var(--muted)',
                    padding: 2,
                    display: 'flex',
                  }}
                >
                  <X size={12} />
                </button>
              )}
            </div>
          ) : (
            <div style={{ marginLeft: 'auto' }} />
          )}

          {/* Hız Sınırlayıcı (yalnızca İndirmeler sekmesinde) */}
          {tab === 'downloads' && (
            <select
              value={speedLimitKB}
              onChange={async e => {
                const val = parseInt(e.target.value) || 0;
                setSpeedLimitKB(val);
                await window.api?.setSpeedLimit?.(val);
              }}
              style={{
                padding: '6px 8px',
                borderRadius: 8,
                border: '1px solid var(--border)',
                background: 'var(--panel-2)',
                color: 'var(--text)',
                fontSize: 11,
                fontWeight: 600,
                flexShrink: 0,
              }}
            >
              <option value={0}>⚡ {t('speedUnlimited')}</option>
              <option value={1024}>1 MB/s</option>
              <option value={2048}>2 MB/s</option>
              <option value={5120}>5 MB/s</option>
              <option value={10240}>10 MB/s</option>
            </select>
          )}

          {/* Pano İzleyici Toggle */}
          <button
            type="button"
            onClick={toggleClipboardWatcher}
            title="Panoya link kopyalandığında otomatik algılama"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 5,
              padding: '6px 10px',
              borderRadius: 8,
              border: clipboardWatcherActive
                ? '1px solid var(--accent-solid)'
                : '1px solid var(--border)',
              background: clipboardWatcherActive
                ? 'color-mix(in srgb, var(--accent-solid) 12%, transparent)'
                : 'var(--panel-2)',
              color: clipboardWatcherActive ? 'var(--accent-solid)' : 'var(--muted)',
              fontSize: 11,
              fontWeight: 600,
              flexShrink: 0,
            }}
          >
            <span
              style={{
                width: 6,
                height: 6,
                borderRadius: 99,
                background: clipboardWatcherActive ? 'var(--accent-solid)' : 'var(--muted)',
              }}
            />
            <span className="hide-md-label">Pano İzleme</span>
          </button>

          {/* Hızlı Eylemler: Başlat / Durdur / Temizle (İndirmeler) + Klasör */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
            {tab === 'downloads' && (
              <>
                <button
                  type="button"
                  onClick={handleResumeAll}
                  title={t('resumeAll')}
                  style={{
                    padding: '6px 8px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    background: 'var(--panel-2)',
                    color: 'var(--text)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 5,
                    fontSize: 11,
                  }}
                >
                  <Play size={12} />
                  <span className="hide-md-label">{t('resume')}</span>
                </button>

                <button
                  type="button"
                  onClick={handlePauseAll}
                  title={t('pauseAll')}
                  style={{
                    padding: '6px 8px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    background: 'var(--panel-2)',
                    color: 'var(--text)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 5,
                    fontSize: 11,
                  }}
                >
                  <Pause size={12} />
                  <span className="hide-md-label">{t('pause')}</span>
                </button>

                <button
                  type="button"
                  onClick={handleClearFinished}
                  title={t('clearFinishedDesc')}
                  style={{
                    padding: '6px 8px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    background: 'var(--panel-2)',
                    color: 'var(--text)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 5,
                    fontSize: 11,
                  }}
                >
                  <Trash2 size={12} />
                  <span className="hide-md-label">{t('clear')}</span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => window.api?.openFolder?.(outDir)}
              title="İndirme Klasörünü Aç"
              style={{
                padding: '6px 10px',
                borderRadius: 8,
                border: 0,
                background: 'var(--accent-solid)',
                color: '#fff',
                display: 'flex',
                alignItems: 'center',
                gap: 5,
                fontSize: 11,
                fontWeight: 700,
              }}
            >
              <FolderOpen size={13} />
              <span className="hide-md-label">{t('folder')}</span>
            </button>
          </div>
        </header>

        {updateBanner && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              padding: '8px 16px',
              background: 'color-mix(in srgb, var(--accent-solid) 14%, var(--panel))',
              borderBottom: '1px solid var(--accent-solid)',
              fontSize: 12,
              fontWeight: 700,
              color: 'var(--text-bright)',
              flexShrink: 0,
            }}
          >
            <span>
              {updateBanner.state === 'downloaded'
                ? `🚀 VoltGet v${updateBanner.version} indirildi ve kuruluma hazır!`
                : `🆕 VoltGet v${updateBanner.version} yeni sürümü yayınlandı!`}
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {updateBanner.state === 'downloaded' ? (
                <button
                  type="button"
                  onClick={() => window.api?.quitAndInstall?.()}
                  className="brand-gradient"
                  style={{
                    color: '#fff',
                    border: 0,
                    padding: '5px 12px',
                    borderRadius: 8,
                    fontSize: 11,
                    fontWeight: 800,
                    cursor: 'pointer',
                  }}
                >
                  ↺ Yeniden Başlat ve Kur
                </button>
              ) : (
                updateBanner.releaseUrl && (
                  <button
                    type="button"
                    onClick={() => window.api?.openExternal?.(updateBanner.releaseUrl!)}
                    className="brand-gradient"
                    style={{
                      color: '#fff',
                      border: 0,
                      padding: '5px 12px',
                      borderRadius: 8,
                      fontSize: 11,
                      fontWeight: 800,
                      cursor: 'pointer',
                    }}
                  >
                    ⬇️ Sürümü İndir
                  </button>
                )
              )}
              <button
                type="button"
                onClick={() => setUpdateBanner(null)}
                title="Kapat"
                style={{
                  background: 'transparent',
                  border: 0,
                  color: 'var(--muted)',
                  cursor: 'pointer',
                  display: 'flex',
                }}
              >
                <X size={14} />
              </button>
            </div>
          </div>
        )}

        {/* Tarayıcı Eklentisi Hızlı Kurulum Şeridi (Bağlı değilse & kapatılmadıysa) */}
        {!extConnected && !extBannerDismissed && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              padding: '8px 16px',
              background: 'color-mix(in srgb, var(--accent-solid) 10%, var(--panel-2))',
              borderBottom: '1px solid var(--border)',
              fontSize: 12,
              flexShrink: 0,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
              <Puzzle size={15} color="var(--accent-solid)" />
              <span style={{ fontWeight: 700, color: 'var(--text-bright)' }}>
                Tarayıcına VoltGet ekle — videoları ve dosyaları 1 tıkla yakala
              </span>
              <span className="hide-md-label" style={{ fontSize: 11, color: 'var(--muted)' }}>
                (Otomatik eşleştirme hazır, anahtar kopyalama gerekmez)
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
              <button
                type="button"
                onClick={() => setIsExtModalOpen(true)}
                className="brand-gradient"
                style={{
                  color: '#fff',
                  border: 0,
                  padding: '5px 12px',
                  borderRadius: 8,
                  fontSize: 11,
                  fontWeight: 800,
                  cursor: 'pointer',
                }}
              >
                Tarayıcıya Ekle
              </button>
              <button
                type="button"
                title="Bir daha gösterme"
                onClick={() => {
                  setExtBannerDismissed(true);
                  try {
                    localStorage.setItem('voltget_ext_banner_dismissed', '1');
                  } catch {}
                }}
                style={{
                  background: 'transparent',
                  border: 0,
                  color: 'var(--muted)',
                  cursor: 'pointer',
                  display: 'flex',
                  padding: 4,
                }}
              >
                <X size={14} />
              </button>
            </div>
          </div>
        )}

        {/* ANA İÇERİK ALANI */}
        <div style={{ flex: 1, overflow: 'hidden', display: 'flex', background: 'var(--bg)' }}>
          {tab === 'downloads' && (
            <QueuePanel
              jobs={jobs}
              filterTab={filterTab}
              categoryFilter={categoryFilter}
              searchQuery={searchQuery}
              focusedJobId={focusedJobId}
              onClearFocusedJob={() => setFocusedJobId(null)}
              onOpenNewDownload={() => setIsNewDownloadOpen(true)}
              onCancel={handleCancelJob}
              onMoveJob={handleMoveJob}
              onPause={id => {
                try {
                  window.api?.pauseDownload?.(id)?.catch?.(() => {});
                } catch {}
                setJobs(j =>
                  j.map(x =>
                    x.id === id
                      ? { ...x, status: 'paused', speed: '-', eta: '-', log: 'Duraklatıldı' }
                      : x
                  )
                );
              }}
              onResume={async job => {
                let res: any = null;
                try {
                  res = await window.api.resumeDownload({ id: job.id, opts: job.opts });
                } catch {}
                setJobs(j =>
                  j.map(x =>
                    x.id === job.id
                      ? {
                          ...x,
                          status: res?.queued ? 'queued' : 'downloading',
                          log: res?.queued ? 'Sırada…' : 'Devam ediyor...',
                        }
                      : x
                  )
                );
              }}
              onPauseAll={handlePauseAll}
              onResumeAll={handleResumeAll}
              onRetry={job => handleRetry(job as any)}
              onOpenFolder={() => window.api.openFolder(outDir)}
              onOpenFile={filePath => window.api.openFile(filePath)}
              onShowInFolder={filePath => window.api.showInFolder(filePath)}
              onRemoveJob={id => {
                handleRemoveJob(id);
                bumpFiles();
              }}
              onDeleteJob={(job, deleteFromDisk) => {
                handleDeleteJob(job, deleteFromDisk);
                bumpFiles();
              }}
              onClear={handleClearFinished}
            />
          )}

          <div
            style={{
              display: tab === 'sniff' ? 'flex' : 'none',
              flex: 1,
              minWidth: 0,
              overflow: 'hidden',
            }}
          >
            <SniffPanel
              outDir={outDir}
              onStartDownload={handleStartDownload}
              onDirectDownload={handleDirectDownload}
              onHttpDownload={handleHttpDownload}
              onCountChange={setSniffCount}
            />
          </div>

          {tab === 'explorer' && (
            <FileExplorer
              refreshKey={filesRefreshKey}
              onRemoveJobs={keys => {
                if (!keys?.length) return;
                setJobs(prev => {
                  const n = prev.filter(
                    x =>
                      !keys.some(
                        k =>
                          (k.id && x.id === k.id) ||
                          (k.path && (x.filePath === k.path || x.opts?.outPath === k.path))
                      )
                  );
                  return n;
                });
              }}
            />
          )}

          {tab === 'settings' && <SettingsPanel />}
          {tab === 'about' && <AboutPanel />}
        </div>
      </main>

      {/* YENİ İNDİRME MODALI (VoltGet New Download Dialog) */}
      <NewDownloadModal
        isOpen={isNewDownloadOpen}
        onClose={() => {
          setIsNewDownloadOpen(false);
          setNewDownloadMode('single');
          setNewDownloadGrabCat('all');
        }}
        outDir={outDir}
        initialUrl={newDownloadInitialUrl}
        initialMode={newDownloadMode}
        initialGrabCategory={newDownloadGrabCat}
        onStartDownload={handleStartDownload}
      />

      {/* Eklenti Kurulum Modalı */}
      <ExtensionInstallModal
        isOpen={isExtModalOpen}
        onClose={() => setIsExtModalOpen(false)}
        connected={extConnected}
      />

      {/* Dosya Çakışma Diyaloğu */}
      {conflictInfo && (
        <FileConflictDialog
          info={conflictInfo}
          onResolve={(decision: string, remember: boolean) => {
            try {
              window.api
                ?.resolveFileConflict?.({
                  conflictId: conflictInfo.conflictId,
                  decision,
                  remember,
                })
                ?.catch?.(() => {});
            } catch {}
            setConflictInfo(null);
          }}
        />
      )}

      {/* Pano Bağlantı Algılama Bildirimi */}
      {clipboardDetectedUrl && (
        <div
          style={{
            position: 'fixed',
            bottom: 24,
            right: 24,
            zIndex: 9999,
            background: 'var(--panel)',
            border: '1px solid var(--accent-solid)',
            borderRadius: 14,
            padding: '14px 18px',
            boxShadow: '0 20px 40px rgba(0, 0, 0, 0.6)',
            maxWidth: 'min(420px, calc(100vw - 32px))',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div
              style={{
                fontWeight: 800,
                fontSize: 13,
                color: 'var(--accent-solid)',
                display: 'flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <Download size={14} />
              <span>Panoda Bağlantı Algılandı</span>
            </div>
            <button
              type="button"
              onClick={() => setClipboardDetectedUrl(null)}
              style={{
                background: 'transparent',
                border: 0,
                color: 'var(--muted)',
                cursor: 'pointer',
              }}
            >
              ✕
            </button>
          </div>
          <div
            style={{
              fontSize: 11,
              color: 'var(--text)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
            className="tech-mono"
          >
            {clipboardDetectedUrl}
          </div>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button
              type="button"
              onClick={() => {
                setNewDownloadInitialUrl(clipboardDetectedUrl);
                setClipboardDetectedUrl(null);
                setIsNewDownloadOpen(true);
              }}
              style={{
                border: 0,
                padding: '6px 14px',
                borderRadius: 8,
                background: 'var(--accent-solid)',
                color: '#fff',
                fontSize: 11,
                fontWeight: 700,
              }}
            >
              İndirmeyi Aç
            </button>
          </div>
        </div>
      )}

      {/* Zengin İndirme Tamamlandı Diyaloğu */}
      <CompletionDialog
        items={completedItems}
        onCloseAll={() => setCompletedItems([])}
        onDismissCurrent={id => setCompletedItems(prev => prev.filter(x => x.id !== id))}
      />
    </div>
  );
}
