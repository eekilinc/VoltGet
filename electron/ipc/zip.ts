import { dialog, ipcMain, shell } from 'electron';
import fs from 'fs';
import path from 'path';
import { grabLinksFromUrl } from '../downloader/linkGrabber.js';
import {
  downloadRemoteZipEntries,
  inspectRemoteZip,
  verifyLocalZipIntegrity,
  type RemoteZipEntry,
} from '../downloader/remoteZip.js';
import { matchSiteRule, parseCustomHeaders } from '../utils/siteRules.js';

export function registerZipIpc(deps: {
  getAppConfig: () => any;
  saveAppConfig?: (cfg: any) => void;
  getDefaultDir: () => string;
  getProxyAgent: () => any;
  addDownloadToHistory: (item: any) => void;
  loadHistory?: () => any[];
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

  // Akıllı Link Yakalayıcı (GitHub Releases, Hugging Face, Index of, Web Sayfası)
  ipcMain.handle('grab-links-from-url', async (_e, url: string) => {
    const appConfig = deps.getAppConfig();
    return grabLinksFromUrl(url, {
      agent: deps.getProxyAgent(),
      timeoutMs: appConfig.requestTimeoutMs || 20000,
    });
  });

  // Yerel ZIP Bütünlük Doğrulama
  ipcMain.handle('verify-zip-integrity', async (_e, filePath: string) => {
    if (!filePath || !fs.existsSync(filePath)) {
      return {
        ok: false,
        entryCount: 0,
        verifiedCount: 0,
        failedEntries: [],
        error: 'Dosya bulunamadı',
      };
    }
    return verifyLocalZipIntegrity(filePath);
  });

  // İndirirken Önizleme (kısmi video/ses dosyasını sistem oynatıcısında aç)
  ipcMain.handle(
    'preview-partial-download',
    async (_e, payload: { id: string; outDir?: string; outPath?: string; filePath?: string }) => {
      const candidates: string[] = [];
      if (payload.filePath && fs.existsSync(payload.filePath)) candidates.push(payload.filePath);
      if (payload.outPath) {
        if (fs.existsSync(payload.outPath)) candidates.push(payload.outPath);
        if (fs.existsSync(payload.outPath + '.part')) candidates.push(payload.outPath + '.part');
      }
      const searchDirs = [
        payload.outDir,
        payload.outPath ? path.dirname(payload.outPath) : '',
        deps.getDefaultDir(),
      ].filter((d): d is string => Boolean(d));

      for (const dir of searchDirs) {
        try {
          const tmpJob = path.join(dir, `.tmp_${payload.id}`, 'part_0');
          if (fs.existsSync(tmpJob)) candidates.push(tmpJob);
          const vgTmp = path.join(dir, '.voltget_tmp');
          if (fs.existsSync(vgTmp)) {
            const files = fs
              .readdirSync(vgTmp)
              .map(f => path.join(vgTmp, f))
              .filter(fp => {
                try {
                  return fs.statSync(fp).isFile() && fs.statSync(fp).size > 32768;
                } catch {
                  return false;
                }
              })
              .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
            if (files[0]) candidates.push(files[0]);
          }
        } catch {}
      }

      const found = candidates.find(c => {
        try {
          return fs.existsSync(c) && fs.statSync(c).size > 0;
        } catch {
          return false;
        }
      });
      if (!found) {
        return { success: false, error: 'Önizlenecek kısmi medya dosyası henüz oluşmadı' };
      }
      const err = await shell.openPath(found);
      return err ? { success: false, error: err } : { success: true, path: found };
    }
  );

  // İndirme İstatistikleri
  ipcMain.handle('get-download-stats', async () => {
    const history = deps.loadHistory ? deps.loadHistory() : [];
    let totalBytes = 0;
    const byCategory: Record<string, { count: number; bytes: number }> = {};
    const byDomain: Record<string, { count: number; bytes: number }> = {};
    const byDay: Record<string, { count: number; bytes: number }> = {};

    for (const item of history) {
      const size = Number(item?.fileSize || 0);
      totalBytes += size;
      const cat = String(item?.category || 'other');
      byCategory[cat] = {
        count: (byCategory[cat]?.count || 0) + 1,
        bytes: (byCategory[cat]?.bytes || 0) + size,
      };
      let dom = 'diğer';
      try {
        if (item?.url) dom = new URL(item.url).hostname.replace(/^www\./i, '').toLowerCase();
      } catch {}
      byDomain[dom] = {
        count: (byDomain[dom]?.count || 0) + 1,
        bytes: (byDomain[dom]?.bytes || 0) + size,
      };
      const dayKey = item?.date
        ? new Date(Number(item.date)).toISOString().slice(0, 10)
        : new Date().toISOString().slice(0, 10);
      byDay[dayKey] = {
        count: (byDay[dayKey]?.count || 0) + 1,
        bytes: (byDay[dayKey]?.bytes || 0) + size,
      };
    }

    const topDomains = Object.entries(byDomain)
      .map(([domain, v]) => ({ domain, ...v }))
      .sort((a, b) => b.bytes - a.bytes || b.count - a.count)
      .slice(0, 8);

    const recentDays = Object.entries(byDay)
      .map(([date, v]) => ({ date, ...v }))
      .sort((a, b) => a.date.localeCompare(b.date))
      .slice(-7);

    return {
      totalFiles: history.length,
      totalBytes,
      byCategory,
      topDomains,
      recentDays,
    };
  });

  // Ayarları JSON olarak dışa/içe aktar (şifreler güvenlik için temizlenir)
  ipcMain.handle('export-settings', async () => {
    const r = await dialog.showSaveDialog({
      title: 'VoltGet Ayarlarını Dışa Aktar',
      defaultPath: `voltget-settings-${new Date().toISOString().slice(0, 10)}.json`,
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (r.canceled || !r.filePath) return { canceled: true };
    const cfg = structuredClone(deps.getAppConfig());
    if (cfg.proxy) cfg.proxy.password = '';
    if (Array.isArray(cfg.siteLogins)) {
      cfg.siteLogins = cfg.siteLogins.map((l: any) => ({ ...l, password: '' }));
    }
    await fs.promises.writeFile(r.filePath, JSON.stringify(cfg, null, 2), 'utf8');
    return { canceled: false, filePath: r.filePath };
  });

  ipcMain.handle('import-settings', async () => {
    const r = await dialog.showOpenDialog({
      title: 'VoltGet Ayarlarını İçe Aktar',
      filters: [{ name: 'JSON', extensions: ['json'] }],
      properties: ['openFile'],
    });
    if (r.canceled || !r.filePaths?.[0]) return { canceled: true };
    const raw = JSON.parse(await fs.promises.readFile(r.filePaths[0], 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('Geçersiz ayar dosyası');
    }
    const merged = { ...deps.getAppConfig(), ...raw };
    deps.saveAppConfig?.(merged);
    return { canceled: false, config: merged };
  });
}
