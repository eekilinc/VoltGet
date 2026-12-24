import { timingSafeEqual } from 'crypto';
import http from 'http';
import os from 'os';

export interface RemoteJobSnapshot {
  id: string;
  url: string;
  title: string;
  status: string;
  percent: number;
  speed: string;
  total: string;
  filePath?: string;
}

export interface RemoteServerDeps {
  getToken: () => string;
  getJobs: () => RemoteJobSnapshot[];
  onAddUri: (url: string, opts?: { outDir?: string; filename?: string }) => Promise<string>;
  onPause: (id: string) => Promise<void> | void;
  onResume: (id: string) => Promise<void> | void;
  onCancel: (id: string) => Promise<void> | void;
  getAppVersion: () => string;
}

export function getLanAddresses(): string[] {
  const out: string[] = [];
  const ifaces = os.networkInterfaces();
  for (const list of Object.values(ifaces)) {
    for (const net of list || []) {
      if (net.family === 'IPv4' && !net.internal) {
        out.push(net.address);
      }
    }
  }
  return out;
}

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a || '');
  const bb = Buffer.from(b || '');
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

function toAria2Task(j: RemoteJobSnapshot) {
  const statusMap: Record<string, string> = {
    downloading: 'active',
    queued: 'waiting',
    paused: 'paused',
    done: 'complete',
    error: 'error',
    canceled: 'removed',
  };
  return {
    gid: j.id,
    status: statusMap[j.status] || 'waiting',
    totalLength: '0',
    completedLength: '0',
    downloadSpeed: '0',
    files: [
      {
        index: '1',
        path: j.filePath || j.title || '',
        uris: [{ uri: j.url, status: 'used' }],
      },
    ],
  };
}

function renderMobileHtml(token: string, version: string): string {
  const safeTok = token.replace(/[^a-f0-9A-Za-z_-]/g, '');
  return `<!doctype html>
<html lang="tr">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>VoltGet Uzaktan Kumanda</title>
  <style>
    :root { color-scheme: dark; }
    body { margin: 0; font-family: system-ui, -apple-system, Segoe UI, sans-serif; background: #0b1220; color: #f1f5f9; }
    .wrap { max-width: 680px; margin: 0 auto; padding: 18px; }
    h1 { font-size: 20px; margin: 0 0 14px; display: flex; justify-content: space-between; align-items: center; }
    .badge { font-size: 11px; background: #1e3a8a; color: #93c5fd; padding: 3px 8px; border-radius: 999px; }
    .card { background: #131d31; border: 1px solid #243352; border-radius: 12px; padding: 14px; margin-bottom: 12px; }
    .row { display: flex; gap: 8px; }
    input { flex: 1; background: #0b1220; border: 1px solid #2c3e63; color: #fff; border-radius: 8px; padding: 10px 12px; font-size: 14px; }
    button { background: #2563eb; color: #fff; border: none; border-radius: 8px; padding: 10px 14px; font-weight: 700; cursor: pointer; }
    button.sec { background: #1e293b; color: #cbd5e1; padding: 6px 10px; font-size: 12px; }
    .bar { height: 6px; background: #1e293b; border-radius: 99px; overflow: hidden; margin: 8px 0; }
    .fill { height: 100%; background: linear-gradient(90deg,#3b82f6,#22c55e); }
    .meta { font-size: 12px; color: #94a3b8; display: flex; justify-content: space-between; }
  </style>
</head>
<body>
  <div class="wrap">
    <h1><span>⚡ VoltGet Remote</span><span class="badge">v${version}</span></h1>
    <div class="card">
      <div class="row">
        <input id="u" placeholder="Video, dosya veya magnet: bağlantısı yapıştırın..." />
        <button onclick="add()">İndir</button>
      </div>
      <div id="msg" style="font-size:12px;color:#4ade80;margin-top:8px"></div>
    </div>
    <div id="list"></div>
  </div>
  <script>
    const TOKEN = "${safeTok}";
    const hdr = { "Content-Type": "application/json", "Authorization": "Bearer " + TOKEN };
    async function add() {
      const inp = document.getElementById('u');
      const url = inp.value.trim();
      if (!url) return;
      const r = await fetch('/api/add', { method: 'POST', headers: hdr, body: JSON.stringify({ url }) });
      const j = await r.json();
      document.getElementById('msg').textContent = j.ok ? 'Kuyruğa eklendi ✓' : ('Hata: ' + (j.error || ''));
      if (j.ok) inp.value = '';
      refresh();
    }
    async function act(path, id) {
      await fetch('/api/' + path, { method: 'POST', headers: hdr, body: JSON.stringify({ id }) });
      refresh();
    }
    async function refresh() {
      const r = await fetch('/api/jobs', { headers: hdr });
      if (!r.ok) return;
      const j = await r.json();
      const el = document.getElementById('list');
      if (!j.jobs.length) { el.innerHTML = '<div class="card" style="color:#94a3b8">Aktif indirme yok</div>'; return; }
      el.innerHTML = j.jobs.map(it =>
        '<div class="card"><div style="font-weight:700;word-break:break-all">' + (it.title || it.url).replace(/</g,'&lt;') + '</div>' +
        '<div class="bar"><div class="fill" style="width:' + Math.min(100, it.percent || 0) + '%"></div></div>' +
        '<div class="meta"><span>' + it.status + ' • ' + (it.percent || 0) + '%</span><span>' + (it.speed || '') + '</span></div>' +
        '<div style="display:flex;gap:6px;margin-top:8px">' +
        (it.status === 'downloading' ? '<button class="sec" onclick="act(\\'pause\\',\\'' + it.id + '\\')">Duraklat</button>' : '') +
        (it.status === 'paused' ? '<button class="sec" onclick="act(\\'resume\\',\\'' + it.id + '\\')">Devam</button>' : '') +
        (it.status !== 'done' ? '<button class="sec" onclick="act(\\'cancel\\',\\'' + it.id + '\\')">İptal</button>' : '') +
        '</div></div>'
      ).join('');
    }
    refresh();
    setInterval(refresh, 2500);
  </script>
</body>
</html>`;
}

