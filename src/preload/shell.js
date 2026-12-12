// Bridge for the tab/dock UI (src/renderer/shell). Sandboxed: only 'electron' can be required.
const { contextBridge, ipcRenderer } = require('electron');

function listen(channel, cb) {
  const handler = (_e, value) => cb(value);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('hf', {
  getInitialState: () => ipcRenderer.invoke('shell:get-initial-state'),
  saveLayout: layout => ipcRenderer.send('shell:save-layout', layout),
  tabsChanged: tabs => ipcRenderer.send('shell:tabs-changed', tabs),
  showInFolder: filePath => ipcRenderer.send('shell:show-in-folder', String(filePath)),
  viewport: info => ipcRenderer.send('shell:viewport', info),
  promptResult: (requestId, value) => ipcRenderer.send('shell:prompt-result', { requestId, value }),
  workspace: (op, args) => ipcRenderer.send('shell:workspace', { op, args }),
  setLocked: value => ipcRenderer.send('shell:set-locked', !!value),
  setQuickSections: ids => ipcRenderer.send('shell:set-quick-sections', ids),
  projectAction: (op, key) => ipcRenderer.send('shell:project', { op, key }),
  openClaude: () => ipcRenderer.send('shell:open-claude'),
  // The docked Claude MCP panel: the same calls as preload/claude.js, which a sandboxed preload cannot require.
  claude: {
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
  },
  onCommand: cb => {
    const listener = (_event, command) => cb(command);
    ipcRenderer.on('shell:command', listener);
    return () => ipcRenderer.removeListener('shell:command', listener);
  },
});
