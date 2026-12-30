import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  Globe,
  Puzzle,
  ShieldCheck,
  Sparkles,
  X,
  Zap,
} from './icons';
import { useAppSettings } from '../context/AppSettingsContext';
import { useToast } from '../context/ToastContext';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  connected: boolean;
}

interface DetectedBrowser {
  id: 'chrome' | 'edge' | 'brave' | 'opera' | 'vivaldi' | 'firefox';
  name: string;
  engine: 'chromium' | 'firefox';
  exePath: string;
  extensionsUrl: string;
}

type BrowserType = 'chrome' | 'firefox';

const BROWSER_EMOJI: Record<DetectedBrowser['id'], string> = {
  chrome: '🌐',
  edge: '💠',
  brave: '🦁',
  opera: '🔴',
  vivaldi: '🎨',
  firefox: '🦊',
};

export default function ExtensionInstallModal({ isOpen, onClose, connected }: Props) {
  const { t } = useAppSettings();
  const toast = useToast();
  const [selectedBrowser, setSelectedBrowser] = useState<BrowserType>('chrome');
  const [activeBrowserName, setActiveBrowserName] = useState<string>('');
  const [browsers, setBrowsers] = useState<DetectedBrowser[]>([]);
  const [extPath, setExtPath] = useState('');
  const [nativeHost, setNativeHost] = useState<{
    installed: boolean;
    chromiumOriginsCount: number;
    defaultExtensionId?: string;
  }>({ installed: false, chromiumOriginsCount: 0 });
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [chromiumExtId, setChromiumExtId] = useState('');
  const [registeringNm, setRegisteringNm] = useState(false);
  const [zipping, setZipping] = useState(false);
  const [openingFolder, setOpeningFolder] = useState(false);
  const [launchingId, setLaunchingId] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);

    window.api
      ?.detectInstalledBrowsers?.()
      .then(list => {
        if (Array.isArray(list)) {
          setBrowsers(list);
          if (list.length > 0 && !activeBrowserName) {
            setSelectedBrowser(list[0].engine === 'firefox' ? 'firefox' : 'chrome');
          }
        }
      })
      .catch(() => {});

    window.api
      ?.getNativeHostStatus?.()
      .then(st => {
        if (st) setNativeHost(st);
      })
      .catch(() => {});

    return () => window.removeEventListener('keydown', handleKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!isOpen) return;
    window.api
      ?.getExtensionPath?.(selectedBrowser)
      .then(res => {
        if (res?.path) setExtPath(res.path);
      })
      .catch(() => {});
  }, [isOpen, selectedBrowser]);

  if (!isOpen) return null;

  const handleLaunchBrowser = async (b: DetectedBrowser) => {
    setLaunchingId(b.id);
    setSelectedBrowser(b.engine === 'firefox' ? 'firefox' : 'chrome');
    setActiveBrowserName(b.name);
    try {
      // Hem tarayıcı eklentiler sayfasını hem de klasörü seçili halde Windows Gezgini'nde aç (sürükle-bırak için)
      const res = await window.api?.launchBrowserExtensions?.(b.id, { openFolder: true });
      if (res?.success) {
        toast.success(
          b.engine === 'firefox'
            ? `${b.name} açıldı ve klasör yolu kopyalandı — Geçici Eklenti Yükle ile manifest.json seçin.`
            : `${b.name} + eklenti klasörü açıldı! Klasörü tarayıcıya sürükleyip bırakın (eşleştirme otomatik!).`,
          'Kurulum Hazır'
        );
      } else {
        toast.error(res?.error || t('error'));
      }
    } catch (e: any) {
      toast.error(String(e?.message || e));
    } finally {
      setLaunchingId(null);
    }
  };

  const handleRegisterNativeHost = async () => {
    setRegisteringNm(true);
    try {
      const ids = chromiumExtId
        .split(/[\s,;]+/)
        .map(s => s.trim().toLowerCase())
        .filter(Boolean);
      const res = await window.api?.registerNativeHost?.({ chromiumExtensionIds: ids });
      if (res?.success) {
        const st = await window.api?.getNativeHostStatus?.();
        if (st) setNativeHost(st);
        toast.success(
          res.registeredBrowsers.length
            ? `Otomatik eşleştirme yenilendi: ${res.registeredBrowsers.join(', ')}`
            : 'Native Host dosyaları yenilendi.'
        );
      } else {
        toast.error(res?.error || t('error'));
      }
    } catch (e: any) {
      toast.error(String(e?.message || e));
    } finally {
      setRegisteringNm(false);
    }
  };

  const handleOpenFolder = async () => {
    setOpeningFolder(true);
    try {
      const res = await window.api?.openExtensionFolder(selectedBrowser);
      if (res?.success) {
        toast.success(t('extFolderOpened'));
      } else {
        toast.error(res?.error || t('error'));
      }
    } catch (e: any) {
      toast.error(t('error') + ': ' + (e?.message || e));
    }
    setOpeningFolder(false);
  };

  const handleExportZip = async () => {
    setZipping(true);
    try {
      const res = await window.api?.exportExtensionZip(selectedBrowser);
      if (res?.success) {
        toast.success(`${res.fileName || 'voltget-extension.zip'} (${t('success')})`);
      } else {
        toast.error(t('error'));
      }
    } catch (e: any) {
      toast.error(t('error') + ': ' + (e?.message || e));
    }
    setZipping(false);
  };

  const handleCopyPath = () => {
    if (!extPath) return;
    navigator.clipboard.writeText(extPath);
    toast.info('Eklenti klasör yolu kopyalandı');
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 99999,
        background: 'rgba(3, 6, 15, 0.78)',
        backdropFilter: 'blur(10px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
        animation: 'fadeIn 0.2s cubic-bezier(0.16, 1, 0.3, 1)',
      }}
      onClick={e => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="card-premium animate-slide-up"
        style={{
          width: 'min(640px, calc(100vw - 32px))',
          borderRadius: 20,
          border: '1px solid color-mix(in srgb, var(--accent-solid) 35%, var(--border))',
          boxShadow: '0 30px 90px rgba(0,0,0,0.85)',
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
          maxHeight: '92vh',
        }}
      >
        {/* Başlık Çubuğu */}
        <div
          style={{
            padding: '16px 20px',
            borderBottom: '1px solid var(--border)',
            background: 'var(--panel-2)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div
              style={{
                width: 38,
                height: 38,
                borderRadius: 11,
                background: 'linear-gradient(135deg, var(--accent-from), var(--accent-to))',
                color: '#fff',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
                boxShadow: '0 4px 14px color-mix(in srgb, var(--accent-solid) 40%, transparent)',
              }}
            >
              <Puzzle size={20} />
            </div>
            <div>
              <div style={{ fontWeight: 900, fontSize: 15, color: 'var(--text-bright)' }}>
                Tarayıcına VoltGet Ekle
              </div>
              <div className="text-muted" style={{ fontSize: 11, marginTop: 1 }}>
                Sıfır-anahtarlı otomatik eşleştirme • 2 adımda hızlı kurulum
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            style={{
              background: 'var(--panel)',
              border: '1px solid var(--border)',
              width: 32,
              height: 32,
              borderRadius: 8,
              color: 'var(--muted)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Gövde */}
        <div className="scroll-panel" style={{ padding: '16px 20px', gap: 14 }}>
          {/* Canlı Durum Kartı */}
          <div
            style={{
              padding: '12px 15px',
              borderRadius: 13,
              border: connected
                ? '1px solid var(--badge-success-border)'
                : '1px solid color-mix(in srgb, var(--accent-solid) 40%, var(--border))',
              background: connected
                ? 'var(--badge-success-bg)'
                : 'color-mix(in srgb, var(--accent-solid) 8%, var(--panel-2))',
              display: 'flex',
              alignItems: 'center',
              gap: 12,
            }}
          >
            <div
              style={{
                width: 36,
                height: 36,
                borderRadius: 10,
                background: connected ? '#16a34a' : 'var(--accent-solid)',
                color: '#fff',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              {connected ? <CheckCircle2 size={19} /> : <Sparkles size={18} />}
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div
                style={{
                  fontWeight: 800,
                  fontSize: 13,
                  color: connected ? 'var(--badge-success-text)' : 'var(--text-bright)',
                }}
              >
                {connected
                  ? 'Tarayıcı Bağlandı — Kullanıma Hazır ✓'
                  : 'Otomatik Eşleştirme Aktif — Anahtar Kopyalamanıza Gerek Yok'}
              </div>
              <div style={{ fontSize: 11, marginTop: 2, color: 'var(--text)', opacity: 0.85 }}>
                {connected
                  ? t('extConnectedLongDesc')
                  : 'Eklentiyi tarayıcınıza sürükleyip bıraktığınız anda VoltGet ile kendiliğinden eşleşip bağlanır.'}
              </div>
            </div>
            {nativeHost.installed && !connected && (
              <span
                style={{
                  fontSize: 10,
                  fontWeight: 800,
                  padding: '4px 8px',
                  borderRadius: 99,
                  background: 'var(--badge-success-bg)',
                  color: 'var(--badge-success-text)',
                  border: '1px solid var(--badge-success-border)',
                  whiteSpace: 'nowrap',
                }}
              >
                ✓ Oto-Eşleştirme Hazır
              </span>
            )}
          </div>

          {/* ADIM 1: Tarayıcını Seç (Tek Tık) */}
          <div
            style={{
              background: 'var(--panel-2)',
              border: '1px solid var(--border)',
              borderRadius: 14,
              padding: 14,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  fontWeight: 800,
                  fontSize: 12.5,
                  color: 'var(--text-bright)',
                }}
              >
                <span
                  style={{
                    width: 22,
                    height: 22,
                    borderRadius: 99,
                    background: 'var(--accent-solid)',
                    color: '#fff',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: 11,
                    fontWeight: 900,
                  }}
                >
                  1
                </span>
                <span>Tarayıcına Tıkla (Eklentiler + Klasör Yan Yana Açılır)</span>
              </div>
              <span style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                {browsers.length} tarayıcı bulundu
              </span>
            </div>

            {browsers.length > 0 ? (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(175px, 1fr))',
                  gap: 8,
                }}
              >
                {browsers.map(b => {
                  const isActive = activeBrowserName === b.name;
                  return (
                    <button
                      key={b.id}
                      type="button"
                      disabled={launchingId === b.id}
                      onClick={() => handleLaunchBrowser(b)}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        padding: '10px 12px',
                        borderRadius: 11,
                        border: isActive
                          ? '1.5px solid var(--accent-solid)'
                          : '1px solid var(--border)',
                        background: isActive
                          ? 'color-mix(in srgb, var(--accent-solid) 12%, var(--panel))'
                          : 'var(--panel)',
                        color: 'var(--text)',
                        textAlign: 'left',
                        cursor: 'pointer',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                        <span style={{ fontSize: 18, flexShrink: 0 }}>
                          {BROWSER_EMOJI[b.id] || '🌐'}
                        </span>
                        <div style={{ minWidth: 0 }}>
                          <div
                            style={{
                              fontWeight: 800,
                              fontSize: 12,
                              color: 'var(--text-bright)',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {b.name}
                          </div>
                          <div style={{ fontSize: 10, color: 'var(--muted)' }}>
                            {launchingId === b.id ? 'Açılıyor...' : 'Kurulumu Başlat'}
                          </div>
                        </div>
                      </div>
                      <ExternalLink size={14} color="var(--accent-solid)" />
                    </button>
                  );
                })}
              </div>
            ) : (
              <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                Sistemde desteklenen tarayıcı bulunamadı — aşağıdaki klasör veya ZIP butonlarını
                kullanabilirsiniz.
              </div>
            )}
          </div>

          {/* ADIM 2: Sürükle & Bırak Rehberi */}
          <div
            style={{
              background: 'var(--panel-2)',
              border: '1px solid var(--border)',
              borderRadius: 14,
              padding: 14,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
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
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  fontWeight: 800,
                  fontSize: 12.5,
                  color: 'var(--text-bright)',
                }}
              >
                <span
                  style={{
                    width: 22,
                    height: 22,
                    borderRadius: 99,
                    background: 'var(--accent-solid)',
                    color: '#fff',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: 11,
                    fontWeight: 900,
                  }}
                >
                  2
                </span>
                <span>
                  {selectedBrowser === 'firefox'
                    ? 'Firefox’a Eklentiyi Yükle'
                    : 'Klasörü Tarayıcı Penceresine Sürükle & Bırak'}
                </span>
              </div>

              <div
                style={{
                  display: 'flex',
                  background: 'var(--panel-3)',
                  padding: 2,
                  borderRadius: 8,
                  border: '1px solid var(--border)',
                }}
              >
                <button
                  type="button"
                  onClick={() => setSelectedBrowser('chrome')}
                  style={{
                    padding: '4px 9px',
                    borderRadius: 6,
                    border: 0,
                    fontSize: 10.5,
                    fontWeight: 700,
                    background:
                      selectedBrowser === 'chrome' ? 'var(--accent-solid)' : 'transparent',
                    color: selectedBrowser === 'chrome' ? '#fff' : 'var(--muted)',
                  }}
                >
                  Chrome / Edge / Brave
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedBrowser('firefox')}
                  style={{
                    padding: '4px 9px',
                    borderRadius: 6,
                    border: 0,
                    fontSize: 10.5,
                    fontWeight: 700,
                    background:
                      selectedBrowser === 'firefox' ? 'var(--accent-solid)' : 'transparent',
                    color: selectedBrowser === 'firefox' ? '#fff' : 'var(--muted)',
                  }}
                >
                  Firefox
                </button>
              </div>
            </div>

            {selectedBrowser === 'chrome' ? (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
                  gap: 8,
                }}
              >
                <div
                  style={{
                    background: 'var(--panel)',
                    border: '1px solid var(--border)',
                    borderRadius: 10,
                    padding: '10px 12px',
                    fontSize: 11,
                    lineHeight: 1.45,
                  }}
                >
                  <div style={{ fontWeight: 800, color: 'var(--text-bright)', marginBottom: 3 }}>
                    A) Geliştirici Modunu Aç
                  </div>
                  <span style={{ color: 'var(--muted)' }}>
                    Açılan eklentiler sayfasında sağ üstteki{' '}
                    <strong style={{ color: 'var(--text)' }}>Geliştirici Modu</strong> anahtarını
                    açık konuma getirin.
                  </span>
                </div>
                <div
                  style={{
                    background: 'var(--panel)',
                    border: '1px solid var(--border)',
                    borderRadius: 10,
                    padding: '10px 12px',
                    fontSize: 11,
                    lineHeight: 1.45,
                  }}
                >
                  <div style={{ fontWeight: 800, color: 'var(--text-bright)', marginBottom: 3 }}>
                    B) Klasörü Sürükle-Bırak
                  </div>
                  <span style={{ color: 'var(--muted)' }}>
                    Açılan Gezgin’deki <strong style={{ color: 'var(--text)' }}>extension</strong>{' '}
                    klasörünü tarayıcı sayfasına bırakın (veya <em>Paketlenmemiş öğe yükle</em> →{' '}
                    <kbd>Ctrl+V</kbd>).
                  </span>
                </div>
                <div
                  style={{
                    background: 'var(--panel)',
                    border: '1px solid var(--border)',
                    borderRadius: 10,
                    padding: '10px 12px',
                    fontSize: 11,
                    lineHeight: 1.45,
                  }}
                >
                  <div style={{ fontWeight: 800, color: '#22c55e', marginBottom: 3 }}>
                    C) Otomatik Bağlanır!
                  </div>
                  <span style={{ color: 'var(--muted)' }}>
                    Anahtar kopyalamanıza gerek yok. Eklenti saniyeler içinde VoltGet’e otomatik
                    bağlanır.
                  </span>
                </div>
              </div>
            ) : (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
                  gap: 8,
                }}
              >
                <div
                  style={{
                    background: 'var(--panel)',
                    border: '1px solid var(--border)',
                    borderRadius: 10,
                    padding: '10px 12px',
                    fontSize: 11,
                    lineHeight: 1.45,
                  }}
                >
                  <div style={{ fontWeight: 800, color: 'var(--text-bright)', marginBottom: 3 }}>
                    A) Geçici Eklenti Yükle
                  </div>
                  <span style={{ color: 'var(--muted)' }}>
                    Açılan <code>about:debugging</code> sayfasında{' '}
                    <strong style={{ color: 'var(--text)' }}>Geçici Eklenti Yükle...</strong>{' '}
                    butonuna tıklayın.
                  </span>
                </div>
                <div
                  style={{
                    background: 'var(--panel)',
                    border: '1px solid var(--border)',
                    borderRadius: 10,
                    padding: '10px 12px',
                    fontSize: 11,
                    lineHeight: 1.45,
                  }}
                >
                  <div style={{ fontWeight: 800, color: 'var(--text-bright)', marginBottom: 3 }}>
                    B) manifest.json Seç
                  </div>
                  <span style={{ color: 'var(--muted)' }}>
                    Adres çubuğuna <kbd>Ctrl+V</kbd> yapıştırıp{' '}
                    <strong style={{ color: 'var(--text)' }}>manifest.json</strong> dosyasını seçin.
                  </span>
                </div>
                <div
                  style={{
                    background: 'var(--panel)',
                    border: '1px solid var(--border)',
                    borderRadius: 10,
                    padding: '10px 12px',
                    fontSize: 11,
                    lineHeight: 1.45,
                  }}
                >
                  <div style={{ fontWeight: 800, color: '#22c55e', marginBottom: 3 }}>
                    C) Otomatik Bağlanır!
                  </div>
                  <span style={{ color: 'var(--muted)' }}>
                    Firefox eklentisi Native Messaging ile anahtarsız otomatik eşleşir.
                  </span>
                </div>
              </div>
            )}

            {/* Hızlı Araçlar */}
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <button
                type="button"
                onClick={handleOpenFolder}
                disabled={openingFolder}
                className="btn-secondary"
                style={{
                  padding: '6px 11px',
                  fontSize: 11,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                <FolderOpen size={13} />
                <span>{openingFolder ? t('openingFolder') : 'Eklenti Klasörünü Aç'}</span>
              </button>

              <button
                type="button"
                onClick={handleCopyPath}
                disabled={!extPath}
                className="btn-secondary"
                style={{
                  padding: '6px 11px',
                  fontSize: 11,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                <Copy size={13} />
                <span>Klasör Yolunu Kopyala</span>
              </button>

              <button
                type="button"
                onClick={handleExportZip}
                disabled={zipping}
                className="btn-secondary"
                style={{
                  padding: '6px 11px',
                  fontSize: 11,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                <Download size={13} />
                <span>{zipping ? t('zippingState') : 'ZIP Paketi Al'}</span>
              </button>
            </div>
          </div>

          {/* GELİŞMİŞ / MANUEL EŞLEŞTİRME (Varsayılan olarak kapalı — temiz arayüz) */}
          <div
            style={{
              background: 'var(--panel-2)',
              border: '1px solid var(--border)',
              borderRadius: 12,
              overflow: 'hidden',
            }}
          >
            <button
              type="button"
              onClick={() => setShowAdvanced(v => !v)}
              style={{
                width: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '10px 14px',
                background: 'transparent',
                border: 0,
                color: 'var(--muted)',
                fontSize: 11.5,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                <ShieldCheck size={14} color="#4ade80" />
                <span>Gelişmiş: Manuel Bağlantı Anahtarı & Native Host Yenileme</span>
              </span>
              {showAdvanced ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
            </button>

            {showAdvanced && (
              <div
                style={{
                  padding: '10px 14px 14px',
                  borderTop: '1px solid var(--border)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div style={{ fontSize: 11, color: 'var(--muted)', lineHeight: 1.5 }}>
                  Normalde hiçbir şey yapmanız gerekmez (sabit eklenti kimliği:{' '}
                  <code className="tech-mono" style={{ color: 'var(--text)' }}>
                    {nativeHost.defaultExtensionId || 'gnjaimcfoedbikigmjnlockkhcdhiphi'}
                  </code>
                  ). Eğer farklı bir kimlikle özel kurulum yaptıysanız veya bağlantı kurulmadıysa
                  aşağıdan yenileyebilirsiniz.
                </div>

                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <input
                    type="text"
                    value={chromiumExtId}
                    onChange={e => setChromiumExtId(e.target.value)}
                    placeholder="Ekstra 32 harflik Chromium Eklenti Kimliği (isteğe bağlı)"
                    className="tech-mono"
                    style={{
                      flex: '1 1 220px',
                      padding: '7px 10px',
                      borderRadius: 8,
                      fontSize: 11,
                    }}
                  />
                  <button
                    type="button"
                    disabled={registeringNm}
                    onClick={handleRegisterNativeHost}
                    className="btn-premium"
                    style={{
                      padding: '7px 12px',
                      fontSize: 11,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                    }}
                  >
                    <Globe size={13} />
                    <span>{registeringNm ? 'Yenileniyor...' : 'Native Host Yenile'}</span>
                  </button>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn-secondary"
                    style={{
                      padding: '6px 11px',
                      fontSize: 11,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                    }}
                    onClick={async () => {
                      try {
                        await window.api.copyExtensionToken();
                        toast.success(t('extensionTokenCopied'));
                      } catch {
                        toast.error(t('error'));
                      }
                    }}
                  >
                    <Copy size={13} />
                    <span>{t('extensionCopyToken')}</span>
                  </button>
                  <span style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                    <Zap size={11} style={{ display: 'inline', verticalAlign: 'middle' }} /> Sadece
                    manuel eşleştirme gerektiğinde eklenti penceresine yapıştırın.
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
