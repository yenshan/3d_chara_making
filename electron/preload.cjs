// Bridge to the motion-generation engine (a separate process started by the main process).
// The page only gets these three calls; no Node or Electron APIs.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('engine', {
  /** Start the engine if needed; resolves to { ok, ready } (ready: the engine's first line) or { ok: false, error }. */
  start: () => ipcRenderer.invoke('engine:start'),
  /** Send one request object (see engine/src/main.rs). */
  send: (msg) => ipcRenderer.send('engine:send', JSON.stringify(msg)),
  /** Receive every reply line (a JSON string). */
  onLine: (cb) => { ipcRenderer.on('engine:line', (_e, line) => cb(line)); },
});
