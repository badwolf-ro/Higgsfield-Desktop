// Tab/dock UI. Every tab is a dockview panel holding one <webview>, with the 'always' renderer:
// dockview keeps the content in one overlay and only repositions it, so dragging a tab to
// another group never re-parents its webview (which would reload the page).
(() => {
  'use strict';

  const { createDockview } = window['dockview-core'];
  const { el, icon } = window.HFDom;
  const { toggleMenu, openMenu, closeMenu, refreshMenu } = window.HFMenu;
  const hf = window.hf;

  const CLOSED_MAX = 20;
  const TOAST_MS = 5000;
  const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];

  // main refuses to attach a webview to anything but a Higgsfield page, so never hand one another src.
  const { IS_MAC, HOME, PARTITION, SECTIONS, isSite } = window.HFActions;
  // Ctrl+click is a right-click on macOS, so ⌘-click opens a new tab there.
  const NEW_TAB_CLICK = IS_MAC ? '⌘-click' : 'Ctrl+click';
  const wantsNewTab = e => (IS_MAC ? e.metaKey : e.ctrlKey);
  const FOLDER = IS_MAC ? 'Finder' : 'folder';

  let api = null;
  let restoring = false; // panels disposed while rebuilding are not user closes
  let locked = false;
  let seq = 0;
  const pages = new Map(); // panel id -> Page
  const tabProjectNames = new Map(); // webContentsId -> name of the Cinema Studio project that tab is in
  const headerParts = new Set(); // per-group header widgets that mirror the active tab
  const headerGroups = new WeakMap(); // header widget element -> its group
  const closedUrls = [];

  function pageKey(url) {
    let u;
    try { u = new URL(url); } catch { return ''; }
    return u.protocol + '//' + u.hostname.replace(/^www\./, '') + u.pathname.replace(/\/+$/, '');
  }

  function sectionFor(url) {
    const key = pageKey(url);
    return key ? SECTIONS.find(s => pageKey(s.url) === key) : undefined;
  }

  const LEADING_BRAND = /^Higgsfield(?:\s+AI)?\s+[-|—–]\s+/i;
  const TRAILING_BRAND = /\s+[-|—–]\s+Higgsfield\b.*$/i;

  function cleanTitle(title) {
    const t = (title || '').trim().replace(LEADING_BRAND, '').replace(TRAILING_BRAND, '').trim();
    // Pages without a <title> report their URL.
    if (/^Higgsfield(?:\s+AI)?$/i.test(t) || /^[a-z]+:\/\//i.test(t)) return '';
    return t;
  }

  function tabTitle(url, pageTitle) {
    const section = sectionFor(url);
    return section ? section.label : cleanTitle(pageTitle) || 'Higgsfield';
  }

  function validZoom(value) {
    const z = Number(value);
    return z >= ZOOM_STEPS[0] && z <= ZOOM_STEPS[ZOOM_STEPS.length - 1] ? z : 1;
  }

  function stepZoom(zoom, direction) {
    if (direction > 0) return ZOOM_STEPS.find(z => z > zoom + 0.001) || ZOOM_STEPS[ZOOM_STEPS.length - 1];
    return [...ZOOM_STEPS].reverse().find(z => z < zoom - 0.001) || ZOOM_STEPS[0];
  }

  function debounce(fn, ms) {
    let timer = null;
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(fn, ms);
    };
    schedule.cancel = () => clearTimeout(timer);
    return schedule;
  }

  function baseName(filePath) {
    return filePath.split(/[\\/]/).pop();
  }

  // A group header button: its clicks neither start a group drag nor take focus from the page.
  function headerButton(className, onClick) {
    const button = el('button', className);
    button.addEventListener('pointerdown', e => { e.stopPropagation(); e.preventDefault(); });
    button.addEventListener('click', e => { e.stopPropagation(); onClick(e); });
    return button;
  }

  function iconButton(name, label, onClick, className) {
    const button = headerButton('hf-icon-button' + (className ? ' ' + className : ''), onClick);
    button.title = label;
    button.setAttribute('aria-label', label);
    button.appendChild(icon(name));
    return button;
  }

  class Page {
    constructor(id) {
      this.id = id;
      this.element = el('div', 'hf-page');
      this.webview = null;
      this.api = null;
      this.url = HOME; // last Higgsfield URL: what gets saved and restored
      this.currentUrl = HOME; // may be a sign-in page on another host
      this.pageTitle = '';
      this.ready = false;
      this.loading = false;
      this.canBack = false;
      this.canForward = false;
      this.webContentsId = null;
      this.zoom = 1; // the tab's own zoom; main turns it into a CDP viewport scale
      this.effectiveZoom = null; // what main applied (own zoom x fit-to-width), from viewportInfo
      this.fitted = false;
      this.lastViewport = '';
      this.reportSoon = debounce(() => this.reportViewport(false), 50);
      this.watchers = new Set();
      this.disposers = [];
    }

    init(params) {
      const p = params.params || {};
      this.api = params.api;
      this.url = this.currentUrl = isSite(p.url) ? p.url : HOME;
      this.zoom = validZoom(p.zoom);
      this.pageTitle = params.title;
      pages.set(this.id, this);
      this.mount();
      this.syncTitle();
      const resize = new ResizeObserver(this.reportSoon);
      resize.observe(this.webview);
      this.disposers.push(
        { dispose: () => resize.disconnect() },
        this.api.onDidVisibilityChange(e => { if (e.isVisible) this.reportViewport(false); }),
      );
    }

    mount() {
      const wv = document.createElement('webview');
      wv.setAttribute('partition', PARTITION);
      wv.setAttribute('allowpopups', '');
      wv.setAttribute('src', this.url);
      wv.addEventListener('dom-ready', () => {
        this.ready = true;
        this.webContentsId = wv.getWebContentsId();
        this.syncTitle();
        this.reportViewport(true);
        this.changed();
      });
      wv.addEventListener('did-start-loading', () => { this.loading = true; this.changed(); });
      wv.addEventListener('did-stop-loading', () => { this.loading = false; this.changed(); });
      wv.addEventListener('did-navigate', e => this.navigated(e.url));
      wv.addEventListener('did-navigate-in-page', e => { if (e.isMainFrame) this.navigated(e.url); });
      wv.addEventListener('page-title-updated', e => {
        this.pageTitle = e.title;
        this.syncTitle();
        tabsChanged();
      });
      wv.addEventListener('focus', () => this.activate());
      this.webview = wv;
      this.element.appendChild(wv);
    }

    panel() {
      return api.getPanel(this.id);
    }

    navigated(url) {
      this.currentUrl = url;
      if (this.ready) this.pageTitle = this.webview.getTitle();
      if (isSite(url) && url !== this.url) {
        this.url = url;
        this.api.updateParameters({ url });
      }
      this.syncTitle();
      this.changed();
    }

    syncTitle() {
      const title = tabProjectNames.get(this.webContentsId) || tabTitle(this.currentUrl, this.pageTitle);
      if (this.api.title !== title) this.api.setTitle(title);
    }

    changed() {
      if (this.ready) {
        // Each is a synchronous call to main, so header refreshes read these copies instead.
        this.canBack = this.webview.canGoBack();
        this.canForward = this.webview.canGoForward();
      }
      for (const watch of this.watchers) watch(this);
      refreshUi();
      tabsChanged();
    }

    // Main sizes the page from this: CSS box of the webview + the tab's own zoom.
    reportViewport(force) {
      if (this.webContentsId == null || !this.api.isVisible) return;
      const box = this.webview.getBoundingClientRect();
      const width = Math.round(box.width);
      const height = Math.round(box.height);
      if (!width || !height) return;
      const key = width + 'x' + height + '@' + this.zoom;
      if (!force && key === this.lastViewport) return;
      this.lastViewport = key;
      hf.viewport({ webContentsId: this.webContentsId, width, height, zoom: this.zoom });
    }

    setZoom(zoom) {
      this.zoom = validZoom(zoom);
      this.api.updateParameters({ zoom: this.zoom });
      this.reportViewport(true);
      refreshUi();
    }

    activate() {
      const panel = this.panel();
      if (panel && api.activePanel !== panel) panel.api.setActive();
    }

    focus() {
      this.webview.focus();
    }

    home() {
      if (this.ready) this.webview.loadURL(HOME).catch(() => {});
      else this.webview.setAttribute('src', HOME);
    }

    back() { if (this.canBack) this.webview.goBack(); }
    forward() { if (this.canForward) this.webview.goForward(); }
    reload() { if (this.ready) this.webview.reload(); }
    hardReload() { if (this.ready) this.webview.reloadIgnoringCache(); }
    devTools() { if (this.ready) this.webview.openDevTools(); }

    dispose() {
      pages.delete(this.id);
      if (!restoring) {
        closedUrls.push(this.url);
        if (closedUrls.length > CLOSED_MAX) closedUrls.shift();
      }
      this.reportSoon.cancel();
      for (const d of this.disposers) d.dispose();
      this.watchers.clear();
      this.webview.remove();
      tabsChanged();
    }
  }

  const CLAUDE_PANEL = 'claude'; // its panel id and component name; there is at most one
  const CLAUDE_TITLE = 'Claude MCP';

  // The view from ../claude/ui.js, docked among the tabs. It can also pop out into its own window.
  class ClaudePanel {
    constructor() {
      this.element = el('div', 'hf-claude-panel');
      this.view = null;
    }

    init(params) {
      this.api = params.api;
      this.view = window.HFClaude.mount(this.element, hf.claude, {
        docked: true,
        onWaiting: n => this.api.setTitle(n > 0 ? `${CLAUDE_TITLE} (${n})` : CLAUDE_TITLE),
      });
    }

    dispose() {
      if (this.view) this.view.dispose();
      this.view = null;
    }
  }

  // op 'show': opens the panel (to the right of the tabs) or brings it forward in its group; 'close'.
  function claudePanel(command) {
    let panel = api.getPanel(CLAUDE_PANEL);
    if (command.op === 'close') {
      if (panel) panel.api.close();
      return;
    }
    if (!panel) {
      const reference = api.activeGroup;
      api.addPanel({
        id: CLAUDE_PANEL,
        component: CLAUDE_PANEL,
        tabComponent: 'web',
        title: CLAUDE_TITLE,
        renderer: 'always',
        position: reference ? { referenceGroup: reference, direction: 'right' } : undefined,
        initialWidth: 460,
      });
    } else if (command.focus || panel.group.activePanel !== panel) {
      panel.api.setActive();
    }
  }

  class TabHeader {
    constructor() {
      this.element = el('div', 'hf-tab');
      this.label = el('span', 'hf-tab-title');
      const closeButton = iconButton('close', 'Close tab', () => this.api.close(), 'hf-tab-close');
      closeButton.tabIndex = -1;
      this.element.append(el('span', 'hf-tab-spinner'), this.label, closeButton);
      this.disposers = [];
    }

    init(params) {
      const panelApi = params.api;
      this.api = panelApi;
      this.setTitle(params.title);
      this.disposers.push(panelApi.onDidTitleChange(e => this.setTitle(e.title)));

      const page = pages.get(panelApi.id);
      if (page) {
        const watch = p => this.element.classList.toggle('hf-loading', p.loading);
        page.watchers.add(watch);
        watch(page);
        this.disposers.push({ dispose: () => page.watchers.delete(watch) });
      }

      // Middle click closes; mousedown is cancelled so Chromium's autoscroll doesn't start.
      this.element.addEventListener('mousedown', e => { if (e.button === 1) e.preventDefault(); });
      this.element.addEventListener('auxclick', e => {
        if (e.button !== 1) return;
        e.preventDefault();
        panelApi.close();
      });
      this.element.addEventListener('click', () => focusPanel(panelApi.id));
    }

    setTitle(title) {
      this.label.textContent = title || 'Higgsfield';
      this.element.title = title || 'Higgsfield';
    }

    dispose() {
      for (const d of this.disposers) d.dispose();
      this.disposers = [];
    }
  }

  class HeaderPart {
    constructor(group) {
      this.group = group;
      this.disposers = [];
    }

    init(params) {
      this.disposers.push(params.api.onDidActivePanelChange(() => this.refresh()));
      headerParts.add(this);
      this.refresh();
    }

    page() {
      const panel = this.group.activePanel;
      return panel ? pages.get(panel.id) : undefined;
    }

    dispose() {
      headerParts.delete(this);
      for (const d of this.disposers) d.dispose();
      this.disposers = [];
    }
  }

  class NavBar extends HeaderPart {
    constructor(group) {
      super(group);
      this.element = el('div', 'hf-nav');
      headerGroups.set(this.element, group);
      this.backButton = iconButton('back', 'Back', () => this.run(p => p.back()));
      this.forwardButton = iconButton('forward', 'Forward', () => this.run(p => p.forward()));
      this.reloadButton = iconButton('reload', 'Reload', () => this.run(p => p.reload()));
      this.element.append(this.backButton, this.forwardButton, this.reloadButton);
    }

    run(fn) {
      const page = this.page();
      if (!page) return;
      fn(page);
      page.activate();
      page.focus();
    }

    refresh() {
      const page = this.page();
      this.backButton.disabled = !(page && page.canBack);
      this.forwardButton.disabled = !(page && page.canForward);
      this.reloadButton.disabled = !(page && page.ready);
    }
  }

  // "62%" chip when the group's visible tab is not shown at 100%. Click resets its own zoom.
  class ZoomBadge extends HeaderPart {
    constructor(group) {
      super(group);
      this.element = el('div', 'hf-zoom');
      headerGroups.set(this.element, group);
      this.chip = headerButton('hf-zoom-chip', () => {
        const page = this.page();
        if (page) page.setZoom(1);
      });
      this.element.appendChild(this.chip);
    }

    refresh() {
      const page = this.page();
      const zoom = page ? (page.effectiveZoom == null ? page.zoom : page.effectiveZoom) : 1;
      const show = Math.abs(zoom - 1) > 0.005;
      this.element.hidden = !show;
      if (!show) return;
      this.chip.textContent = Math.round(zoom * 100) + '%';
      this.chip.title = page.fitted ? 'Scaled to keep the desktop layout' : 'Zoom';
      this.chip.setAttribute('aria-label', this.chip.title + ' ' + this.chip.textContent + ', click to reset zoom');
    }
  }

  // "+" opens a home tab; the small ▾ beside it lists the site's sections.
  class AddButton {
    constructor(group) {
      this.element = el('div', 'hf-add');
      const more = iconButton('chevron', 'Open a section in a new tab', () => {
        toggleMenu(more, ({ add, label }) => {
          label('Open in new tab');
          for (const section of SECTIONS) add(section.label, () => openTab({ url: section.url, group }), { icon: section.id });
        }, 'left');
      }, 'hf-add-more');
      more.setAttribute('aria-haspopup', 'menu');
      more.setAttribute('aria-expanded', 'false');
      this.element.append(iconButton('plus', 'New tab', () => openTab({ group })), more);
      headerGroups.set(this.element, group);
    }

    init() {}
    dispose() {}
  }

  class EmptyState {
    constructor() {
      this.element = el('div', 'hf-empty');
      const box = el('div', 'hf-empty-box');
      const newTab = el('button', 'hf-empty-new');
      newTab.append(icon('plus'), el('span', null, 'New tab'));
      newTab.addEventListener('click', () => openTab());
      const grid = el('div', 'hf-empty-grid');
      for (const section of SECTIONS) {
        const button = el('button', 'hf-empty-section');
        button.append(icon(section.id), el('span', null, section.label));
        button.addEventListener('click', () => openTab({ url: section.url }));
        grid.appendChild(button);
      }
      box.append(el('div', 'hf-empty-title', 'No open tabs'), newTab, grid);
      this.element.appendChild(box);
    }

    init() {}
  }

  function nextId() {
    let id;
    do { id = 'tab-' + ++seq; } while (api.getPanel(id));
    return id;
  }

  function indexAfter(panel) {
    return panel.group.panels.indexOf(panel) + 1;
  }

  // group + direction: new group beside `group`; group (+ index): tab inside `group`;
  // nothing: the active group.
  function openTab({ url, background = false, group, index, direction } = {}) {
    const target = isSite(url) ? url : HOME;
    const reference = group || api.activeGroup;
    let position;
    if (reference) position = { referenceGroup: reference, direction: direction || 'within', index };
    const panel = api.addPanel({
      id: nextId(),
      component: 'web',
      tabComponent: 'web',
      title: tabTitle(target, ''),
      params: { url: target },
      renderer: 'always',
      position,
      inactive: background,
    });
    if (!background) focusPanel(panel.id);
    return panel;
  }

  function focusPanel(id) {
    requestAnimationFrame(() => {
      if (openPrompt) return;
      const page = pages.get(id);
      if (page) page.focus();
    });
  }

  function activePanel() {
    return api.activePanel || api.panels[0];
  }

  function activePage() {
    const panel = activePanel();
    return panel ? pages.get(panel.id) : undefined;
  }

  function pageByContents(webContentsId) {
    return [...pages.values()].find(p => p.webContentsId === webContentsId);
  }

  function showPage(page) {
    page.panel().api.setActive();
    focusPanel(page.id);
  }

  function cycle(step) {
    const group = api.activeGroup;
    if (!group || !group.panels.length) return;
    const panels = group.panels;
    const i = panels.indexOf(group.activePanel);
    const next = panels[(i + step + panels.length) % panels.length];
    next.api.setActive();
    focusPanel(next.id);
  }

  // position: 'right' | 'bottom'
  function split(position, panel = activePanel()) {
    if (!panel) return openTab();
    const group = panel.group;
    if (group.panels.length > 1) {
      panel.api.moveTo({ group, position });
      focusPanel(panel.id);
    } else {
      openTab({ group, direction: position === 'right' ? 'right' : 'below' });
    }
  }

  function openAfterActive(url, background) {
    const panel = activePanel();
    return openTab({ url, background, index: panel ? indexAfter(panel) : undefined });
  }

  // Goes to a tab already showing what `shows` matches, the active one first, or opens `url`.
  function showOrOpen(shows, url, newTab) {
    const active = activePage();
    const page = newTab ? null : (active && shows(active) ? active : [...pages.values()].find(shows));
    if (page) showPage(page);
    else openAfterActive(url);
  }

  function resetLayout() {
    api.clear();
    openTab();
  }

  function groupsInLayoutOrder() {
    const ids = [];
    const walk = node => {
      if (!node) return;
      if (node.type === 'leaf') ids.push(node.data.id);
      else node.data.forEach(walk);
    };
    walk(api.toJSON().grid.root);
    const groups = ids.map(id => api.getGroup(id)).filter(Boolean);
    for (const group of api.groups) if (!groups.includes(group)) groups.push(group);
    return groups;
  }

  function collectTabs() {
    const active = api.activePanel;
    return groupsInLayoutOrder().flatMap(group => group.panels.map(panel => {
      const page = pages.get(panel.id);
      return {
        webContentsId: page ? page.webContentsId : null,
        title: panel.api.title || 'Higgsfield',
        active: panel === active,
        visible: group.activePanel === panel,
      };
    }));
  }

  let lastTabs = '';

  function sendTabs() {
    tabsChanged.cancel();
    const tabs = collectTabs();
    const json = JSON.stringify(tabs);
    if (json === lastTabs) return;
    lastTabs = json;
    hf.tabsChanged(tabs);
  }

  const tabsChanged = debounce(sendTabs, 150);

  function saveNow() {
    saveLayout.cancel();
    hf.saveLayout(api.toJSON());
  }

  const saveLayout = debounce(saveNow, 500);

  // Rebuilds the dock from a saved layout; null or unreadable → one home tab.
  function applyLayout(layout) {
    restoring = true;
    try {
      api.clear();
      if (layout) api.fromJSON(layout);
    } catch (err) {
      console.warn('shell: layout could not be restored', err);
      api.clear();
    } finally {
      restoring = false;
    }
    if (!api.totalPanels) openTab();
    else if (api.activePanel) focusPanel(api.activePanel.id);
  }

  function loadLayout(command) {
    applyLayout(command.layout);
    closedUrls.length = 0;
    saveNow();
    lastTabs = '';
    sendTabs();
    refreshUi();
  }

  const SEARCH_FROM = 7; // the Projects menu gets a search box from this many projects
  let quickIds = []; // the sections shown as toolbar buttons
  let workspaces = [];
  let csProject = null; // the Cinema Studio project of the active tab
  let csProjects = [];
  let lastFilePath = null;
  let menuGroups = null; // the Projects menu's group of each project, from when it opened

  function toolButton(className, children, label) {
    const button = el('button', 'hf-tool-button ' + className);
    if (label) button.setAttribute('aria-label', label);
    button.append(...children);
    return button;
  }

  function menuButton(button, build, align) {
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-expanded', 'false');
    button.addEventListener('click', () => toggleMenu(button, build, align));
    return button;
  }

  function toolbarGroup(className, label) {
    const group = el('div', className);
    group.setAttribute('role', 'toolbar');
    group.setAttribute('aria-label', label);
    return group;
  }

  const toolbar = document.getElementById('toolbar');
  const quickBox = toolbarGroup('hf-quick', 'Sections');
  const quickMore = menuButton(toolButton('hf-quick-more', [icon('chevron')], 'Choose toolbar buttons'), quickMenu, 'left');
  quickMore.title = 'Choose toolbar buttons';
  const projectName = el('span', 'hf-project-name', 'Projects');
  const projectButton = menuButton(toolButton('hf-project-chip', [icon('cinema'), projectName, icon('chevron')]), projectMenu, 'left');
  const pinnedBox = toolbarGroup('hf-quick hf-pinned', 'Pinned projects');
  const activity = el('span', 'hf-activity');
  const lastFile = el('button', 'hf-last-file');
  lastFile.hidden = true;
  lastFile.addEventListener('click', () => hf.showInFolder(lastFilePath));
  // Claude Code's Higgsfield MCP calls; lights up while Claude waits for an OK.
  const claudeCount = el('span', 'hf-claude-count');
  const claudeButton = toolButton('hf-claude-button', [icon('claude'), el('span', 'hf-claude-label', 'Claude'), claudeCount],
    'Claude MCP activity and approvals');
  claudeButton.addEventListener('click', () => hf.openClaude());
  const lockButton = toolButton('hf-lock-button', [], 'Lock layout');
  lockButton.addEventListener('click', () => {
    setLocked(!locked);
    hf.setLocked(locked);
  });

  function buildToolbar() {
    const status = el('div', 'hf-status');
    status.append(activity, lastFile);
    const wsButton = toolButton('hf-workspace-button', [icon('layout'), el('span', null, 'Workspace'), icon('chevron')]);
    toolbar.append(quickBox, quickMore, projectButton, pinnedBox, el('div', 'hf-toolbar-spacer'), status, claudeButton,
      menuButton(wsButton, workspaceMenu, 'right'), lockButton);
    new ResizeObserver(fitToolbar).observe(toolbar);
  }

  // Section and pinned project buttons drop their labels when the row runs out of room;
  // pinned projects that still do not fit are left to the Projects menu, which lists them first.
  function fitToolbar() {
    // Measured with nothing shrunk, since the project button and the status would shrink first.
    const over = () => {
      toolbar.classList.add('hf-measure');
      const result = toolbar.scrollWidth > toolbar.clientWidth;
      toolbar.classList.remove('hf-measure');
      return result;
    };
    const pins = [...pinnedBox.children];
    let hidden = 0;
    for (const pin of pins) pin.hidden = false;
    projectButton.dataset.more = '';
    toolbar.classList.remove('hf-compact');
    if (over()) toolbar.classList.add('hf-compact');
    while (hidden < pins.length && over()) {
      pins[pins.length - ++hidden].hidden = true;
      projectButton.dataset.more = '+' + hidden;
    }
  }

  function openSection(section, newTab) {
    showOrOpen(page => sectionFor(page.url) === section, section.url, newTab);
  }

  function setQuickSections(ids) {
    quickIds = Array.isArray(ids) ? ids : [];
    const buttons = SECTIONS.filter(s => quickIds.includes(s.id)).map(section => {
      const button = toolButton('hf-quick-button', [icon(section.id), el('span', null, section.label)], section.label);
      button.title = section.label + ' (' + NEW_TAB_CLICK + ': new tab)';
      button.dataset.section = section.id;
      button.addEventListener('click', e => openSection(section, wantsNewTab(e)));
      button.addEventListener('auxclick', e => { if (e.button === 1) openSection(section, true); });
      return button;
    });
    quickBox.replaceChildren(...buttons);
    syncQuickSections();
    fitToolbar();
    refreshMenu(quickMenu);
  }

  // Marks the button of the section, or the pinned project, the active tab is showing.
  function syncQuickSections() {
    const page = activePage();
    const current = page && sectionFor(page.url);
    for (const button of quickBox.children) {
      button.classList.toggle('hf-current', !!current && current.id === button.dataset.section);
    }
    const project = csProject && csProject.key;
    for (const button of pinnedBox.children) {
      button.classList.toggle('hf-current', !!project && project === button.dataset.key);
    }
  }

  // The Cinema Studio project of the active tab (main detects it), or null.
  function setCsProject(project) {
    csProject = project.name ? project : null;
    projectsChanged();
  }

  function setCsProjects(items) {
    csProjects = Array.isArray(items) ? items.filter(p => p && p.key && p.name && isSite(p.url)) : [];
    const pinned = csProjects.filter(p => p.pinned).sort((a, b) => a.pinned - b.pinned);
    pinnedBox.replaceChildren(...pinned.map((p, i) => pinnedButton(p, i, pinned.length)));
    projectsChanged();
  }

  function projectsChanged() {
    syncProjectButton();
    syncQuickSections();
    fitToolbar();
    refreshMenu(projectMenu);
  }

  function knownProject(key) {
    return csProjects.find(p => p.key === key) || null;
  }

  // Named after the active tab's project, unless that project has its own (lit) button already.
  function syncProjectButton() {
    const named = !!csProject && !(knownProject(csProject.key) || {}).pinned;
    projectButton.classList.toggle('hf-in-project', named);
    projectName.textContent = named ? csProject.name : 'Projects';
    if (named) {
      projectButton.title = csProject.folder ? csProject.name + '\n' + csProject.folder : csProject.name;
      projectButton.setAttribute('aria-label', 'Cinema Studio project: ' + csProject.name);
    } else {
      projectButton.title = 'Cinema Studio projects';
      projectButton.setAttribute('aria-label', 'Cinema Studio projects');
    }
  }

  // A small square with the project's initials in its Higgsfield colour, so pinned
  // projects stay apart when the toolbar drops their names.
  function projectBadge(project) {
    const { text, bg, fg } = HFBadge.badge(project);
    const badge = el('i', 'hf-project-badge', text);
    badge.style.setProperty('--hf-badge', bg);
    badge.style.color = fg;
    return badge;
  }

  function projectTitle(project) {
    return project.shared && project.owner ? project.name + ' (shared by @' + project.owner + ')' : project.name;
  }

  function pinnedButton(project, index, count) {
    const badge = projectBadge(project);
    const button = toolButton('hf-quick-button hf-pinned-project', [badge, el('span', null, project.name)], projectTitle(project));
    button.dataset.key = project.key;
    button.style.setProperty('--hf-badge', badge.style.getPropertyValue('--hf-badge'));
    button.title = projectTitle(project) + '\n' + NEW_TAB_CLICK + ': new tab · Right-click: more';
    button.addEventListener('click', e => openProject(project, wantsNewTab(e)));
    button.addEventListener('auxclick', e => { if (e.button === 1) openProject(project, true); });
    button.addEventListener('contextmenu', e => {
      e.preventDefault();
      closeMenu();
      openMenu(button, ({ add, separator }) => {
        add('Open in new tab', () => openProject(project, true), { icon: 'plus' });
        add('Open project folder', () => hf.projectAction('openFolder', project.key), { icon: 'folder' });
        separator();
        add('Move left', () => hf.projectAction('moveLeft', project.key), { icon: 'back', disabled: index === 0 });
        add('Move right', () => hf.projectAction('moveRight', project.key), { icon: 'forward', disabled: index === count - 1 });
        add('Unpin from toolbar', () => hf.projectAction('unpin', project.key), { icon: 'pin' });
      }, 'left');
    });
    return button;
  }

  // A tab inside the project or one of its folders shows it.
  function openProject(project, newTab) {
    const norm = url => {
      try { return decodeURIComponent(pageKey(url)).toLowerCase(); } catch { return pageKey(url).toLowerCase(); }
    };
    const base = norm(project.url);
    showOrOpen(page => (norm(page.url) + '/').startsWith(base + '/'), project.url, newTab);
  }

  function setWorkspaces(items) {
    workspaces = Array.isArray(items) ? items : [];
    refreshMenu(workspaceMenu);
  }

  function setLocked(value) {
    locked = !!value;
    api.updateOptions({ disableDnd: locked });
    lockButton.replaceChildren(icon(locked ? 'lock' : 'unlock'));
    lockButton.setAttribute('aria-pressed', String(locked));
    lockButton.title = locked ? 'Layout locked (click to unlock)' : 'Lock layout';
    document.body.classList.toggle('hf-locked', locked);
  }

  function setGenerating(count) {
    const n = count || 0;
    activity.replaceChildren();
    activity.classList.toggle('hf-busy', n > 0);
    if (n > 0) activity.append(el('span', 'hf-pulse'), el('span', null, n + ' generating'));
    else activity.textContent = 'Ready';
  }

  function setClaudeWaiting(count) {
    const n = count || 0;
    claudeButton.classList.toggle('hf-waiting', n > 0);
    claudeCount.textContent = n > 0 ? String(n) : '';
    claudeButton.title = n > 0
      ? `Claude is waiting for your OK on ${n === 1 ? 'a Higgsfield call' : n + ' Higgsfield calls'}`
      : 'Claude MCP activity and approvals';
  }

  function setLastFile(filePath) {
    lastFilePath = filePath;
    lastFile.hidden = false;
    lastFile.replaceChildren(icon('download'), el('span', null, baseName(filePath)));
    lastFile.title = 'Show ' + baseName(filePath) + ' in ' + FOLDER;
    fitToolbar();
  }

  function quickMenu({ add, label }) {
    label('Show in toolbar');
    for (const section of SECTIONS) {
      const shown = quickIds.includes(section.id);
      add(section.label, () => hf.setQuickSections(shown
        ? quickIds.filter(id => id !== section.id)
        : [...quickIds, section.id]), { icon: section.id, checked: shown });
    }
  }

  function workspaceMenu({ add, label, separator }) {
    if (workspaces.length) {
      label('Workspaces');
      for (const ws of workspaces) add(ws.name, () => hf.workspace('load', { id: ws.id }));
    } else {
      add('No saved workspaces', null, { disabled: true });
    }
    separator();
    add('Save Workspace…', () => hf.workspace('save'));
    add('Manage Workspaces…', () => hf.workspace('manage'));
    separator();
    add('Reset Layout', resetLayout);
  }

  // Pinned first (in toolbar order), then yours and shared ones, most recently used first.
  // While the menu stays open, pinning or unpinning leaves every row where it is; the
  // groups are sorted again the next time it opens.
  function projectMenu({ add, label, separator, search, refreshing }) {
    const current = csProject && knownProject(csProject.key);
    if (csProject) {
      add('Open project folder', () => hf.projectAction('openFolder'), { icon: 'folder', disabled: !csProject.folder });
      add('Rename folder…', () => hf.projectAction('rename'), { icon: 'rename' });
      if (current) {
        add(current.pinned ? 'Unpin from toolbar' : 'Pin to toolbar',
          () => hf.projectAction(current.pinned ? 'unpin' : 'pin', current.key), { icon: 'pin' });
      }
      separator();
    }
    const all = csProjects;
    if (all.length >= SEARCH_FROM) search('Find a project');
    const groupOf = p => (p.pinned ? 0 : p.shared ? 2 : 1);
    if (!refreshing) menuGroups = new Map(all.map(p => [p.key, groupOf(p)]));
    const groups = ['Pinned', 'Your projects', 'Shared with you'].map(title => [title, []]);
    for (const p of all) groups[menuGroups.has(p.key) ? menuGroups.get(p.key) : groupOf(p)][1].push(p);
    // Sorting is stable, so projects unpinned while the menu is open keep their recent-first order.
    groups[0][1].sort((a, b) => (a.pinned || Infinity) - (b.pinned || Infinity));
    for (const [title, list] of groups) {
      if (!list.length) continue;
      label(title, { filterGroup: true });
      for (const p of list) {
        add(p.name, e => openProject(p, wantsNewTab(e)), {
          lead: projectBadge(p),
          hint: p.shared && p.owner ? '@' + p.owner : '',
          title: projectTitle(p) + '\n' + NEW_TAB_CLICK + ': new tab · P: pin',
          current: !!csProject && csProject.key === p.key,
          filter: p.name + ' ' + (p.owner || ''),
          side: {
            icon: 'pin',
            label: p.pinned ? 'Unpin from toolbar' : 'Pin to toolbar',
            on: !!p.pinned,
            onClick: () => hf.projectAction(p.pinned ? 'unpin' : 'pin', p.key),
          },
        });
      }
    }
    if (!all.length) add('Open a project in Cinema Studio and it shows up here', null, { disabled: true });
    separator();
    add('All Cinema Studio projects', () => openAfterActive(HOME + 'generate?view=projects'), { icon: 'cinema' });
    add('Manage projects…', () => hf.projectAction('manage'), { icon: 'sliders' });
  }

  function refreshUi() {
    for (const part of headerParts) part.refresh();
    syncQuickSections();
  }

  function toast(text, filePath) {
    const host = document.getElementById('toasts');
    const item = el('div', 'hf-toast');
    item.appendChild(el('span', 'hf-toast-text', text));
    let timer = null;
    const dismiss = () => {
      clearTimeout(timer);
      item.classList.add('hf-toast-out');
      setTimeout(() => item.remove(), 200);
    };
    if (filePath) {
      const show = el('button', 'hf-toast-action', 'Show in ' + FOLDER);
      show.addEventListener('click', () => { hf.showInFolder(filePath); dismiss(); });
      item.appendChild(show);
      setLastFile(filePath);
    }
    item.appendChild(iconButton('close', 'Dismiss', dismiss, 'hf-toast-close'));
    host.appendChild(item);
    while (host.children.length > 4) host.firstElementChild.remove();
    timer = setTimeout(dismiss, TOAST_MS);
    item.addEventListener('mouseenter', () => clearTimeout(timer));
    item.addEventListener('mouseleave', () => { timer = setTimeout(dismiss, 2000); });
  }

  let openPrompt = null;

  function showPrompt({ requestId, title, message, value, okLabel }) {
    if (openPrompt) openPrompt.finish(null);
    closeMenu();

    const backdrop = el('div', 'hf-modal-backdrop');
    const form = el('form', 'hf-modal');
    form.setAttribute('role', 'dialog');
    form.setAttribute('aria-modal', 'true');
    form.setAttribute('aria-labelledby', 'hf-modal-title');
    const heading = el('div', 'hf-modal-title', title || '');
    heading.id = 'hf-modal-title';
    form.appendChild(heading);
    if (message) form.appendChild(el('div', 'hf-modal-message', message));
    const input = el('input', 'hf-modal-input');
    input.type = 'text';
    input.spellcheck = false;
    input.value = value == null ? '' : String(value);
    input.setAttribute('aria-labelledby', 'hf-modal-title');
    const actions = el('div', 'hf-modal-actions');
    const cancel = el('button', 'hf-button', 'Cancel');
    const ok = el('button', 'hf-button hf-button-primary', okLabel || 'OK');
    ok.type = 'submit';
    actions.append(cancel, ok);
    form.append(input, actions);
    backdrop.appendChild(form);

    const syncOk = () => { ok.disabled = !input.value.trim(); };
    const finish = result => {
      if (openPrompt !== entry) return;
      openPrompt = null;
      backdrop.remove();
      hf.promptResult(requestId, result);
      const page = activePage();
      if (page) page.focus();
    };
    const entry = { finish };

    input.addEventListener('input', syncOk);
    form.addEventListener('submit', e => {
      e.preventDefault();
      const text = input.value.trim();
      if (text) finish(text);
    });
    cancel.addEventListener('click', () => finish(null));
    form.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        e.preventDefault();
        finish(null);
      } else if (e.key === 'Tab') {
        // Keep focus inside the dialog.
        const stops = [input, cancel, ok].filter(x => !x.disabled);
        const i = stops.indexOf(document.activeElement);
        e.preventDefault();
        stops[(i + (e.shiftKey ? -1 : 1) + stops.length) % stops.length].focus();
      }
    });
    backdrop.addEventListener('mousedown', e => {
      if (e.target === backdrop) {
        e.preventDefault();
        input.focus();
      }
    });

    openPrompt = entry;
    syncOk();
    document.body.appendChild(backdrop);
    input.focus();
    input.select();
  }

  // The tab a command names, or the active one.
  function withPage(command, fn) {
    const page = command.webContentsId == null ? activePage() : pageByContents(command.webContentsId);
    if (page) fn(page);
  }

  const COMMANDS = {
    newTab: c => openAfterActive(c.url, c.background),
    closeTab: () => { const panel = activePanel(); if (panel) panel.api.close(); },
    reopenClosedTab: () => { const url = closedUrls.pop(); if (url) openAfterActive(url); },
    nextTab: () => cycle(1),
    prevTab: () => cycle(-1),
    splitRight: () => split('right'),
    splitDown: () => split('bottom'),
    back: c => withPage(c, p => p.back()),
    forward: c => withPage(c, p => p.forward()),
    reload: c => withPage(c, p => p.reload()),
    hardReload: c => withPage(c, p => p.hardReload()),
    home: c => withPage(c, p => p.home()),
    zoomIn: c => withPage(c, p => p.setZoom(stepZoom(p.zoom, 1))),
    zoomOut: c => withPage(c, p => p.setZoom(stepZoom(p.zoom, -1))),
    resetZoom: c => withPage(c, p => p.setZoom(1)),
    devTools: c => withPage(c, p => p.devTools()),
    focusTab: c => { const page = pageByContents(c.webContentsId); if (page) showPage(page); },
    reloadAll: () => { for (const page of pages.values()) page.hardReload(); },
    resetLayout,
    toast: c => toast(c.text, c.filePath),
    loadLayout,
    prompt: showPrompt,
    workspaces: c => setWorkspaces(c.items),
    quickSections: c => setQuickSections(c.ids),
    csProject: setCsProject,
    csProjects: c => setCsProjects(c.items),
    tabProject: c => {
      if (c.name) tabProjectNames.set(c.webContentsId, c.name);
      else tabProjectNames.delete(c.webContentsId);
      const page = pageByContents(c.webContentsId);
      if (page) {
        page.syncTitle();
        tabsChanged();
      }
    },
    setLocked: c => setLocked(c.locked),
    viewportInfo: c => {
      const page = pageByContents(c.webContentsId);
      if (!page) return;
      page.effectiveZoom = c.zoom;
      page.fitted = c.fitted;
      refreshUi();
    },
    status: c => setGenerating(c.generating),
    claude: c => setClaudeWaiting(c.waiting),
    claudePanel,
    fullScreen: c => document.body.classList.toggle('hf-fullscreen', c.on),
  };

  function runCommand(command) {
    if (!Object.hasOwn(COMMANDS, command.type)) return;
    try {
      COMMANDS[command.type](command);
    } catch (err) {
      console.error('shell command failed', command.type, err);
    }
  }

  function tabMenu({ panel }) {
    const page = pages.get(panel.id);
    const splitAndClose = [
      { label: 'Split right', action: () => split('right', panel) },
      { label: 'Split down', action: () => split('bottom', panel) },
      'separator',
      'close',
    ];
    if (!page) return [{ label: 'Pop out to its own window', action: () => hf.claude.popOut() }, 'separator', ...splitAndClose];
    return [
      { label: 'New tab to the right', action: () => openTab({ group: panel.group, index: indexAfter(panel) }) },
      { label: 'Duplicate', action: () => openTab({ url: page.url, group: panel.group, index: indexAfter(panel) }) },
      { label: 'Reload', action: () => page.reload() },
      'separator',
      ...splitAndClose,
      'closeOthers',
      'closeRight',
    ];
  }

  // Dockview shields webviews only once a drag starts; a quick flick from a group header onto a page
  // would never pass its drag threshold and the release would be lost in the guest. So shield from the
  // press. Its popovers close on Escape or a click outside, which a focused or clicked webview swallows.
  function shieldWebviews() {
    const body = document.body;
    const release = () => body.classList.remove('hf-pressing');
    window.addEventListener('pointerdown', e => {
      if (e.button === 0 && e.target.closest('.dv-tabs-and-actions-container')) {
        body.classList.add('hf-pressing');
      }
    }, true);
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', release, true);
    window.addEventListener('blur', release);

    for (const anchor of document.querySelectorAll('.dv-popover-anchor')) {
      new MutationObserver(() => {
        const open = !!anchor.firstElementChild;
        body.classList.toggle('hf-popover-open', open);
        const focused = document.activeElement;
        if (open && focused.tagName === 'WEBVIEW') focused.blur();
        if (!open && api.activePanel && !focused.closest('input, textarea, .hf-modal, .hf-menu')) {
          focusPanel(api.activePanel.id);
        }
      }).observe(anchor, { childList: true });
    }
  }

  // Dropping a tab (or a whole group) on a header's own widgets (back/forward/reload, +,
  // zoom chip) should dock it into that group like the rest of the header does; dockview
  // highlights those spots but ignores the drop.
  function dropOnHeaderWidgets() {
    let dragged = null;
    api.onWillDragPanel(e => { dragged = { panel: e.panel }; });
    api.onWillDragGroup(e => { dragged = { group: e.group }; });
    window.addEventListener('pointerup', e => {
      const item = dragged;
      dragged = null;
      if (!item || locked) return;
      const widget = e.target.closest('.hf-nav, .hf-add, .hf-zoom');
      const target = widget && headerGroups.get(widget);
      if (!target) return;
      // After dockview has finished handling (and ignoring) the drop itself.
      setTimeout(() => {
        if (!api.getGroup(target.id)) return;
        if (item.panel && api.getPanel(item.panel.id) && item.panel.group !== target) {
          item.panel.api.moveTo({ group: target, position: 'center' });
        } else if (item.group && item.group !== target && api.getGroup(item.group.id)) {
          item.group.api.moveTo({ group: target, position: 'center' });
        }
      }, 0);
    }, true);
  }

  function createDock() {
    return createDockview(document.getElementById('dock'), {
      theme: {
        name: 'higgsfield',
        className: 'dockview-theme-dark hf-theme',
        colorScheme: 'dark',
        dndOverlayMounting: 'absolute',
        dndPanelOverlay: 'group',
        dndTabIndicator: 'line',
        dndOverlayBorder: '2px solid #D1FE17',
        tabGroupIndicator: 'none',
      },
      // Pointer drags stay routed to this page while the cursor crosses a webview;
      // native HTML5 drags depend on the guest letting the drag events through.
      dndStrategy: 'pointer',
      disableDnd: locked,
      defaultRenderer: 'always',
      disableFloatingGroups: true,
      defaultTabComponent: 'web',
      createComponent: ({ id, name }) => (name === CLAUDE_PANEL ? new ClaudePanel() : new Page(id)),
      createTabComponent: () => new TabHeader(),
      createPrefixHeaderActionComponent: group => new NavBar(group),
      createLeftHeaderActionComponent: group => new AddButton(group),
      createRightHeaderActionComponent: group => new ZoomBadge(group),
      createWatermarkComponent: () => new EmptyState(),
      getTabContextMenuItems: tabMenu,
    });
  }

  async function start() {
    let state = {};
    try {
      state = (await hf.getInitialState()) || {};
    } catch (err) {
      console.error('shell: no initial state', err);
    }
    locked = !!state.locked;
    document.body.classList.toggle('hf-mac', IS_MAC);

    buildToolbar();
    api = createDock();
    setLocked(locked);
    setWorkspaces(state.workspaces);
    setGenerating(state.generating);
    setClaudeWaiting(state.claudeWaiting);
    setCsProjects(state.csProjects);
    setQuickSections(state.quickSections);
    shieldWebviews();
    dropOnHeaderWidgets();
    applyLayout(state.layout);

    api.onDidLayoutChange(() => {
      saveLayout();
      tabsChanged();
      refreshUi();
    });
    api.onDidActivePanelChange(e => {
      refreshUi();
      if (e.panel) focusPanel(e.panel.id);
    });
    window.addEventListener('beforeunload', saveNow);
    hf.onCommand(runCommand);
    refreshUi();
    tabsChanged();
    saveLayout();
  }

  start();
})();
