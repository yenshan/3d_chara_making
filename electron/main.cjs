// Electron entry: serves ../web through a private app:// scheme (file:// can't fetch the BVH files).
const { app, BrowserWindow, protocol, net } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const WEB = path.join(__dirname, '..', 'web');
// Optional: CHARA_SCREENSHOT=/path/out.png  -> capture the window after a few seconds, print console, quit
const SHOT = process.env.CHARA_SCREENSHOT;

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

function serve(req) {
  const url = new URL(req.url);
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.normalize(path.join(WEB, rel));
  if (!file.startsWith(WEB + path.sep)) return new Response('Forbidden', { status: 403 });
  return net.fetch(pathToFileURL(file).toString());
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    backgroundColor: '#bfc8d2',
    title: '歩行＋布シミュ 試作',
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  // keep navigation inside the app; open external links (credits) in the browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) require('electron').shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('app://')) {
      e.preventDefault();
      if (/^https?:/.test(url)) require('electron').shell.openExternal(url);
    }
  });

  if (SHOT) {
    win.webContents.on('console-message', (e) => {
      const { level, message, lineNumber, sourceId } = e;
      console.log(`[renderer ${level}] ${message} (${sourceId}:${lineNumber})`);
    });
    win.webContents.on('did-finish-load', () => {
      // CHARA_VIEWS="front,side,back" -> one screenshot per view (file name gets the view appended)
      const views = (process.env.CHARA_VIEWS || '').split(',').filter(Boolean);
      const gap = Number(process.env.CHARA_VIEW_GAP || 700);
      setTimeout(async () => {
        const hud = await win.webContents.executeJavaScript(
          "document.getElementById('perf')?.textContent + ' | ' + document.getElementById('info')?.textContent");
        console.log('[hud]', hud);
        const shots = views.length ? views : [null];
        for (const v of shots) {
          if (v) {
            await win.webContents.executeJavaScript(`window.__debug.setView(${JSON.stringify(v)})`);
            await new Promise((r) => setTimeout(r, gap));
          }
          const img = await win.webContents.capturePage();
          const out = v ? SHOT.replace(/\.png$/, `_${v}.png`) : SHOT;
          fs.writeFileSync(out, img.toPNG());
          console.log('[screenshot]', out);
        }
        app.quit();
      }, Number(process.env.CHARA_SCREENSHOT_DELAY || 6000));
    });
  }
  const q = process.env.CHARA_MOTION ? `?motion=${encodeURIComponent(process.env.CHARA_MOTION)}` : '';
  win.loadURL(`app://local/index.html${q}`);
}

app.whenReady().then(() => {
  protocol.handle('app', serve);
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin' || SHOT) app.quit(); });
