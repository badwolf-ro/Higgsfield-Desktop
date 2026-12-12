// The Projects and Workspaces pages: lists the main process owns, each item renamed in place.
// window.HFSettings.lists = { init({ projects, workspaces }) }.
(function () {
  'use strict';

  const api = window.settingsApi;
  const Keys = window.HFKeys;
  const { $, el, button, svg, announce, confirmDialog, flash, callApi } = window.HFSettings;

  const ICONS = {
    rename: [['path', { d: 'M5 19h3.5L18.2 9.3a2.1 2.1 0 0 0-3-3L5.5 16v3z' }], ['path', { d: 'M13.5 8l3 3' }]],
    del: [['path', { d: 'M5 7h14M10 7V5h4v2M7 7l.8 12h8.4L17 7' }], ['path', { d: 'M10.5 10.5v5.5M13.5 10.5v5.5' }]],
    folder: [['path', { d: 'M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z' }]],
    pin: [['path', { d: 'M9 4h6M10 4v5l-3 4h10l-3-4V4' }], ['path', { d: 'M12 13v7' }]],
  };

  function iconButton(className, label, icon) {
    const btn = button('icon-btn ' + className);
    btn.title = label;
    btn.append(svg(icon));
    return btn;
  }

  // t: milliseconds since 1970, as main sends lastSeen and savedAt.
  function relativeTime(t) {
    if (!Number.isFinite(t)) return '';
    const minutes = Math.round((Date.now() - t) / 60000);
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes} min ago`;
    const hours = Math.round(minutes / 60);
    if (hours < 24) return hours === 1 ? '1 hour ago' : `${hours} hours ago`;
    const days = Math.round(hours / 24);
    if (days === 1) return 'yesterday';
    if (days < 7) return `${days} days ago`;
    const date = new Date(t);
    const sameYear = date.getFullYear() === new Date().getFullYear();
    return date.toLocaleDateString(undefined,
      sameYear ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' });
  }

  function exactTime(t) {
    return Number.isFinite(t) ? new Date(t).toLocaleString() : '';
  }

  function setRowError(r, message) {
    if (!r || r.errorText === message) return;
    r.errorText = message;
    r.row.classList.toggle('has-error', !!message);
    r.error.textContent = message;
    if (message) {
      announce(message);
      r.row.scrollIntoView({ block: 'nearest' });
    }
  }

  // A list of named items kept by the main process; every operation sends the current list back, even one
  // that fails. Rows are reused across updates so an open rename field survives them. Rename: click the name,
  // F2 or startRename(id); Enter saves, Esc cancels, leaving the field saves.
  // idKey names an item and is its operation's argument ('key', 'id'); field is where a result carries the
  // list; build(r, id) adds an item's own elements to r and render(r, item) fills them in.
  function itemList({ idKey, rowClass, list, call, field, build, render, showCount, emptyName }) {
    let items = [];
    const rows = new Map(); // id -> { row, nameBtn, editor, error, editing, saving, errorText, ...build's }
    const item = id => items.find(x => x[idKey] === id);

    function set(next) {
      items = next;
      renderAll();
    }

    function renderAll() {
      const ids = items.map(x => x[idKey]);
      const focused = document.activeElement;
      for (const [id, r] of rows) {
        if (!ids.includes(id)) { r.row.remove(); rows.delete(id); }
      }
      for (const id of ids) if (!rows.has(id)) rows.set(id, buildRow(id));
      const shown = Array.from(list.children).map(n => n.dataset.id);
      if (shown.join('\n') !== ids.join('\n')) {
        for (const id of ids) list.append(rows.get(id).row);
        // Re-appending a row blurs whatever was focused inside it.
        if (focused && focused.isConnected && document.activeElement !== focused) focused.focus({ preventScroll: true });
      }
      for (const id of ids) {
        const r = rows.get(id);
        const it = item(id);
        r.row.classList.toggle('has-error', !!r.errorText);
        r.nameBtn.textContent = it.name;
        r.nameBtn.hidden = r.editing;
        r.editor.hidden = !r.editing;
        r.error.textContent = r.errorText;
        render(r, it);
      }
      showCount(ids.length);
    }

    async function op(id, name, extra) {
      setRowError(rows.get(id), '');
      const res = await callApi(() => call(name, { [idKey]: id, ...extra }));
      if (res[field]) set(res[field]);
      if (res.ok) return true;
      if (rows.get(id)) setRowError(rows.get(id), res.error);
      else announce(res.error);
      return false;
    }

    // Asks first; afterwards focus moves to the row that took its place.
    async function remove(id, opName, trigger, dialog, done) {
      if (!(await confirmDialog(dialog))) return trigger.focus();
      const index = items.findIndex(x => x[idKey] === id);
      if (!(await op(id, opName))) return trigger.focus();
      announce(done);
      const next = items[Math.min(index, items.length - 1)];
      if (next) rows.get(next[idKey]).nameBtn.focus();
      else $('.nav-item.active').focus();
    }

    function startRename(id) {
      const r = rows.get(id);
      if (r.editing) return;
      r.editing = true;
      r.errorText = '';
      r.editor.value = item(id).name;
      renderAll();
      r.editor.focus();
      r.editor.select();
    }

    function endRename(id, focusAfter) {
      const r = rows.get(id);
      if (!r || !r.editing) return;
      r.editing = false;
      r.errorText = '';
      renderAll();
      if (focusAfter) r.nameBtn.focus();
    }

    async function commitRename(id, { focusAfter, fromBlur } = {}) {
      const r = rows.get(id);
      const it = item(id);
      if (!r || !r.editing || r.saving) return;
      if (!it) return endRename(id);
      const name = r.editor.value.replace(/\s+/g, ' ').trim();
      if (name === it.name || (!name && fromBlur)) return endRename(id, focusAfter);
      if (!name) return setRowError(r, emptyName);
      r.saving = true;
      const ok = await op(id, 'rename', { name });
      r.saving = false;
      if (ok) {
        endRename(id, focusAfter);
        flash(r.row, 'flash');
        announce(`Renamed to ${name}.`);
      } else if (!fromBlur && r.editing) {
        r.editor.focus();
      }
    }

    function buildRow(id) {
      const row = el('div', rowClass);
      row.dataset.id = id;
      row.setAttribute('role', 'listitem');
      const nameBtn = button('item-name');
      nameBtn.title = 'Rename (F2)';
      const editor = el('input', 'item-editor');
      editor.type = 'text';
      editor.maxLength = 60;
      editor.spellcheck = false;
      editor.autocomplete = 'off';
      editor.hidden = true;
      const r = { row, nameBtn, editor, error: el('div', 'item-error'), editing: false, saving: false, errorText: '' };

      nameBtn.addEventListener('click', () => startRename(id));
      row.addEventListener('keydown', e => {
        if (e.key === 'F2' && !r.editing) {
          e.preventDefault();
          startRename(id);
        }
      });
      editor.addEventListener('keydown', e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commitRename(id, { focusAfter: true });
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          endRename(id, true);
        }
      });
      editor.addEventListener('input', () => setRowError(r, ''));
      editor.addEventListener('blur', () => { if (r.editing) commitRename(id, { fromBlur: true }); });
      build(r, id);
      return r;
    }

    return { set, render: renderAll, item, op, remove, startRename };
  }

  // Cinema Studio projects, most recently used first.
  const projects = itemList({
    idKey: 'key',
    rowClass: 'pj-row',
    list: $('#pj-list'),
    call: api.project,
    field: 'projects',
    emptyName: 'Give the folder a name.',
    showCount: n => { $('#pj-empty').hidden = n > 0; },

    build(r, key) {
      r.nameBtn.title = 'Rename the folder (F2)';
      const icon = el('i', 'pj-badge');
      icon.setAttribute('aria-hidden', 'true');
      const title = el('div', 'pj-title');
      title.append(r.nameBtn, r.editor);
      const pin = button('btn btn-sm pj-pin');
      const pinLabel = el('span');
      pin.append(svg(ICONS.pin), pinLabel);
      const open = button('btn btn-sm pj-open', 'Open in Cinema Studio');
      const head = el('div', 'pj-head');
      head.append(icon, title, pin, open);

      const hint = el('div', 'pj-rename-hint', 'Only the folder name changes. The project on Higgsfield keeps its name.');
      const used = el('span', 'pj-used');
      const owner = el('span', 'pj-owner');
      const forget = button('btn btn-xs btn-ghost pj-forget', 'Forget');
      const meta = el('div', 'pj-meta');
      meta.append(used, owner, forget);

      const folderPath = el('span', 'pj-path');
      const change = button('btn btn-xs pj-change', 'Change…');
      const reset = button('btn btn-xs btn-ghost pj-reset-folder', 'Reset');
      reset.title = 'Use the folder named after the project again';
      const openFolder = button('btn btn-xs pj-open-folder', Keys.IS_MAC ? 'Show in Finder' : 'Open folder');
      const actions = el('span', 'pj-actions');
      actions.append(change, reset, openFolder);
      const folderLine = el('div', 'pj-line');
      folderLine.append(svg(ICONS.folder), folderPath, actions);

      const body = el('div', 'pj-body');
      body.append(hint, meta, folderLine, r.error);
      r.row.append(head, body);
      Object.assign(r, { icon, hint, pin, pinLabel, open, used, owner, forget, folderPath, change, reset, openFolder });

      pin.addEventListener('click', async () => {
        const p = projects.item(key);
        if (await projects.op(key, p.pinned ? 'unpin' : 'pin')) {
          announce(p.pinned ? `Unpinned ${p.name} from the toolbar.` : `Pinned ${p.name} to the toolbar.`);
        }
      });
      open.addEventListener('click', async () => {
        const { name } = projects.item(key);
        if (await projects.op(key, 'open')) announce(`Opened ${name} in Cinema Studio.`);
      });
      change.addEventListener('click', () => projects.op(key, 'chooseFolder'));
      reset.addEventListener('click', async () => {
        if (await projects.op(key, 'resetFolder')) change.focus();
      });
      openFolder.addEventListener('click', () => projects.op(key, 'openFolder'));
      forget.addEventListener('click', () => {
        const { name } = projects.item(key);
        projects.remove(key, 'forget', forget, {
          title: `Forget “${name}”?`,
          message: 'Nothing is deleted on Higgsfield or on your disk.',
          ok: 'Forget',
          tone: 'strong',
        }, `Forgot ${name}.`);
      });
    },

    render(r, p) {
      const { name } = p;
      r.editor.setAttribute('aria-label', `Folder name for ${name}`);
      r.hint.hidden = !r.editing;

      const when = relativeTime(p.lastSeen);
      r.used.textContent = when ? `Used ${when}` : '';
      r.used.title = exactTime(p.lastSeen);
      r.owner.textContent = p.shared && p.owner ? `Shared by @${p.owner}` : '';
      r.owner.hidden = !r.owner.textContent;

      const badge = HFBadge.badge(p);
      r.icon.textContent = badge.text;
      r.icon.style.background = badge.bg;
      r.icon.style.color = badge.fg;

      r.pinLabel.textContent = p.pinned ? 'Unpin' : 'Pin to toolbar';
      r.pin.classList.toggle('is-on', !!p.pinned);
      r.pin.setAttribute('aria-pressed', String(!!p.pinned));
      r.pin.title = p.pinned ? 'Remove its button from the toolbar' : 'Give it its own button on the toolbar';
      // Shown right to left so a long path is cut at its start and the project's folder stays in view.
      r.folderPath.textContent = '\u200e' + p.downloadFolder + '\u200e';
      r.folderPath.title = p.downloadFolder;
      r.reset.hidden = !p.customFolder;

      r.open.title = p.url || '';
      r.open.setAttribute('aria-label', `Open ${name} in Cinema Studio`);
      r.forget.setAttribute('aria-label', `Forget ${name}`);
      r.change.setAttribute('aria-label', `Change the folder for ${name}`);
      r.reset.setAttribute('aria-label', `Reset the folder for ${name}`);
      r.openFolder.setAttribute('aria-label', `Open the folder for ${name}`);
    },
  });

  // Saved workspaces, in the order they were saved.
  const workspaces = itemList({
    idKey: 'id',
    rowClass: 'ws-row',
    list: $('#ws-list'),
    call: api.workspace,
    field: 'workspaces',
    emptyName: 'Give the workspace a name.',
    showCount: n => {
      $('#ws-empty').hidden = n > 0;
      $('#ws-list-head').hidden = n === 0;
    },

    build(r, id) {
      const line = el('div', 'ws-line');
      line.append(r.nameBtn, r.editor);
      const tabs = el('span', 'ws-tabs');
      const saved = el('span', 'ws-saved');
      const meta = el('div', 'ws-meta');
      meta.append(tabs, saved);
      const main = el('div', 'ws-main');
      main.append(line, meta, r.error);

      const load = button('btn btn-sm ws-load', 'Load');
      const rename = iconButton('ws-rename', 'Rename', ICONS.rename);
      const del = iconButton('ws-delete', 'Delete', ICONS.del);
      const tools = el('div', 'ws-tools');
      tools.append(rename, del);
      r.row.append(main, load, tools);
      Object.assign(r, { tabs, saved, load, rename, del });

      rename.addEventListener('click', () => workspaces.startRename(id));
      load.addEventListener('click', async () => {
        const { name } = workspaces.item(id);
        if (await workspaces.op(id, 'load')) {
          flash(r.row, 'flash');
          announce(`Loaded ${name}.`);
        }
      });
      del.addEventListener('click', () => {
        const { name } = workspaces.item(id);
        workspaces.remove(id, 'delete', del, {
          title: `Delete “${name}”?`,
          message: 'The saved layout is removed. Your open tabs stay as they are.',
          ok: 'Delete',
          tone: 'danger',
        }, `Deleted ${name}.`);
      });
    },

    render(r, w) {
      r.editor.setAttribute('aria-label', `Name of ${w.name}`);
      r.tabs.textContent = w.tabCount === 1 ? '1 tab' : `${w.tabCount || 'No'} tabs`;
      const when = relativeTime(w.savedAt);
      r.saved.hidden = !when;
      r.saved.textContent = 'saved ' + when;
      r.saved.title = exactTime(w.savedAt);
      r.load.setAttribute('aria-label', `Load ${w.name}`);
      r.rename.setAttribute('aria-label', `Rename ${w.name}`);
      r.del.setAttribute('aria-label', `Delete ${w.name}`);
    },
  });

  function init(state) {
    api.onProjectsChanged(projects.set);
    projects.set(state.projects);
    api.onWorkspacesChanged(workspaces.set);
    workspaces.set(state.workspaces);
    setInterval(() => { projects.render(); workspaces.render(); }, 60000); // keeps "N min ago" honest
  }

  window.HFSettings.lists = { init };
})();
