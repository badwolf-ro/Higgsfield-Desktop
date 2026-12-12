// Rules for the web pages the app shows: where a Higgsfield page's links and popups go (a tab, a sign-in
// popup or the browser), Google sign-in, the right-click menu, how tabs are sandboxed and what they may
// use, and locking the app's own pages.
const { Menu, shell, clipboard } = require('electron');
const downloads = require('./downloads');
const { PARTITION, isSite } = require('../shared/actions');

let opts; // set by init()

// Sign-in and payment pages that must open inside the app so the flow
// can hand the session back to Higgsfield. Paths narrow hosts that also
// serve ordinary public pages (a Discord invite should go to the browser).
// Google sign-in is not among them: it cannot work inside the app (see handleGoogleSignIn).
const FLOW_HOSTS = [
  { host: /^appleid\.apple\.com$/ },
  { host: /^login\.(microsoftonline|live)\.com$/ },
  { host: /^(www\.)?facebook\.com$/, path: /^\/(v[\d.]+\/)?dialog\/oauth/ },
  { host: /^discord\.com$/, path: /^\/(api\/)?oauth2/ },
  { host: /^github\.com$/, path: /^\/(login|sessions)/ },
  { host: /\.clerk\.(com|dev)$|\.accounts\.dev$/ },
  { host: /^(checkout|pay|js|hooks|m)\.stripe\.com$/ },
  { host: /^(www\.)?paypal\.com$/ },
];

function parse(url) {
  try { return new URL(url); } catch { return null; }
}

function isFlow(url) {
  const u = parse(url);
  return !!u && u.protocol === 'https:' &&
    FLOW_HOSTS.some(f => f.host.test(u.hostname) && (!f.path || f.path.test(u.pathname)));
}

function openExternal(url) {
  const u = parse(url);
  if (u && ['http:', 'https:', 'mailto:'].includes(u.protocol)) shell.openExternal(url);
}

// Present as plain Chrome: Google refuses sign-in from UAs that name Electron.
function cleanUserAgent(ua) {
  return ua.replace(/\s(?!(?:AppleWebKit|Chrome|Safari)\/)[^\s/()]+\/\S+/g, '');
}

function isGoogleSignIn(url) {
  const u = parse(url);
  return !!u && /^accounts\.google\.[a-z.]+$/.test(u.hostname);
}

