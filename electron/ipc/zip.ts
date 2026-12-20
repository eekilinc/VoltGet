import { ipcMain } from 'electron';
import {
  downloadRemoteZipEntries,
  inspectRemoteZip,
  type RemoteZipEntry,
} from '../downloader/remoteZip.js';
import { matchSiteRule, parseCustomHeaders } from '../utils/siteRules.js';

export function registerZipIpc(deps: {
  getAppConfig: () => any;
  getDefaultDir: () => string;
  getProxyAgent: () => any;
  addDownloadToHistory: (item: any) => void;
}) {
  ipcMain.handle('inspect-remote-zip', async (_e, url: string) => {
    const appConfig = deps.getAppConfig();
    const rule = matchSiteRule(url, appConfig.siteRules);
    const headers: Record<string, string> = {
      ...(rule?.customHeaders ? parseCustomHeaders(rule.customHeaders) : {}),
      ...(rule?.userAgent ? { 'User-Agent': rule.userAgent } : {}),
    };
    return inspectRemoteZip(url, {
      headers,
      agent: deps.getProxyAgent(),
      timeoutMs: appConfig.requestTimeoutMs || 30000,
    });
  });

  ipcMain.handle(
    'download-remote-zip-entries',
    async (_e, payload: { url: string; entries: RemoteZipEntry[]; outDir?: string }) => {
      const appConfig = deps.getAppConfig();
      const rule = matchSiteRule(payload.url, appConfig.siteRules);
      const headers: Record<string, string> = {
        ...(rule?.customHeaders ? parseCustomHeaders(rule.customHeaders) : {}),
        ...(rule?.userAgent ? { 'User-Agent': rule.userAgent } : {}),
      };
      const targetDir = payload.outDir || deps.getDefaultDir();
      const saved = await downloadRemoteZipEntries(payload.url, payload.entries, targetDir, {
        headers,
        agent: deps.getProxyAgent(),
        timeoutMs: appConfig.requestTimeoutMs || 30000,
      });
      for (const item of saved) {
        deps.addDownloadToHistory({
          id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
          url: payload.url,
          title: item.name,
          fileName: item.name.split('/').pop() || item.name,
          filePath: item.filePath,
          fileSize: item.size,
          date: Date.now(),
        });
      }
      return { success: true, count: saved.length, files: saved };
    }
  );
}
