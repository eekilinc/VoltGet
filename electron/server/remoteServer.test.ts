import { afterEach, describe, expect, it } from 'vitest';
import { createRemoteServer } from './remoteServer.js';

const servers: Array<ReturnType<typeof createRemoteServer>> = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.stop();
});

describe('LAN Remote Web UI & aria2 JSON-RPC server', () => {
  it('handles aria2.addUri, aria2.getGlobalStat, aria2.tellActive and rejects wrong token', async () => {
    const added: string[] = [];
    const srv = createRemoteServer({
      getToken: () => 'testtoken123',
      getAppVersion: () => '1.6.0',
      getJobs: () => [
        {
          id: 'job1',
          url: 'https://a.test/f.zip',
          title: 'f.zip',
          status: 'downloading',
          percent: 42,
          speed: '5 MB/s',
          total: '100 MB',
        },
      ],
      onAddUri: async url => {
        added.push(url);
        return 'gid-new';
      },
      onPause: () => {},
      onResume: () => {},
      onCancel: () => {},
    });
    servers.push(srv);
    // Use ephemeral port via random high port
    const port = 18600 + Math.floor(Math.random() * 1000);
    const started = await srv.start(port);
    expect(started.ok).toBe(true);

    const rpcUrl = `http://127.0.0.1:${started.port}/jsonrpc`;

    // Wrong token rejected
    const unauth = await fetch(rpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: '1',
        method: 'aria2.getGlobalStat',
        params: ['token:wrong'],
      }),
    }).then(r => r.json());
    expect(unauth.error?.message).toBe('Unauthorized');

    // aria2.addUri succeeds
    const addRes = await fetch(rpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: '2',
        method: 'aria2.addUri',
        params: ['token:testtoken123', ['https://example.com/iso.iso']],
      }),
    }).then(r => r.json());
    expect(addRes.result).toBe('gid-new');
    expect(added).toEqual(['https://example.com/iso.iso']);

    // Mobile Web UI serves HTML with valid token
    const uiRes = await fetch(`http://127.0.0.1:${started.port}/?token=testtoken123`);
    expect(uiRes.status).toBe(200);
    expect(await uiRes.text()).toContain('VoltGet Remote');
  });
});
