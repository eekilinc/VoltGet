import { BrowserWindow, screen } from 'electron';

export interface MiniWindowState {
  activeCount: number;
  percent: number;
  speed: string;
  title: string;
}

const MINI_HTML = `<!doctype html>
<html lang="tr">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; user-select: none; }
  html, body { width: 100%; height: 100%; background: transparent; overflow: hidden; }
  .card {
    width: 100%; height: 100%;
    background: rgba(11, 15, 26, 0.94);
    border: 1px solid rgba(59, 130, 246, 0.55);
    border-radius: 14px;
    padding: 10px 13px;
    color: #f8fafc;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    -webkit-app-region: drag;
    box-shadow: 0 12px 30px rgba(0,0,0,0.65);
  }
  .top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .brand { display: flex; align-items: center; gap: 7px; min-width: 0; }
  .logo {
    width: 22px; height: 22px; border-radius: 6px;
    background: linear-gradient(135deg, #2563eb, #0284c7);
    display: flex; align-items: center; justify-content: center;
    font-size: 12px; font-weight: 900; flex-shrink: 0;
  }
  .title { font-size: 12px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: #f1f5f9; }
  .actions { display: flex; gap: 4px; -webkit-app-region: no-drag; }
  .btn {
    border: 1px solid rgba(255,255,255,0.12);
    background: rgba(255,255,255,0.06);
    color: #cbd5e1;
    border-radius: 6px;
    padding: 3px 7px;
    font-size: 10px;
    font-weight: 700;
    cursor: pointer;
  }
  .btn:hover { background: rgba(37,99,235,0.35); color: #fff; }
  .meta { display: flex; justify-content: space-between; font-size: 11px; color: #94a3b8; font-weight: 600; }
  .speed { color: #38bdf8; font-variant-numeric: tabular-nums; }
  .track { width: 100%; height: 6px; border-radius: 99px; background: rgba(255,255,255,0.1); overflow: hidden; }
  .fill { height: 100%; width: 0%; border-radius: 99px; background: linear-gradient(90deg, #2563eb, #38bdf8); transition: width 0.25s ease; }
</style>
</head>
<body>
  <div class="card">
    <div class="top">
      <div class="brand">
        <div class="logo">⚡</div>
        <div class="title" id="t">VoltGet Mini • Hazır</div>
      </div>
      <div class="actions">
        <button class="btn" id="openBtn" title="Ana Pencereyi Aç">Aç</button>
        <button class="btn" id="closeBtn" title="Mini Modu Kapat">✕</button>
      </div>
    </div>
    <div class="meta">
      <span id="c">Aktif indirme yok</span>
      <span class="speed" id="s">0 MB/s</span>
    </div>
    <div class="track"><div class="fill" id="p"></div></div>
  </div>
  <script>
    window.__updateMini = function(st) {
      document.getElementById('t').textContent = st.activeCount > 0 ? (st.title || 'İndiriliyor...') : 'VoltGet Mini • Hazır';
      document.getElementById('c').textContent = st.activeCount > 0 ? (st.activeCount + ' aktif • %' + Math.round(st.percent)) : 'Aktif indirme yok';
      document.getElementById('s').textContent = st.activeCount > 0 ? (st.speed || '—') : 'Beklemede';
      document.getElementById('p').style.width = Math.max(0, Math.min(100, st.percent || 0)) + '%';
    };
    document.getElementById('openBtn').addEventListener('click', function() {
      document.title = 'VOLTGET_MINI_OPEN_' + Date.now();
    });
    document.getElementById('closeBtn').addEventListener('click', function() {
      document.title = 'VOLTGET_MINI_CLOSE_' + Date.now();
    });
  </script>
</body>
</html>`;

export function createMiniWindowController(deps: {
  onOpenMain: () => void;
  onClosed?: () => void;
}) {
  let win: BrowserWindow | null = null;
  let lastState: MiniWindowState = { activeCount: 0, percent: 0, speed: '', title: '' };

  function pushState() {
    if (!win || win.isDestroyed()) return;
    const payload = JSON.stringify(lastState);
    win.webContents
      .executeJavaScript(`window.__updateMini && window.__updateMini(${payload});`)
      .catch(() => {});
  }

  function show() {
    if (win && !win.isDestroyed()) {
      win.showInactive();
      pushState();
      return true;
    }
    const display = screen.getPrimaryDisplay();
    const area = display.workArea;
    const width = 324;
    const height = 88;
    win = new BrowserWindow({
      width,
      height,
      x: Math.max(0, area.x + area.width - width - 18),
      y: Math.max(0, area.y + area.height - height - 18),
      frame: false,
      transparent: true,
      resizable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      focusable: true,
      show: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    win.setAlwaysOnTop(true, 'floating');
    win.on('page-title-updated', (e, title) => {
      e.preventDefault();
      if (title.startsWith('VOLTGET_MINI_OPEN_')) {
        deps.onOpenMain();
      } else if (title.startsWith('VOLTGET_MINI_CLOSE_')) {
        hide();
        deps.onClosed?.();
      }
    });
    win.once('ready-to-show', () => {
      if (win && !win.isDestroyed()) {
        win.showInactive();
        pushState();
      }
    });
    win.on('closed', () => {
      win = null;
    });
    void win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(MINI_HTML));
    return true;
  }

  function hide() {
    if (win && !win.isDestroyed()) {
      win.close();
    }
    win = null;
    return false;
  }

  function toggle(force?: boolean) {
    const shouldShow = typeof force === 'boolean' ? force : !(win && !win.isDestroyed());
    return shouldShow ? show() : hide();
  }

  function update(state: MiniWindowState) {
    lastState = state;
    pushState();
  }

  function isVisible() {
    return Boolean(win && !win.isDestroyed() && win.isVisible());
  }

  return { show, hide, toggle, update, isVisible };
}
