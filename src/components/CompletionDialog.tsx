import { useEffect, useState } from 'react';
import {
  Archive,
  CheckCircle2,
  Copy,
  FileCheck,
  FileText,
  FolderOpen,
  Music,
  Play,
  ShieldCheck,
  Video,
  X,
} from './icons';
import { useAppSettings } from '../context/AppSettingsContext';
import { useToast } from '../context/ToastContext';
import { formatBytes } from '../utils/speed';

export interface CompletedDownloadItem {
  id: string;
  filePath: string;
  fileName: string;
  size: number;
  url?: string;
  thumbnail?: string;
  elapsedSec?: number;
  completedAt: number;
}

interface Props {
  items: CompletedDownloadItem[];
  onCloseAll: () => void;
  onDismissCurrent: (id: string) => void;
}

const ARCHIVE_RE = /\.(zip|rar|7z|tar|gz|tgz|bz2|xz)$/i;
const VIDEO_RE = /\.(mp4|mkv|webm|avi|mov|flv|m4v|ts)$/i;
const AUDIO_RE = /\.(mp3|m4a|flac|wav|ogg|aac|opus)$/i;
const DOC_RE = /\.(pdf|doc|docx|xls|xlsx|ppt|pptx|epub|txt|csv)$/i;

function extractDomain(u?: string): string {
  if (!u) return '';
  try {
    return new URL(u).hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}

function formatDuration(sec?: number): string {
  if (!sec || sec <= 0) return '—';
  const s = Math.max(1, Math.round(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m === 0) return `${s} sn`;
  return `${m} dk ${r} sn`;
}

function getFileTypeMeta(fileName: string) {
  if (VIDEO_RE.test(fileName)) {
    return { icon: <Video size={22} color="#38bdf8" />, label: 'Video', accent: '#38bdf8' };
  }
  if (AUDIO_RE.test(fileName)) {
    return { icon: <Music size={22} color="#c084fc" />, label: 'Ses', accent: '#c084fc' };
  }
  if (ARCHIVE_RE.test(fileName)) {
    return { icon: <Archive size={22} color="#fb923c" />, label: 'Arşiv', accent: '#fb923c' };
  }
  if (DOC_RE.test(fileName)) {
    return { icon: <FileText size={22} color="#fbbf24" />, label: 'Belge', accent: '#fbbf24' };
  }
  return { icon: <FileCheck size={22} color="#22c55e" />, label: 'Dosya', accent: '#22c55e' };
}

export default function CompletionDialog({ items, onCloseAll, onDismissCurrent }: Props) {
  const { t } = useAppSettings();
  const toast = useToast();
  const [index, setIndex] = useState(0);
  const [hashById, setHashById] = useState<Record<string, { loading: boolean; value?: string }>>(
    {}
  );
  const [extractById, setExtractById] = useState<
    Record<string, { loading: boolean; ok?: boolean; msg?: string }>
  >({});

  // Keep index within bounds when items change
  useEffect(() => {
    if (index >= items.length && items.length > 0) {
      setIndex(items.length - 1);
    }
  }, [items.length, index]);

  if (!items.length) return null;

  const current = items[Math.min(index, items.length - 1)];
  const meta = getFileTypeMeta(current.fileName);
  const domain = extractDomain(current.url);
  const isArchive = ARCHIVE_RE.test(current.filePath || current.fileName);
  const avgSpeed =
    current.size > 0 && current.elapsedSec && current.elapsedSec > 0
      ? Math.round(current.size / current.elapsedSec)
      : 0;
  const hashState = hashById[current.id];
  const extractState = extractById[current.id];

  const handleComputeHash = async () => {
    if (!current.filePath || hashState?.loading) return;
    setHashById(prev => ({ ...prev, [current.id]: { loading: true } }));
    try {
      const res = window.api?.verifyChecksum
        ? await window.api.verifyChecksum({
            filePath: current.filePath,
            expected: '',
            algorithm: 'sha256',
          })
        : await window.api?.computeFileHash?.(current.filePath, 'sha256');
      const val = (res as any)?.actual || (res as any)?.hash || '';
      if (val) {
        setHashById(prev => ({ ...prev, [current.id]: { loading: false, value: val } }));
        toast.success('SHA-256 hesaplandı');
      } else {
        setHashById(prev => ({ ...prev, [current.id]: { loading: false } }));
        toast.error((res as any)?.error || 'Hash hesaplanamadı');
      }
    } catch (e: any) {
      setHashById(prev => ({ ...prev, [current.id]: { loading: false } }));
      toast.error(String(e?.message || e));
    }
  };

  const handleExtractArchive = async () => {
    if (!current.filePath || extractState?.loading) return;
    setExtractById(prev => ({
      ...prev,
      [current.id]: { loading: true, msg: 'Arşiv çıkarılıyor...' },
    }));
    try {
      const res = await window.api?.extractArchive?.({ archivePath: current.filePath });
      if (res?.ok) {
        setExtractById(prev => ({
          ...prev,
          [current.id]: {
            loading: false,
            ok: true,
            msg: `Çıkarıldı: ${res.extractedDir || ''}`,
          },
        }));
        toast.success('Arşiv başarıyla çıkarıldı');
      } else {
        setExtractById(prev => ({
          ...prev,
          [current.id]: {
            loading: false,
            ok: false,
            msg: res?.error || 'Arşiv çıkarılamadı',
          },
        }));
        toast.error(res?.error || 'Arşiv çıkarılamadı');
      }
    } catch (e: any) {
      setExtractById(prev => ({
        ...prev,
        [current.id]: { loading: false, ok: false, msg: String(e?.message || e) },
      }));
    }
  };

  const handleCopy = (val: string, label: string) => {
    navigator.clipboard?.writeText(val);
    toast.info(`${label} kopyalandı`);
  };

  return (
    <div
      onClick={onCloseAll}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 999999,
        background: 'rgba(3, 6, 15, 0.68)',
        backdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
        animation: 'fadeIn 0.16s ease',
      }}
    >
      <div
        onClick={e => e.stopPropagation()}
        className="card-premium animate-slide-up"
        style={{
          background: 'var(--panel)',
          border: '1px solid color-mix(in srgb, #22c55e 40%, var(--border-2))',
          borderRadius: 18,
          width: 'min(500px, calc(100vw - 32px))',
          boxShadow: '0 28px 70px rgba(0,0,0,0.82)',
          overflow: 'hidden',
        }}
      >
        {/* Başlık */}
        <div
          style={{
            background: 'var(--panel-2)',
            padding: '13px 16px',
            borderBottom: '1px solid var(--border)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
            <div
              style={{
                width: 30,
                height: 30,
                borderRadius: 9,
                background: 'rgba(34, 197, 94, 0.16)',
                border: '1px solid rgba(34, 197, 94, 0.35)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <CheckCircle2 size={17} color="#22c55e" />
            </div>
            <div>
              <div style={{ fontWeight: 900, fontSize: 13.5, color: 'var(--text-bright)' }}>
                {t('downloadDoneTitle')}
              </div>
              <div style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                {domain ? `${domain} kaynağından kaydedildi` : 'Dosya kullanıma hazır'}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {items.length > 1 && (
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  background: 'var(--panel-3)',
                  border: '1px solid var(--border)',
                  borderRadius: 8,
                  padding: '2px 5px',
                  fontSize: 11,
                  fontWeight: 700,
                }}
              >
                <button
                  type="button"
                  disabled={index <= 0}
                  onClick={() => setIndex(i => Math.max(0, i - 1))}
                  style={{
                    background: 'transparent',
                    border: 0,
                    color: index <= 0 ? 'var(--muted)' : 'var(--text-bright)',
                    cursor: index <= 0 ? 'default' : 'pointer',
                    padding: '1px 4px',
                  }}
                >
                  ‹
                </button>
                <span className="tech-mono" style={{ fontSize: 10.5 }}>
                  {index + 1} / {items.length}
                </span>
                <button
                  type="button"
                  disabled={index >= items.length - 1}
                  onClick={() => setIndex(i => Math.min(items.length - 1, i + 1))}
                  style={{
                    background: 'transparent',
                    border: 0,
                    color: index >= items.length - 1 ? 'var(--muted)' : 'var(--text-bright)',
                    cursor: index >= items.length - 1 ? 'default' : 'pointer',
                    padding: '1px 4px',
                  }}
                >
                  ›
                </button>
              </div>
            )}
            <button
              type="button"
              onClick={onCloseAll}
              title={t('close')}
              style={{
                width: 28,
                height: 28,
                borderRadius: 8,
                border: '1px solid var(--border)',
                background: 'var(--panel)',
                color: 'var(--muted)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
              }}
            >
              <X size={14} />
            </button>
          </div>
        </div>

        {/* Gövde */}
        <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
          {/* Dosya Kartı */}
          <div
            style={{
              background: 'var(--panel-2)',
              border: '1px solid var(--border)',
              borderRadius: 12,
              padding: 12,
              display: 'flex',
              alignItems: 'center',
              gap: 12,
            }}
          >
            {current.thumbnail ? (
              <img
                src={current.thumbnail}
                alt=""
                style={{
                  width: 78,
                  height: 48,
                  objectFit: 'cover',
                  borderRadius: 8,
                  border: '1px solid var(--border)',
                  flexShrink: 0,
                }}
              />
            ) : (
              <div
                style={{
                  width: 46,
                  height: 46,
                  borderRadius: 11,
                  background: `color-mix(in srgb, ${meta.accent} 14%, var(--panel))`,
                  border: `1px solid color-mix(in srgb, ${meta.accent} 35%, transparent)`,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                {meta.icon}
              </div>
            )}
            <div style={{ flex: 1, minWidth: 0 }}>
              <div
                style={{
                  fontSize: 13.5,
                  fontWeight: 800,
                  color: 'var(--text-bright)',
                  wordBreak: 'break-word',
                  lineHeight: 1.35,
                }}
              >
                {current.fileName}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4 }}>
                <span
                  style={{
                    fontSize: 10,
                    fontWeight: 800,
                    padding: '2px 7px',
                    borderRadius: 6,
                    background: `color-mix(in srgb, ${meta.accent} 15%, transparent)`,
                    color: meta.accent,
                  }}
                >
                  {meta.label}
                </span>
                {current.size > 0 && (
                  <span className="tech-mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                    {formatBytes(current.size)}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Özet Metrik Şeridi */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
            <div
              style={{
                background: 'var(--panel-2)',
                border: '1px solid var(--border)',
                borderRadius: 10,
                padding: '8px 10px',
              }}
            >
              <div style={{ fontSize: 10, color: 'var(--muted)' }}>Boyut</div>
              <div
                className="tech-mono"
                style={{
                  fontSize: 12.5,
                  fontWeight: 800,
                  color: 'var(--text-bright)',
                  marginTop: 2,
                }}
              >
                {current.size > 0 ? formatBytes(current.size) : '—'}
              </div>
            </div>
            <div
              style={{
                background: 'var(--panel-2)',
                border: '1px solid var(--border)',
                borderRadius: 10,
                padding: '8px 10px',
              }}
            >
              <div style={{ fontSize: 10, color: 'var(--muted)' }}>Süre</div>
              <div
                className="tech-mono"
                style={{
                  fontSize: 12.5,
                  fontWeight: 800,
                  color: 'var(--text-bright)',
                  marginTop: 2,
                }}
              >
                {formatDuration(current.elapsedSec)}
              </div>
            </div>
            <div
              style={{
                background: 'var(--panel-2)',
                border: '1px solid var(--border)',
                borderRadius: 10,
                padding: '8px 10px',
              }}
            >
              <div style={{ fontSize: 10, color: 'var(--muted)' }}>Ort. Hız</div>
              <div
                className="tech-mono"
                style={{ fontSize: 12.5, fontWeight: 800, color: '#22c55e', marginTop: 2 }}
              >
                {avgSpeed > 0 ? `${formatBytes(avgSpeed)}/s` : '—'}
              </div>
            </div>
          </div>

          {/* Tam Kayıt Yolu */}
          <div
            style={{
              background: 'var(--panel-2)',
              border: '1px solid var(--border)',
              borderRadius: 10,
              padding: '8px 10px',
              display: 'flex',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <span
              className="tech-mono"
              style={{
                flex: 1,
                fontSize: 10.5,
                color: 'var(--muted)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
              title={current.filePath}
            >
              {current.filePath}
            </span>
            <button
              type="button"
              onClick={() => handleCopy(current.filePath, 'Dosya yolu')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '4px 8px',
                borderRadius: 6,
                border: '1px solid var(--border)',
                background: 'var(--panel)',
                color: 'var(--text)',
                fontSize: 10.5,
                fontWeight: 600,
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              <Copy size={11} />
              <span>Yolu Kopyala</span>
            </button>
          </div>

          {/* Arşiv Çıkarma veya SHA-256 Çıktısı */}
          {extractState?.msg && (
            <div
              style={{
                fontSize: 11,
                padding: '8px 10px',
                borderRadius: 9,
                background: extractState.ok ? 'var(--badge-success-bg)' : 'var(--panel-2)',
                border: '1px solid var(--border)',
                color: extractState.ok ? 'var(--badge-success-text)' : 'var(--text)',
              }}
            >
              📦 {extractState.msg}
            </div>
          )}

          {hashState?.value && (
            <div
              style={{
                background: 'var(--panel-2)',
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
                onClick={() => handleCopy(hashState.value!, 'SHA-256')}
                style={{
                  padding: '3px 7px',
                  borderRadius: 6,
                  border: '1px solid var(--border)',
                  background: 'var(--panel)',
                  color: 'var(--text)',
                  fontSize: 10,
                  cursor: 'pointer',
                }}
              >
                Kopyala
              </button>
            </div>
          )}

          {/* Birincil Eylemler */}
          <div style={{ display: 'flex', gap: 8, marginTop: 2 }}>
            <button
              type="button"
              onClick={() => {
                if (current.filePath) window.api?.openFile?.(current.filePath);
                onDismissCurrent(current.id);
              }}
              style={{
                flex: 1.3,
                padding: '10px 14px',
                borderRadius: 10,
                fontSize: 12.5,
                fontWeight: 800,
                border: 0,
                background: 'linear-gradient(135deg, var(--accent-from), var(--accent-to))',
                color: '#fff',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
                cursor: 'pointer',
              }}
            >
              <Play size={14} />
              <span>{t('openFile')}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                if (current.filePath) window.api?.showInFolder?.(current.filePath);
                onDismissCurrent(current.id);
              }}
              style={{
                flex: 1.2,
                padding: '10px 12px',
                borderRadius: 10,
                fontSize: 12,
                fontWeight: 700,
                border: '1px solid var(--border)',
                background: 'var(--panel-2)',
                color: 'var(--text-bright)',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
                cursor: 'pointer',
              }}
            >
              <FolderOpen size={14} />
              <span>{t('showInFolder')}</span>
            </button>
          </div>

          {/* İkincil Araçlar: Arşiv Çıkar / SHA-256 / URL Kopyala / Kapat */}
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {isArchive && (
              <button
                type="button"
                disabled={extractState?.loading}
                onClick={handleExtractArchive}
                style={{
                  flex: 1,
                  padding: '7px 10px',
                  borderRadius: 8,
                  border: '1px solid var(--border)',
                  background: 'var(--panel-2)',
                  color: 'var(--text)',
                  fontSize: 11,
                  fontWeight: 700,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 5,
                  cursor: 'pointer',
                }}
              >
                <Archive size={13} />
                <span>{extractState?.loading ? 'Çıkarılıyor...' : 'Arşivi Çıkar'}</span>
              </button>
            )}
            <button
              type="button"
              disabled={hashState?.loading}
              onClick={handleComputeHash}
              style={{
                flex: 1,
                padding: '7px 10px',
                borderRadius: 8,
                border: '1px solid var(--border)',
                background: 'var(--panel-2)',
                color: 'var(--text)',
                fontSize: 11,
                fontWeight: 700,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 5,
                cursor: 'pointer',
              }}
            >
              <ShieldCheck size={13} />
              <span>{hashState?.loading ? 'Hesaplanıyor...' : 'SHA-256'}</span>
            </button>
            {current.url && (
              <button
                type="button"
                onClick={() => handleCopy(current.url!, 'İndirme bağlantısı')}
                style={{
                  padding: '7px 10px',
                  borderRadius: 8,
                  border: '1px solid var(--border)',
                  background: 'var(--panel-2)',
                  color: 'var(--text)',
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                URL Kopyala
              </button>
            )}
            <button
              type="button"
              onClick={() => onDismissCurrent(current.id)}
              style={{
                padding: '7px 14px',
                borderRadius: 8,
                border: '1px solid var(--border)',
                background: 'transparent',
                color: 'var(--muted)',
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {t('close')}
            </button>
          </div>

          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              fontSize: 11,
              color: 'var(--muted)',
              cursor: 'pointer',
              marginTop: 2,
            }}
          >
            <input
              type="checkbox"
              onChange={e => {
                if (e.target.checked) {
                  window.api?.setConfig?.({ completionDialog: false })?.catch?.(() => {});
                }
              }}
            />
            <span>{t('dontShowAgain')}</span>
          </label>
        </div>
      </div>
    </div>
  );
}
