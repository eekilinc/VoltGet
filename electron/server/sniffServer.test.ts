import { afterEach, describe, expect, it, vi } from 'vitest';
import http from 'http';
import { once } from 'events';
import { WebSocket } from 'ws';
import { createSniffServer } from './sniffServer.js';
vi.unmock('ws');

const token = 'a'.repeat(64);
const origin = 'chrome-extension://' + 'b'.repeat(32);
const cleanup: Array<() => void> = [];
afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach(fn => fn());
});
async function fixture() {
  const handle = vi.fn(async () => {});
  const controller = createSniffServer({
    getMainWindow: () => null,
    handleIncomingSniff: handle,
    getToken: () => token,
    port: 0,
  });
  controller.startSniffServer();
  const server = controller.getServer()!;
  cleanup.push(() => {
    controller.getWss()?.clients.forEach(ws => ws.terminate());
    controller.getWss()?.close();
    server.closeAllConnections();
    server.close();
  });
  await once(server, 'listening');
  const port = (server.address() as import('net').AddressInfo).port;
  function post(body: string, headers: Record<string, string> = {}) {
    return new Promise<number>(resolve => {
      const req = http.request(
        { hostname: '127.0.0.1', port, path: '/sniff', method: 'POST', headers },
        res => {
          res.resume();
          res.on('end', () => resolve(res.statusCode!));
        }
      );
      req.end(body);
    });
  }
  return { controller, handle, port, post };
}
describe('authenticated extension bridge', () => {
  it('rejects missing credentials and website origins, accepts paired extensions', async () => {
    const f = await fixture();
    const body = JSON.stringify({ url: 'https://example.com/video.mp4' });
    expect(await f.post(body)).toBe(401);
    expect(
      await f.post(body, { Authorization: 'Bearer ' + token, Origin: 'https://evil.example' })
    ).toBe(403);
    expect(await f.post(body, { Authorization: 'Bearer ' + token, Origin: origin })).toBe(200);
    expect(f.handle).toHaveBeenCalledTimes(1);
  });
  it('rejects malformed, oversized and non-HTTP payloads', async () => {
    const f = await fixture();
    const headers = { Authorization: 'Bearer ' + token };
    expect(await f.post('{', headers)).toBe(400);
    expect(await f.post(JSON.stringify({ url: 'file:///C:/secret' }), headers)).toBe(400);
    expect(await f.post('x'.repeat(300 * 1024), headers)).toBe(413);
    expect(f.handle).not.toHaveBeenCalled();
  });
  it('authenticates WebSocket upgrades before accepting messages', async () => {
    const f = await fixture();
    const denied = new WebSocket(`ws://127.0.0.1:${f.port}`, { origin });
    const [error] = await once(denied, 'error');
    expect(String(error)).toContain('401');
    const ws = new WebSocket(`ws://127.0.0.1:${f.port}`, ['voltget', 'token.' + token], { origin });
    cleanup.push(() => ws.terminate());
    await once(ws, 'open');
    ws.send(JSON.stringify({ type: 'sniffed-url', data: { url: 'https://example.com/video' } }));
    await vi.waitFor(() => expect(f.handle).toHaveBeenCalledTimes(1));
    expect(f.controller.getExtensionConnectedCount()).toBe(1);
  });
  it('invokes onFocusApp when authenticated POST /focus is called', async () => {
    const onFocusApp = vi.fn();
    const controller = createSniffServer({
      getMainWindow: () => null,
      handleIncomingSniff: vi.fn(async () => {}),
      onFocusApp,
      getToken: () => token,
      port: 0,
    });
    controller.startSniffServer();
    const server = controller.getServer()!;
    cleanup.push(() => {
      controller.getWss()?.close();
      server.closeAllConnections();
      server.close();
    });
    await once(server, 'listening');
    const port = (server.address() as import('net').AddressInfo).port;
    const status = await new Promise<number>(resolve => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: '/focus',
          method: 'POST',
          headers: { Authorization: 'Bearer ' + token, Origin: origin },
        },
        res => {
          res.resume();
          res.on('end', () => resolve(res.statusCode!));
        }
      );
      req.end();
    });
    expect(status).toBe(200);
    expect(onFocusApp).toHaveBeenCalledTimes(1);
  });
  it('exposes unauthenticated /health for extension origins and PNA preflight header', async () => {
    const f = await fixture();
    const healthRes = await new Promise<{ status: number; pna: string | undefined }>(resolve => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: f.port,
          path: '/health',
          method: 'GET',
          headers: { Origin: origin },
        },
        res => {
          res.resume();
          res.on('end', () =>
            resolve({
              status: res.statusCode!,
              pna: res.headers['access-control-allow-private-network'] as string | undefined,
            })
          );
        }
      );
      req.end();
    });
    expect(healthRes.status).toBe(200);
    expect(healthRes.pna).toBe('true');
  });
  it('accepts Firefox moz-extension payloads with non-http pageUrl or null metadata', async () => {
    const f = await fixture();
    const mozOrigin = 'moz-extension://12345678-abcd-ef01-2345-6789abcdef01';
    const body = JSON.stringify({
      url: 'https://cdn.example.com/video.mp4',
      pageUrl: 'about:blank',
      filename: null,
      title: null,
      userInitiated: true,
    });
    expect(await f.post(body, { Authorization: 'Bearer ' + token, Origin: mozOrigin })).toBe(200);
    expect(f.handle).toHaveBeenCalledTimes(1);
  });
  it('handles authenticated /video-lookup and /quick-download endpoints', async () => {
    const handleVideoLookup = vi.fn(async (d: any) => ({
      ok: true,
      url: d.url,
      bestLabel: '1080p',
      video: [{ id: '137', label: '1080p', ext: 'mp4' }],
      audio: [],
      subtitles: [],
    }));
    const handleQuickDownload = vi.fn(async () => ({ id: 'job-1', started: true }));
    const controller = createSniffServer({
      getMainWindow: () => null,
      handleIncomingSniff: vi.fn(async () => {}),
      handleVideoLookup,
      handleQuickDownload,
      getToken: () => token,
      port: 0,
    });
    controller.startSniffServer();
    const server = controller.getServer()!;
    cleanup.push(() => {
      controller.getWss()?.close();
      server.closeAllConnections();
      server.close();
    });
    await once(server, 'listening');
    const port = (server.address() as import('net').AddressInfo).port;
    const call = (reqPath: string, body: unknown) =>
      new Promise<{ status: number; json: any }>(resolve => {
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port,
            path: reqPath,
            method: 'POST',
            headers: {
              Authorization: 'Bearer ' + token,
              Origin: origin,
              'Content-Type': 'application/json',
            },
          },
          res => {
            const chunks: Buffer[] = [];
            res.on('data', c => chunks.push(c));
            res.on('end', () =>
              resolve({
                status: res.statusCode!,
                json: JSON.parse(Buffer.concat(chunks).toString()),
              })
            );
          }
        );
        req.end(JSON.stringify(body));
      });

    const lookupRes = await call('/video-lookup', { url: 'https://www.youtube.com/watch?v=abc' });
    expect(lookupRes.status).toBe(200);
    expect(lookupRes.json.bestLabel).toBe('1080p');
    expect(handleVideoLookup).toHaveBeenCalledTimes(1);

    const quickRes = await call('/quick-download', {
      url: 'https://www.youtube.com/watch?v=abc',
      formatId: '137',
      container: 'mkv',
    });
    expect(quickRes.status).toBe(200);
    expect(quickRes.json.id).toBe('job-1');
    expect(handleQuickDownload).toHaveBeenCalledTimes(1);
  });
});
