import { useEffect, useState, type CSSProperties } from 'react';
import { useToast } from '../context/ToastContext';

interface ProFeaturesSettingsProps {
  cfg: any;
  saveCfg: (patch: any) => void;
  inputStyle: CSSProperties;
}

export default function ProFeaturesSettings({
  cfg,
  saveCfg,
  inputStyle,
}: ProFeaturesSettingsProps) {
  const toast = useToast();

  // Arşiv parola listesi
  const [passwordsText, setPasswordsText] = useState(
    Array.isArray(cfg.archivePasswords) ? cfg.archivePasswords.join('\n') : ''
  );

  // Debrid
  const [debridTesting, setDebridTesting] = useState(false);
  const [debridInfo, setDebridInfo] = useState<string>('');

  // RSS
  const [rssFeeds, setRssFeeds] = useState<any[]>([]);
  const [rssName, setRssName] = useState('');
  const [rssUrl, setRssUrl] = useState('');
  const [rssInclude, setRssInclude] = useState('');
  const [rssExclude, setRssExclude] = useState('');
  const [rssInterval, setRssInterval] = useState(30);
  const [rssPolling, setRssPolling] = useState(false);

  // Uzaktan erişim / aria2 JSON-RPC
  const [remoteStatus, setRemoteStatus] = useState<{
    running: boolean;
    port: number;
    token: string;
    urls: string[];
    rpcEndpoint: string;
  } | null>(null);
  const [remotePort, setRemotePort] = useState<number>(cfg.remoteServer?.port || 6800);
  const [remoteBusy, setRemoteBusy] = useState(false);

  // Bağlantı & Araç Teşhisi
  const [diag, setDiag] = useState<any>(null);
  const [diagLoading, setDiagLoading] = useState(false);

  useEffect(() => {
    setPasswordsText(Array.isArray(cfg.archivePasswords) ? cfg.archivePasswords.join('\n') : '');
  }, [cfg.archivePasswords]);

  useEffect(() => {
    window.api?.getRssFeeds?.().then(list => {
      if (Array.isArray(list)) setRssFeeds(list);
    });
    window.api?.getRemoteStatus?.().then(st => {
      if (st) {
        setRemoteStatus(st);
        setRemotePort(st.port || 6800);
      }
    });
  }, []);

  const btnStyle: CSSProperties = {
    background: 'var(--panel-2)',
    color: 'var(--text)',
    border: '1px solid var(--border)',
    padding: '7px 12px',
    borderRadius: 9,
    fontSize: 12,
    fontWeight: 700,
    cursor: 'pointer',
  };

  const primaryBtn: CSSProperties = {
    color: '#fff',
    border: 0,
    padding: '7px 12px',
    borderRadius: 9,
    fontSize: 12,
    fontWeight: 700,
    cursor: 'pointer',
  };

  async function handleTestDebrid() {
    const provider = cfg.debrid?.provider || 'realdebrid';
    const apiKey = cfg.debrid?.apiKey || '';
    if (!apiKey.trim()) {
      toast.warning('Önce Debrid API anahtarınızı girin');
      return;
    }
    setDebridTesting(true);
    setDebridInfo('');
    try {
      const res = await window.api?.testDebrid?.({ provider, apiKey });
      if (res?.ok) {
        const msg = `✓ Bağlandı: ${res.username || provider} (${res.plan || 'Aktif'})`;
        setDebridInfo(msg);
        toast.success(msg);
      } else {
        const err = res?.error || 'Bağlantı başarısız';
        setDebridInfo(`⚠️ ${err}`);
        toast.error(err);
      }
    } catch (e: any) {
      toast.error(String(e?.message || e));
    } finally {
      setDebridTesting(false);
    }
  }

  async function handleAddRssFeed() {
    if (!rssUrl.trim() || !/^https?:\/\//i.test(rssUrl.trim())) {
      toast.warning('Geçerli bir RSS / Atom URL girin');
      return;
    }
    const next = [
      ...rssFeeds,
      {
        id: Date.now().toString(36),
        name: rssName.trim() || new URL(rssUrl.trim()).hostname,
        url: rssUrl.trim(),
        enabled: true,
        includeKeywords: rssInclude.trim(),
        excludeKeywords: rssExclude.trim(),
        intervalMinutes: Math.max(5, rssInterval || 30),
      },
    ];
    const saved = await window.api?.saveRssFeeds?.(next);
    setRssFeeds(Array.isArray(saved) ? saved : next);
    setRssName('');
    setRssUrl('');
    setRssInclude('');
    setRssExclude('');
    toast.success('RSS beslemesi eklendi');
  }

  async function handleRemoveRss(id: string) {
    const next = rssFeeds.filter(f => f.id !== id);
    const saved = await window.api?.saveRssFeeds?.(next);
    setRssFeeds(Array.isArray(saved) ? saved : next);
  }

  async function handlePollRss(feedId?: string) {
    setRssPolling(true);
    try {
      const res = await window.api?.pollRssNow?.(feedId);
      if (res?.feeds) setRssFeeds(res.feeds);
      toast.info(
        res?.totalMatched
          ? `RSS tarandı: ${res.totalMatched} yeni öğe kuyruğa eklendi`
          : 'RSS tarandı: yeni eşleşen öğe yok'
      );
    } catch (e: any) {
      toast.error(String(e?.message || e));
    } finally {
      setRssPolling(false);
    }
  }

  async function handleToggleRemote(enabled: boolean) {
    setRemoteBusy(true);
    try {
      const res = await window.api?.toggleRemoteServer?.({ enabled, port: remotePort });
      if (res) {
        setRemoteStatus(res);
        if (res.error) toast.error(res.error);
        else
          toast.success(
            enabled ? `Uzaktan sunucu başlatıldı (port ${res.port})` : 'Uzaktan sunucu durduruldu'
          );
      }
    } catch (e: any) {
      toast.error(String(e?.message || e));
    } finally {
      setRemoteBusy(false);
    }
  }

  async function handleRunDiagnostics() {
    setDiagLoading(true);
    try {
      const res = await window.api?.runDiagnostics?.();
      setDiag(res);
    } catch (e: any) {
      toast.error(String(e?.message || e));
    } finally {
      setDiagLoading(false);
    }
  }

  return (
    <>
      {/* 1. Otomatik Arşiv Çıkarma */}
      <div className="card-premium" style={{ borderRadius: 18, padding: 18 }}>
        <div style={{ fontWeight: 800, fontSize: 13, marginBottom: 4 }}>
          📦 Otomatik Arşiv Çıkarma (ZIP / 7z / RAR / TAR)
        </div>
        <div className="text-muted" style={{ fontSize: 11, marginBottom: 10 }}>
          İndirme tamamlandığında arşivleri otomatik olarak alt klasöre açar. RAR ve şifreli
          arşivler için 7-Zip kullanılır.
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12 }}>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={!!cfg.autoExtractArchives}
              onChange={e => saveCfg({ autoExtractArchives: e.target.checked })}
            />
            İndirme bitince ZIP / 7z / RAR / TAR arşivlerini otomatik çıkar
          </label>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={!!cfg.archiveDeleteAfterExtract}
              onChange={e => saveCfg({ archiveDeleteAfterExtract: e.target.checked })}
            />
            Başarılı çıkarmadan sonra arşiv dosyasını Çöp Kutusu&apos;na taşı
          </label>
          <label style={{ fontSize: 12, marginTop: 4 }}>
            Kayıtlı Arşiv Parolaları (her satıra bir parola)
            <textarea
              rows={2}
              value={passwordsText}
              onChange={e => setPasswordsText(e.target.value)}
              onBlur={() =>
                saveCfg({
                  archivePasswords: passwordsText
                    .split(/\r?\n/)
                    .map((s: string) => s.trim())
                    .filter(Boolean),
                })
              }
              placeholder="ornek-parola-1&#10;ornek-parola-2"
              style={{ ...inputStyle, fontFamily: 'monospace', resize: 'vertical' }}
            />
          </label>
        </div>
      </div>

      {/* 2. IDM Geçişi & Tam Liste Yedekleme */}
      <div className="card-premium" style={{ borderRadius: 18, padding: 18 }}>
        <div style={{ fontWeight: 800, fontSize: 13, marginBottom: 4 }}>
          💾 Tam Liste Yedekleme &amp; IDM (.ef2) Geçişi
        </div>
        <div className="text-muted" style={{ fontSize: 11, marginBottom: 10 }}>
          Tüm indirme geçmişini, kuyruğu, özel kategorileri, site kurallarını ve RSS akışlarını tek
          dosyada yedekleyin veya IDM .ef2 dışa aktarımını içe aktarın.
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            style={btnStyle}
            onClick={async () => {
              const r = await window.api?.exportListBackup?.();
              if (r && !r.canceled) {
                toast.success(
                  `Yedek kaydedildi (${r.historyCount || 0} geçmiş, ${r.queueCount || 0} kuyruk)`
                );
              }
            }}
          >
            📤 Tam Listeyi Yedekle
          </button>
          <button
            type="button"
            style={btnStyle}
            onClick={async () => {
              const r = await window.api?.importListBackup?.();
              if (r && !r.canceled) {
                toast.success(
                  `Yedek geri yüklendi (+${r.addedHistory || 0} geçmiş, +${r.addedQueue || 0} kuyruk)`
                );
              }
            }}
          >
            📥 Yedekten Geri Yükle
          </button>
          <button
            type="button"
            className="brand-gradient"
            style={primaryBtn}
            onClick={async () => {
              const r = await window.api?.importIdmList?.();
              if (r && !r.canceled && r.items.length > 0) {
                for (const item of r.items) {
                  await window.api?.queueDownload?.({
                    url: item.url,
                    referer: item.referer,
                    cookie: item.cookie,
                    userAgent: item.userAgent,
                    filename: item.filename,
                    title:
                      item.filename ||
                      item.url.split('/').pop()?.split('?')[0] ||
                      'IDM İçe Aktarım',
                  });
                }
                toast.success(`IDM listesinden ${r.items.length} bağlantı kuyruğa aktarıldı`);
              } else if (r && !r.canceled) {
                toast.warning('Dosyada geçerli bağlantı bulunamadı');
              }
            }}
          >
            ⚡ IDM (.ef2 / .txt) İçe Aktar
          </button>
        </div>
      </div>

      {/* 3. Debrid Hesapları */}
      <div className="card-premium" style={{ borderRadius: 18, padding: 18 }}>
        <div style={{ fontWeight: 800, fontSize: 13, marginBottom: 4 }}>
          🚀 Debrid Servisleri (Real-Debrid / AllDebrid / Premiumize / TorBox)
        </div>
        <div className="text-muted" style={{ fontSize: 11, marginBottom: 10 }}>
          Dosya barındırma linklerini Debrid API üzerinden doğrudan yüksek hızlı bağlantıya çevirir.
          API anahtarınız Windows OS şifrelemesi ile saklanır.
        </div>
        <label
          style={{
            display: 'flex',
            gap: 8,
            alignItems: 'center',
            fontSize: 12,
            marginBottom: 10,
            cursor: 'pointer',
          }}
        >
          <input
            type="checkbox"
            checked={!!cfg.debrid?.enabled}
            onChange={e =>
              saveCfg({ debrid: { ...(cfg.debrid || {}), enabled: e.target.checked } })
            }
          />
          Desteklenen bağlantılarda Debrid&apos;i otomatik kullan
        </label>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <label style={{ flex: 1, minWidth: 140, fontSize: 12 }}>
            Sağlayıcı
            <select
              value={cfg.debrid?.provider || 'realdebrid'}
              onChange={e =>
                saveCfg({ debrid: { ...(cfg.debrid || {}), provider: e.target.value } })
              }
              style={{ ...inputStyle, cursor: 'pointer' }}
            >
              <option value="realdebrid">Real-Debrid</option>
              <option value="alldebrid">AllDebrid</option>
              <option value="premiumize">Premiumize</option>
              <option value="torbox">TorBox</option>
            </select>
          </label>
          <label style={{ flex: 2, minWidth: 200, fontSize: 12 }}>
            API Anahtarı (Token)
            <input
              type="password"
              value={cfg.debrid?.apiKey || ''}
              onChange={e => saveCfg({ debrid: { ...(cfg.debrid || {}), apiKey: e.target.value } })}
              placeholder="Debrid API anahtarınızı yapıştırın..."
              style={inputStyle}
            />
          </label>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 10 }}>
          <button
            type="button"
            style={btnStyle}
            disabled={debridTesting}
            onClick={handleTestDebrid}
          >
            {debridTesting ? '⏳ Test ediliyor...' : '🔌 Hesabı Test Et'}
          </button>
          {debridInfo && <span style={{ fontSize: 11 }}>{debridInfo}</span>}
        </div>
      </div>

      {/* 4. RSS / Atom Besleme Takibi */}
      <div className="card-premium" style={{ borderRadius: 18, padding: 18 }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: 6,
          }}
        >
          <div style={{ fontWeight: 800, fontSize: 13 }}>📡 RSS / Atom Besleme Takibi</div>
          <button
            type="button"
            style={btnStyle}
            disabled={rssPolling || rssFeeds.length === 0}
            onClick={() => void handlePollRss()}
          >
            {rssPolling ? '⏳ Taranıyor...' : '🔄 Şimdi Tara'}
          </button>
        </div>
        <div className="text-muted" style={{ fontSize: 11, marginBottom: 10 }}>
          RSS/Atom akışlarını düzenli aralıklarla izler; anahtar kelime kuralına uyan yeni dosya
          veya magnet bağlantılarını otomatik indirir.
        </div>
        {rssFeeds.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 10 }}>
            {rssFeeds.map(f => (
              <div
                key={f.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  background: 'var(--panel-2)',
                  border: '1px solid var(--border)',
                  borderRadius: 10,
                  padding: '6px 10px',
                  fontSize: 11,
                }}
              >
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 700 }}>{f.name}</div>
                  <div
                    className="text-muted"
                    style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                  >
                    {f.url} {f.includeKeywords ? `• +[${f.includeKeywords}]` : ''}
                    {f.lastError ? ` • ⚠️ ${f.lastError}` : ''}
                  </div>
                </div>
                <button type="button" style={btnStyle} onClick={() => void handlePollRss(f.id)}>
                  Tara
                </button>
                <button
                  type="button"
                  style={{ ...btnStyle, color: 'var(--badge-danger-text)' }}
                  onClick={() => void handleRemoveRss(f.id)}
                >
                  Sil
                </button>
              </div>
            ))}
          </div>
        )}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <input
            type="text"
            value={rssName}
            onChange={e => setRssName(e.target.value)}
            placeholder="Besleme adı"
            style={{ ...inputStyle, flex: 1, minWidth: 120 }}
          />
          <input
            type="text"
            value={rssUrl}
            onChange={e => setRssUrl(e.target.value)}
            placeholder="https://site.com/feed.xml"
            style={{ ...inputStyle, flex: 2, minWidth: 190 }}
          />
          <input
            type="text"
            value={rssInclude}
            onChange={e => setRssInclude(e.target.value)}
            placeholder="Dahil kelimeler (1080p, tr)"
            style={{ ...inputStyle, flex: 1, minWidth: 140 }}
          />
          <input
            type="text"
            value={rssExclude}
            onChange={e => setRssExclude(e.target.value)}
            placeholder="Hariç (cam, sample)"
            style={{ ...inputStyle, flex: 1, minWidth: 120 }}
          />
          <input
            type="number"
            min={5}
            max={1440}
            value={rssInterval}
            onChange={e => setRssInterval(parseInt(e.target.value, 10) || 30)}
            title="Kontrol aralığı (dakika)"
            style={{ ...inputStyle, width: 78 }}
          />
        </div>
        <button
          type="button"
          className="brand-gradient"
          style={{ ...primaryBtn, marginTop: 8 }}
          onClick={() => void handleAddRssFeed()}
        >
          ＋ RSS Beslemesi Ekle
        </button>
      </div>

      {/* 5. LAN Mobil Uzaktan Kumanda & aria2 JSON-RPC */}
      <div className="card-premium" style={{ borderRadius: 18, padding: 18 }}>
        <div style={{ fontWeight: 800, fontSize: 13, marginBottom: 4 }}>
          📱 LAN Uzaktan Kumanda &amp; aria2 JSON-RPC Sunucusu
        </div>
        <div className="text-muted" style={{ fontSize: 11, marginBottom: 10 }}>
          Aynı Wi-Fi ağındaki telefonunuzdan tarayıcıyla indirme ekleyin veya Sonarr/Radarr/script
          araçlarını <code>/jsonrpc</code> (aria2 uyumlu) üzerinden VoltGet&apos;e bağlayın.
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <label style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 6 }}>
            Port:
            <input
              type="number"
              min={1024}
              max={65535}
              value={remotePort}
              onChange={e => setRemotePort(parseInt(e.target.value, 10) || 6800)}
              style={{ ...inputStyle, width: 90, marginTop: 0 }}
            />
          </label>
          <button
            type="button"
            className={remoteStatus?.running ? undefined : 'brand-gradient'}
            style={remoteStatus?.running ? btnStyle : primaryBtn}
            disabled={remoteBusy}
            onClick={() => void handleToggleRemote(!remoteStatus?.running)}
          >
            {remoteStatus?.running ? '⏹️ Sunucuyu Durdur' : '▶️ Sunucuyu Başlat'}
          </button>
        </div>
        {remoteStatus?.running && (
          <div
            style={{
              marginTop: 10,
              padding: 10,
              borderRadius: 10,
              background: 'var(--panel-2)',
              border: '1px solid var(--border)',
              fontSize: 11,
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            <div>
              <strong>aria2 JSON-RPC:</strong> <code>{remoteStatus.rpcEndpoint}</code> • Secret:{' '}
              <code>{remoteStatus.token}</code>
            </div>
            {(remoteStatus.urls || []).map(u => (
              <div key={u} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <code style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>{u}</code>
                <button
                  type="button"
                  style={btnStyle}
                  onClick={() => {
                    navigator.clipboard?.writeText(u);
                    toast.info('Mobil uzaktan erişim linki kopyalandı');
                  }}
                >
                  Kopyala
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 6. Tek Tık Bağlantı & Araç Teşhisi + Log Paneli */}
      <div className="card-premium" style={{ borderRadius: 18, padding: 18 }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: 8,
          }}
        >
          <div>
            <div style={{ fontWeight: 800, fontSize: 13 }}>
              🩺 Bağlantı, Araçlar &amp; Hata Günlüğü
            </div>
            <div className="text-muted" style={{ fontSize: 11 }}>
              yt-dlp, curl_cffi, FFmpeg, 7-Zip, aria2c, gallery-dl ve voltget.log durumunu tek tıkla
              kontrol edin.
            </div>
          </div>
          <button
            type="button"
            className="brand-gradient"
            style={primaryBtn}
            disabled={diagLoading}
            onClick={() => void handleRunDiagnostics()}
          >
            {diagLoading ? '⏳ Kontrol...' : '🔍 Teşhis Çalıştır'}
          </button>
        </div>

        {diag && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 10 }}>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
                gap: 6,
                fontSize: 11,
              }}
            >
              <div
                style={{
                  padding: 8,
                  borderRadius: 8,
                  background: 'var(--panel-2)',
                  border: '1px solid var(--border)',
                }}
              >
                yt-dlp: <strong>{diag.ytdlpVersion || 'Eksik'}</strong>{' '}
                {diag.ytdlpImpersonate ? '(curl_cffi ✓)' : '(standart)'}
              </div>
              <div
                style={{
                  padding: 8,
                  borderRadius: 8,
                  background: 'var(--panel-2)',
                  border: '1px solid var(--border)',
                }}
              >
                FFmpeg: <strong>{diag.ffmpegOk ? 'Hazır ✓' : 'Kurulu değil'}</strong>
              </div>
              <div
                style={{
                  padding: 8,
                  borderRadius: 8,
                  background: 'var(--panel-2)',
                  border: '1px solid var(--border)',
                }}
              >
                7-Zip (RAR/7z): <strong>{diag.sevenZipPath ? 'Hazır ✓' : 'Kurulu değil'}</strong>
              </div>
              <div
                style={{
                  padding: 8,
                  borderRadius: 8,
                  background: 'var(--panel-2)',
                  border: '1px solid var(--border)',
                }}
              >
                aria2c (Torrent): <strong>{diag.aria2Path ? 'Hazır ✓' : 'Kurulu değil'}</strong>
              </div>
              <div
                style={{
                  padding: 8,
                  borderRadius: 8,
                  background: 'var(--panel-2)',
                  border: '1px solid var(--border)',
                }}
              >
                gallery-dl: <strong>{diag.galleryDlOk ? 'Hazır ✓' : 'Yerleşik tarayıcı'}</strong>
              </div>
              <div
                style={{
                  padding: 8,
                  borderRadius: 8,
                  background: 'var(--panel-2)',
                  border: '1px solid var(--border)',
                }}
              >
                Tarayıcı Eklentisi:{' '}
                <strong>{diag.extensionConnected ? 'Bağlı ✓' : 'Bağlı değil'}</strong>
              </div>
            </div>
            <pre
              style={{
                maxHeight: 160,
                overflowY: 'auto',
                background: 'var(--panel-3)',
                border: '1px solid var(--border)',
                borderRadius: 10,
                padding: 10,
                fontSize: 10,
                margin: 0,
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-all',
              }}
            >
              {diag.logTail || 'Henüz log kaydı yok.'}
            </pre>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                style={btnStyle}
                onClick={() => {
                  navigator.clipboard?.writeText(diag.logTail || '');
                  toast.info('Teşhis logu panoya kopyalandı');
                }}
              >
                📋 Logu Kopyala
              </button>
              <button
                type="button"
                style={btnStyle}
                onClick={() => void window.api?.openLogFolder?.()}
              >
                📂 Log Klasörünü Aç
              </button>
              <button
                type="button"
                style={btnStyle}
                onClick={async () => {
                  await window.api?.clearDiagnosticsLog?.();
                  setDiag((d: any) => (d ? { ...d, logTail: '' } : d));
                  toast.info('Log dosyası temizlendi');
                }}
              >
                🧹 Logu Temizle
              </button>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
