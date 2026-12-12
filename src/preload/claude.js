// Bridge for the popped-out Claude · Higgsfield MCP window (sandboxed preload: only 'electron' can be required).
// The tab UI gets the same calls as window.hf.claude (preload/shell.js).
const { contextBridge, ipcRenderer } = require('electron');

function listen(channel, cb) {
  const handler = (_e, value) => cb(value);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('claudeApi', {
  getState: () => ipcRenderer.invoke('claude:get-state'),
  decide: (rid, behavior, message) => ipcRenderer.invoke('claude:decide', String(rid), String(behavior), String(message || '')),
  setPref: (key, value) => ipcRenderer.invoke('claude:set-pref', String(key), !!value),
  clear: () => ipcRenderer.invoke('claude:clear'),
  copy: text => ipcRenderer.invoke('claude:copy', String(text || '')),
  openUrl: url => ipcRenderer.invoke('claude:open-url', String(url || '')),
  openFolder: () => ipcRenderer.invoke('claude:open-folder'),
  popOut: () => ipcRenderer.invoke('claude:place', 'window'),
  dock: () => ipcRenderer.invoke('claude:place', 'dock'),
  onEntry: cb => listen('claude:entry', cb),
  onPending: cb => listen('claude:pending', cb),
  onBridge: cb => listen('claude:bridge', cb),
  onProjects: cb => listen('claude:projects', cb),
  onReset: cb => listen('claude:reset', cb),
});
