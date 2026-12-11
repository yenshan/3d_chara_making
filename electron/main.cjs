// Electron entry: serves ../web through a private app:// scheme (file:// can't fetch the BVH files).
const { app, BrowserWindow, protocol, net, ipcMain } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { spawn } = require('node:child_process');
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

// ---------------------------------------------------------------- motion engine
// engine/ (Rust, NVIDIA MotionBricks on Metal) runs as a child process speaking JSON lines.
const ENGINE = process.env.CHARA_ENGINE ||
  path.join(__dirname, '..', 'third_party', 'motionbricks-mlx', 'model-rs', 'target', 'release', 'chara-engine');
let engine = null; // { proc, ready: Promise<string>, owner: webContents }

function startEngine(owner) {
  if (engine) { engine.owner = owner; return engine.ready; }
  if (!fs.existsSync(ENGINE)) {
    return Promise.reject(new Error(`エンジンが未ビルドです（./start.sh --build-engine）: ${ENGINE}`));
  }
  const proc = spawn(ENGINE, [process.env.CHARA_ENGINE_PRECISION || 'bfloat16'], { stdio: ['pipe', 'pipe', 'pipe'] });
  const e = { proc, owner };
  e.ready = new Promise((resolve, reject) => {
    const lines = readline.createInterface({ input: proc.stdout });
    let first = true;
    lines.on('line', (line) => {
      if (first) { first = false; resolve(line); return; }
      if (e.owner && !e.owner.isDestroyed()) e.owner.send('engine:line', line);
    });
    proc.on('error', reject);
    proc.on('exit', (code) => {
      console.log(`[engine] exited (${code})`);
      if (engine === e) engine = null;
      reject(new Error(`engine exited (${code}) before it was ready`));
    });
  });
  readline.createInterface({ input: proc.stderr }).on('line', (l) => console.log('[engine]', l));
  engine = e;
  return e.ready;
}

const fromApp = (e) => e.senderFrame?.url?.startsWith('app://');
ipcMain.handle('engine:start', async (e) => {
  if (!fromApp(e)) return { ok: false, error: 'forbidden' };
  try { return { ok: true, ready: await startEngine(e.sender) }; }
  catch (err) { return { ok: false, error: String(err.message || err) }; }
});
ipcMain.on('engine:send', (e, line) => {
  if (!fromApp(e) || !engine || typeof line !== 'string' || line.length > 4096) return;
  engine.proc.stdin.write(line.replace(/\n/g, ' ') + '\n');
});
app.on('will-quit', () => { if (engine) engine.proc.kill(); });

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    backgroundColor: '#bfc8d2',
    title: '歩行＋布シミュ 試作',
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload: path.join(__dirname, 'preload.cjs') },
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
  // CHARA_MOTION=<part of a motion name>, CHARA_DEMO=1 (scripted route in the live mode)
  const qs = new URLSearchParams();
  if (process.env.CHARA_MOTION) qs.set('motion', process.env.CHARA_MOTION);
  if (process.env.CHARA_DEMO) qs.set('demo', '1');
  const q = qs.size ? `?${qs}` : '';
  win.loadURL(`app://local/index.html${q}`);
}

app.whenReady().then(() => {
  protocol.handle('app', serve);
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin' || SHOT) app.quit(); });