// Google refuses to sign in to a Google account inside an embedded browser like
// this app's tabs, and a login moved from a real browser is rejected by
// Higgsfield's sign-in service. So Continue with Google explains that and offers
// email sign-in, which works because it is created in the app's own session.
let googleDialogOpen = false;
async function handleGoogleSignIn(contents) {
  if (googleDialogOpen) return;
  googleDialogOpen = true;
  try {
    const { response } = await opts.showMessage({
      type: 'info',
      title: 'Higgsfield',
      message: 'Google sign-in is not available in the app',
      detail: 'Google does not allow signing in to a Google account inside an app like this one, and making it '
        + 'work here needs official support from Higgsfield.\n\n'
        + 'You can sign in to the same account with email instead: Higgsfield emails you a code, and the app '
        + 'stays signed in afterwards.',
      buttons: ['Sign in with email', 'Cancel'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    if (response === 0 && !contents.isDestroyed()) openEmailSignIn(contents);
  } finally {
    googleDialogOpen = false;
  }
}

// Opens Higgsfield's own email sign-in in the tab, the same step its page shows
// behind "Continue with Email".
function openEmailSignIn(contents) {
  contents.executeJavaScript(`(async () => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const find = labels => [...document.querySelectorAll('button, a, [role="button"]')].find(el => {
      const t = (el.textContent || '').trim().toLowerCase();
      return labels.some(l => t === l || t.startsWith(l));
    });
    const EMAIL = ['continue with email', 'sign in with email'];
    const OPEN = ['log in', 'login', 'sign in', 'get started'];
    for (let i = 0; i < 20; i++) {
      let email = find(EMAIL);
      if (email) { email.click(); return; }
      const open = find(OPEN);
      if (open) open.click();
      await sleep(400);
    }
  })()`).catch(() => {});
}

function buildContextMenu(contents, p) {
  const sep = { type: 'separator' };
  const history = contents.navigationHistory;
  const groups = [];

  if (p.misspelledWord && p.dictionarySuggestions.length) {
    groups.push(p.dictionarySuggestions.slice(0, 5).map(word => ({
      label: word, click: () => contents.replaceMisspelling(word),
    })));
  }
  if (p.linkURL) {
    groups.push([
      ...(isSite(p.linkURL) ? [{ label: 'Open Link in New Tab', click: () => opts.sendCommand({ type: 'newTab', url: p.linkURL }) }] : []),
      { label: 'Open Link in Browser', click: () => openExternal(p.linkURL) },
      { label: 'Copy Link Address', click: () => clipboard.writeText(p.linkURL) },
    ]);
  }
  if (p.mediaType === 'image' && p.srcURL) {
    groups.push([
      { label: 'Save Image', click: () => downloads.save(contents, p.srcURL) },
      { label: 'Save Image As…', click: () => downloads.saveAs(contents, p.srcURL) },
      { label: 'Copy Image', click: () => contents.copyImageAt(p.x, p.y) },
      { label: 'Copy Image Address', click: () => clipboard.writeText(p.srcURL) },
    ]);
  }
  if (p.mediaType === 'video' && p.srcURL) {
    groups.push([
      { label: 'Save Video', click: () => downloads.save(contents, p.srcURL) },
      { label: 'Save Video As…', click: () => downloads.saveAs(contents, p.srcURL) },
      { label: 'Copy Video Address', click: () => clipboard.writeText(p.srcURL) },
    ]);
  }
  if (p.isEditable) {
    groups.push([
      { role: 'cut', enabled: p.editFlags.canCut },
      { role: 'copy', enabled: p.editFlags.canCopy },
      { role: 'paste', enabled: p.editFlags.canPaste },
      { role: 'selectAll' },
    ]);
  } else if (p.selectionText.trim()) {
    groups.push([{ role: 'copy' }]);
  }
  groups.push([
    { label: 'Back', enabled: history.canGoBack(), click: () => history.goBack() },
    { label: 'Forward', enabled: history.canGoForward(), click: () => history.goForward() },
    { label: 'Reload', click: () => contents.reload() },
  ]);
  groups.push([{ label: 'Inspect Element', click: () => contents.inspectElement(p.x, p.y) }]);

  return Menu.buildFromTemplate(groups.flatMap((g, i) => (i ? [sep, ...g] : g)));
}

// A Higgsfield page: a tab's webview, or a sign-in popup opened from one.
function wirePage(contents) {
  opts.onPage(contents);
  contents.setWindowOpenHandler(({ url, disposition }) => {
    if (isGoogleSignIn(url)) {
      handleGoogleSignIn(contents);
      return { action: 'deny' };
    }
    if (isSite(url)) {
      opts.sendCommand({ type: 'newTab', url, background: disposition === 'background-tab' });
      return { action: 'deny' };
    }
    if (url === 'about:blank' || isFlow(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: { icon: opts.icon, backgroundColor: opts.background, autoHideMenuBar: true },
      };
    }
    openExternal(url);
    return { action: 'deny' };
  });

  contents.on('did-create-window', win => wirePage(win.webContents));

  contents.on('will-navigate', (event, url) => {
    if (isGoogleSignIn(url)) {
      event.preventDefault();
      handleGoogleSignIn(contents);
      return;
    }
    // Once a sign-in or checkout flow has left Higgsfield, let it finish
    // wherever it goes; it returns to Higgsfield on its own.
    if (isSite(url) || isFlow(url) || !isSite(contents.getURL())) return;
    event.preventDefault();
    openExternal(url);
  });
  // Higgsfield's sign-in service redirects to Google rather than linking to it.
  contents.on('will-redirect', event => {
    if (event.isMainFrame && isGoogleSignIn(event.url)) {
      event.preventDefault();
      handleGoogleSignIn(contents);
    }
  });

  contents.on('context-menu', (_event, params) => {
    buildContextMenu(contents, params).popup();
  });
}

// The app's own pages (tab UI, settings) never navigate or open windows.
function lockDown(contents) {
  contents.on('will-navigate', event => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
}

// Tabs (<webview>s in the tab UI) load only Higgsfield or a sign-in flow, sandboxed, in the shared session.
function guardWebviews(contents) {
  contents.on('will-attach-webview', (event, webPreferences, params) => {
    if (!isSite(params.src) && !isFlow(params.src)) {
      event.preventDefault();
      return;
    }
    delete webPreferences.preload;
    delete webPreferences.preloadURL;
    webPreferences.nodeIntegration = false;
    webPreferences.nodeIntegrationInSubFrames = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    webPreferences.spellcheck = true;
    // Background tabs must keep polling so generation alerts arrive on time.
    webPreferences.backgroundThrottling = false;
    params.partition = PARTITION;
  });
}

// Only Higgsfield and its sign-in/payment pages get camera, mic, clipboard, notifications.
function guardPermissions(ses) {
  ses.setPermissionRequestHandler((_wc, _permission, callback, details) => {
    const url = details.requestingUrl || '';
    callback(isSite(url) || isFlow(url));
  });
}

// options: { icon, background, sendCommand(command), showMessage(options), onPage(contents) }
// onPage is called for every page wirePage wires: each tab, and each sign-in popup opened from one.
function init(options) {
  opts = options;
}

module.exports = { init, openExternal, cleanUserAgent, wirePage, lockDown, guardWebviews, guardPermissions };
