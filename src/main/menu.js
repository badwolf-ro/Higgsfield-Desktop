// Application menu. Shortcuts are shown here but handled by hotkeys.js
// (registerAccelerator: false), so user-configured bindings apply everywhere.
const { app, Menu } = require('electron');
const { SECTIONS } = require('../shared/actions');

function truncate(text, max) {
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
}

// opts: { dispatch(id), accelerator(id), sendCommand(cmd), openSettings(section), clearAllData(),
//         workspaces: [{ id, name, tabCount }], loadWorkspace(id), locked }
function build(opts) {
  const { dispatch, accelerator, sendCommand, openSettings, clearAllData, workspaces, loadWorkspace, locked } = opts;

  const action = (id, label, extra) => ({
    label,
    accelerator: accelerator(id),
    registerAccelerator: false,
    click: () => dispatch(id),
    ...extra,
  });
  const sep = { type: 'separator' };
  const mac = process.platform === 'darwin';

  const workspaceItems = workspaces.length
    ? workspaces.map(w => ({
      label: mac ? truncate(w.name, 48) : truncate(w.name, 48).replace(/&/g, '&&'),
      sublabel: `${w.tabCount} ${w.tabCount === 1 ? 'tab' : 'tabs'}`,
      click: () => loadWorkspace(w.id),
    }))
    : [{ label: 'No saved workspaces yet', enabled: false }];

  // macOS keeps Settings and Quit in the app menu named after the app, with the
  // system's Services, Hide and Show All beside them.
  const appMenu = {
    label: app.name,
    submenu: [
      { role: 'about', label: 'About Higgsfield' },
      sep,
      action('openSettings', 'Settings…'),
      action('openHotkeys', 'Hotkeys…'),
      sep,
      { role: 'services' },
      sep,
      { role: 'hide', label: 'Hide Higgsfield' },
      { role: 'hideOthers' },
      { role: 'unhide' },
      sep,
      { role: 'quit', label: 'Quit Higgsfield' },
    ],
  };

  const template = [
    ...(mac ? [appMenu] : []),
    {
      label: '&File',
      submenu: [
        action('newTab', 'New Tab'),
        action('reopenClosedTab', 'Reopen Closed Tab'),
        action('closeTab', 'Close Tab'),
        sep,
        action('openDownloads', 'Open Downloads Folder'),
        action('openClaude', 'Claude MCP Activity'),
        sep,
        ...(mac ? [] : [
          action('openSettings', 'Settings…'),
          action('openHotkeys', 'Hotkeys…'),
          sep,
        ]),
        action('clearCache', 'Clear Cache'),
        { label: 'Clear All Data and Sign Out…', click: clearAllData },
        ...(mac ? [] : [sep, { role: 'quit', label: 'Quit Higgsfield' }]),
      ],
    },
    { role: 'editMenu', label: '&Edit' },
    {
      label: '&View',
      submenu: [
        action('reload', 'Reload'),
        action('hardReload', 'Reload Without Cache'),
        sep,
        action('zoomIn', 'Zoom In'),
        action('zoomOut', 'Zoom Out'),
        action('resetZoom', 'Reset Zoom'),
        sep,
        action('toggleFullscreen', 'Full Screen'),
        sep,
        action('devTools', 'Developer Tools for This Tab'),
      ],
    },
    {
      label: '&Tabs',
      submenu: [
        action('back', 'Back'),
        action('forward', 'Forward'),
        action('home', 'Home'),
        sep,
        action('newTab', 'New Tab'),
        {
          label: 'Open in New Tab',
          submenu: SECTIONS.map(s => action('open:' + s.id, s.label)),
        },
        action('closeTab', 'Close Tab'),
        sep,
        action('nextTab', 'Next Tab'),
        action('prevTab', 'Previous Tab'),
        sep,
        action('splitRight', 'Split Right'),
        action('splitDown', 'Split Down'),
      ],
    },
    {
      label: '&Workspaces',
      submenu: [
        ...workspaceItems,
        sep,
        action('saveWorkspace', 'Save Workspace…'),
        { label: 'Manage Workspaces…', click: () => openSettings('workspaces') },
        sep,
        action('toggleLock', 'Lock Layout', { type: 'checkbox', checked: locked }),
        { label: 'Reset Layout', click: () => sendCommand({ type: 'resetLayout' }) },
      ],
    },
    ...(mac ? [{ role: 'windowMenu' }] : []),
  ];

  // "&File": the & marks the Alt-key letter on Windows; macOS has no such letters.
  if (mac) for (const item of template) if (item.label) item.label = item.label.replace(/&(?!&)/g, '');
  return Menu.buildFromTemplate(template);
}

module.exports = { build };