export function createRemoteServer(deps: RemoteServerDeps) {
  let server: http.Server | null = null;
  let activePort = 6800;

  async function handleJsonRpcCall(rpc: any): Promise<any> {
    const id = rpc?.id ?? null;
    const method = String(rpc?.method || '');
    let params = Array.isArray(rpc?.params) ? [...rpc.params] : [];
    const expectedToken = deps.getToken();

    if (method === 'system.multicall') {
      const calls = Array.isArray(params[0]) ? params[0] : [];
      const results = [];
      for (const c of calls) {
        const r = await handleJsonRpcCall({
          id: null,
          method: c.methodName,
          params: c.params || [],
        });
        results.push(r.error ? { code: r.error.code, message: r.error.message } : [r.result]);
      }
      return { jsonrpc: '2.0', id, result: results };
    }

    if (typeof params[0] === 'string' && params[0].startsWith('token:')) {
      const provided = params[0].slice(6);
      if (!safeEqual(provided, expectedToken)) {
        return { jsonrpc: '2.0', id, error: { code: 1, message: 'Unauthorized' } };
      }
      params = params.slice(1);
    } else if (expectedToken) {
      return { jsonrpc: '2.0', id, error: { code: 1, message: 'Unauthorized' } };
    }

    const jobs = deps.getJobs();
    switch (method) {
      case 'aria2.getVersion':
        return {
          jsonrpc: '2.0',
          id,
          result: { version: deps.getAppVersion(), enabledFeatures: ['HTTPS', 'BitTorrent'] },
        };
      case 'aria2.getGlobalStat':
        return {
          jsonrpc: '2.0',
          id,
          result: {
            downloadSpeed: '0',
            uploadSpeed: '0',
            numActive: String(jobs.filter(j => j.status === 'downloading').length),
            numWaiting: String(
              jobs.filter(j => j.status === 'queued' || j.status === 'paused').length
            ),
            numStopped: String(
              jobs.filter(j => j.status === 'done' || j.status === 'error').length
            ),
            numStoppedTotal: String(
              jobs.filter(j => j.status === 'done' || j.status === 'error').length
            ),
          },
        };
      case 'aria2.addUri': {
        const uris = Array.isArray(params[0]) ? params[0] : [params[0]];
        const opts = (params[1] && typeof params[1] === 'object' ? params[1] : {}) as any;
        const firstUrl = String(uris[0] || '');
        if (!firstUrl) {
          return { jsonrpc: '2.0', id, error: { code: 1, message: 'URI missing' } };
        }
        const gid = await deps.onAddUri(firstUrl, {
          outDir: typeof opts.dir === 'string' ? opts.dir : undefined,
          filename: typeof opts.out === 'string' ? opts.out : undefined,
        });
        return { jsonrpc: '2.0', id, result: gid };
      }
      case 'aria2.tellActive':
        return {
          jsonrpc: '2.0',
          id,
          result: jobs.filter(j => j.status === 'downloading').map(toAria2Task),
        };
      case 'aria2.tellWaiting':
        return {
          jsonrpc: '2.0',
          id,
          result: jobs.filter(j => j.status === 'queued' || j.status === 'paused').map(toAria2Task),
        };
      case 'aria2.tellStopped':
        return {
          jsonrpc: '2.0',
          id,
          result: jobs
            .filter(j => j.status === 'done' || j.status === 'error' || j.status === 'canceled')
            .map(toAria2Task),
        };
      case 'aria2.pause':
        await deps.onPause(String(params[0] || ''));
        return { jsonrpc: '2.0', id, result: String(params[0] || '') };
      case 'aria2.unpause':
        await deps.onResume(String(params[0] || ''));
        return { jsonrpc: '2.0', id, result: String(params[0] || '') };
      case 'aria2.remove':
      case 'aria2.forceRemove':
        await deps.onCancel(String(params[0] || ''));
        return { jsonrpc: '2.0', id, result: String(params[0] || '') };
      default:
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Method not found: ${method}` },
        };
    }
  }

  function start(
    port = 6800
  ): Promise<{ ok: boolean; port: number; urls: string[]; error?: string }> {
    return new Promise(resolve => {
      if (server) {
        const urls = getLanAddresses().map(
          ip => `http://${ip}:${activePort}/?token=${deps.getToken()}`
        );
        resolve({ ok: true, port: activePort, urls });
        return;
      }
      activePort = Math.max(1024, Math.min(65535, port || 6800));
      const srv = http.createServer((req, res) => {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        if (req.method === 'OPTIONS') {
          res.writeHead(204).end();
          return;
        }
        const urlObj = new URL(req.url || '/', `http://127.0.0.1:${activePort}`);
        const expected = deps.getToken();

        if (req.method === 'GET' && urlObj.pathname === '/') {
          const qTok = urlObj.searchParams.get('token') || '';
          if (expected && !safeEqual(qTok, expected)) {
            res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Yetkisiz erişim — VoltGet Ayarlar > Uzaktan Erişim bağlantısını kullanın.');
            return;
          }
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(renderMobileHtml(expected, deps.getAppVersion()));
          return;
        }

        const authHeader = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
        if (urlObj.pathname.startsWith('/api/')) {
          if (expected && !safeEqual(authHeader, expected)) {
            res.writeHead(401).end('{"ok":false,"error":"unauthorized"}');
            return;
          }
          if (req.method === 'GET' && urlObj.pathname === '/api/jobs') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, jobs: deps.getJobs() }));
            return;
          }
        }

        if (
          req.method === 'POST' &&
          (urlObj.pathname === '/jsonrpc' || urlObj.pathname.startsWith('/api/'))
        ) {
          const chunks: Buffer[] = [];
          let bytes = 0;
          req.on('data', (c: Buffer) => {
            bytes += c.length;
            if (bytes > 512 * 1024) {
              res.writeHead(413).end();
              return;
            }
            chunks.push(c);
          });
          req.on('end', () => {
            if (res.writableEnded) return;
            void (async () => {
              const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
              if (urlObj.pathname === '/jsonrpc') {
                const reply = Array.isArray(body)
                  ? await Promise.all(body.map(handleJsonRpcCall))
                  : await handleJsonRpcCall(body);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(reply));
                return;
              }
              if (urlObj.pathname === '/api/add') {
                const gid = await deps.onAddUri(String(body.url || ''));
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, id: gid }));
                return;
              }
              if (urlObj.pathname === '/api/pause') {
                await deps.onPause(String(body.id || ''));
                res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}');
                return;
              }
              if (urlObj.pathname === '/api/resume') {
                await deps.onResume(String(body.id || ''));
                res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}');
                return;
              }
              if (urlObj.pathname === '/api/cancel') {
                await deps.onCancel(String(body.id || ''));
                res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}');
                return;
              }
              res.writeHead(404).end();
            })().catch(err => {
              if (!res.writableEnded) {
                res
                  .writeHead(400, { 'Content-Type': 'application/json' })
                  .end(JSON.stringify({ ok: false, error: String(err?.message || err) }));
              }
            });
          });
          return;
        }

        res.writeHead(404).end();
      });
      srv.on('error', (err: any) => {
        resolve({ ok: false, port: activePort, urls: [], error: String(err?.message || err) });
      });
      srv.listen(activePort, '0.0.0.0', () => {
        server = srv;
        const addr = srv.address();
        const boundPort = typeof addr === 'object' && addr ? addr.port : activePort;
        activePort = boundPort;
        const urls = getLanAddresses().map(
          ip => `http://${ip}:${boundPort}/?token=${deps.getToken()}`
        );
        resolve({ ok: true, port: boundPort, urls });
      });
    });
  }

  function stop(): Promise<void> {
    return new Promise(resolve => {
      if (!server) return resolve();
      const s = server;
      server = null;
      s.close(() => resolve());
    });
  }

  return {
    start,
    stop,
    isRunning: () => Boolean(server),
    getStatus: () => ({
      running: Boolean(server),
      port: activePort,
      token: deps.getToken(),
      urls: getLanAddresses().map(ip => `http://${ip}:${activePort}/?token=${deps.getToken()}`),
      rpcEndpoint: `http://127.0.0.1:${activePort}/jsonrpc`,
    }),
  };
}
