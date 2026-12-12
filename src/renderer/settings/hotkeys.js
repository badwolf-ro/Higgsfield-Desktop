// The Hotkeys page: every action's shortcut, recorded by pressing it, searchable and resettable.
// window.HFSettings.hotkeys = { init(apply), render(settings), stop() }; stop() ends a recording.
(function () {
  'use strict';

  const api = window.settingsApi;
  const Keys = window.HFKeys;
  const { ACTIONS: actions, byId } = window.HFActions;
  const { $, $$, el, button, svg, announce, confirmDialog, flash, callApi } = window.HFSettings;

  const MODIFIER_LABELS = Keys.IS_MAC
    ? [['ctrlKey', '⌃'], ['altKey', '⌥'], ['shiftKey', '⇧'], ['metaKey', '⌘']]
    : [['ctrlKey', 'Ctrl'], ['altKey', 'Alt'], ['shiftKey', 'Shift'], ['metaKey', 'Win']];
  // Keys that only change what the next key means; pressing them alone must not end recording.
  const NON_KEYS = new Set(['Control', 'Alt', 'AltGraph', 'Shift', 'Meta', 'OS', 'Super', 'Hyper',
    'Fn', 'FnLock', 'CapsLock', 'NumLock', 'ScrollLock', 'Symbol', 'SymbolLock']);
  const GROUP_NOTES = {
    'Open in new tab': 'Open a part of Higgsfield in a new tab. None are set until you add one.',
    'From any app': `Registered with ${Keys.IS_MAC ? 'macOS' : 'Windows'}, so these work even while another app is in front.`,
  };

  let apply; // re-renders the whole page from a settings snapshot
  let hotkeys = {}; // action id -> accelerator, from the settings
  let recording = null; // { id, mods: [], rejected: '', busy }
  const rows = new Map(); // action id -> { action, row, keys, error, reset, change, errorText }

  function bindingOf(id) {
    return Keys.normalize(hotkeys[id]);
  }

  function defaultOf(id) {
    return Keys.normalize(byId[id].hotkey);
  }

  function keycaps(parts, className) {
    const wrap = el('span', 'keycaps' + (className ? ' ' + className : ''));
    parts.forEach((part, i) => {
      if (i) wrap.append(el('span', 'kbd-plus', '+'));
      wrap.append(el('kbd', 'kbd', part));
    });
    return wrap;
  }

  function buildHotkeys() {
    const list = $('#hk-list');
    const groups = new Map();
    for (const action of actions) {
      if (!groups.has(action.group)) groups.set(action.group, []);
      groups.get(action.group).push(action);
    }
    for (const [name, items] of groups) {
      const group = el('section', 'hk-group');
      const head = el('div', 'hk-group-head');
      const title = el('h2', 'hk-group-title', name);
      title.id = 'group-' + name.toLowerCase().replace(/\W+/g, '-');
      group.setAttribute('aria-labelledby', title.id);
      head.append(title);
      if (GROUP_NOTES[name]) head.append(el('p', 'hk-group-note', GROUP_NOTES[name]));
      const card = el('div', 'card hk-card');
      for (const action of items) card.append(buildRow(action));
      group.append(head, card);
      list.append(group);
    }
  }

  function buildRow(action) {
    const row = el('div', 'hk-row');
    row.dataset.id = action.id;

    const info = el('div', 'hk-info');
    const label = el('div', 'hk-label');
    label.append(el('span', 'hk-name', action.label));
    if (action.global) {
      const badge = el('span', 'badge');
      badge.append(svg([
        ['circle', { cx: 12, cy: 12, r: 8 }],
        ['path', { d: 'M4 12h16M12 4c2.2 2.3 3.2 5 3.2 8s-1 5.7-3.2 8c-2.2-2.3-3.2-5-3.2-8s1-5.7 3.2-8z' }],
      ]), el('span', null, 'Works in any app'));
      label.append(badge);
    }
    const hint = el('div', 'hk-hint');
    const hintPart = (key, text) => {
      const part = el('span', 'hk-hint-part');
      part.append(el('kbd', 'kbd kbd-sm', key), document.createTextNode(' ' + text));
      return part;
    };
    hint.append(hintPart('Esc', 'cancels'), el('span', 'hk-hint-sep', '·'), hintPart('Backspace', 'clears'));
    const error = el('div', 'hk-error');
    info.append(label, hint, error);

    const keys = el('div', 'hk-keys');
    keys.addEventListener('click', () => startRecording(action.id));

    const reset = button('btn btn-ghost btn-sm hk-reset', 'Reset');
    reset.addEventListener('click', () => resetRow(action.id));

    const change = button('btn btn-sm hk-change', 'Change');
    change.addEventListener('click', () => {
      if (recording && recording.id === action.id) finishRecording();
      else startRecording(action.id);
    });

    const buttons = el('div', 'hk-buttons');
    buttons.append(reset, change);
    row.append(info, keys, buttons);
    rows.set(action.id, { action, row, keys, error, reset, change, errorText: '' });
    return row;
  }

  function captureField() {
    const box = el('div', 'hk-capture');
    box.append(el('span', 'rec-dot'));
    if (recording.mods.length) {
      box.append(keycaps(recording.mods.concat('…'), 'keycaps-live'));
    } else if (recording.rejected) {
      box.classList.add('rejected');
      box.append(keycaps(Keys.parts(recording.rejected)));
    } else {
      box.append(el('span', 'hk-capture-text', 'Press a shortcut…'));
    }
    return box;
  }

  function renderRow(id) {
    const r = rows.get(id);
    const accel = bindingOf(id);
    const def = defaultOf(id);
    const isRec = !!recording && recording.id === id;
    const name = r.action.title;

    r.row.classList.toggle('recording', isRec);
    r.row.classList.toggle('has-error', !!r.errorText);
    r.error.textContent = r.errorText;

    if (isRec) {
      r.keys.replaceChildren(captureField());
      r.keys.removeAttribute('aria-label');
      // The row grows while recording (hint, error, held keys); keep all of it on screen.
      r.row.scrollIntoView({ block: 'nearest' });
    } else if (accel) {
      r.keys.replaceChildren(keycaps(Keys.parts(accel)));
      r.keys.setAttribute('aria-label', Keys.display(accel));
    } else {
      r.keys.replaceChildren(el('span', 'kbd-empty', 'Not set'));
      r.keys.setAttribute('aria-label', 'Not set');
    }

    r.change.textContent = isRec ? 'Cancel' : 'Change';
    r.change.setAttribute('aria-label', isRec ? `Cancel recording for ${name}` : `Change shortcut for ${name}`);

    const same = accel === def;
    r.reset.classList.toggle('invisible', same);
    r.reset.disabled = same;
    r.reset.title = def ? `Reset to ${Keys.display(def)}` : 'Reset to no shortcut';
    r.reset.setAttribute('aria-label', `Reset ${name} to ${def ? Keys.display(def) : 'no shortcut'}`);
  }

  function render(settings) {
    hotkeys = settings.hotkeys;
    for (const id of rows.keys()) renderRow(id);
    $('#hk-reset-all').disabled = !actions.some(a => bindingOf(a.id) !== defaultOf(a.id));
    applySearch();
  }

  function heldModifiers(e) {
    return MODIFIER_LABELS.filter(([prop]) => e[prop]).map(([, label]) => label);
  }

  function startRecording(id) {
    if (recording && recording.id === id) return;
    finishRecording();
    const r = rows.get(id);
    r.errorText = '';
    recording = { id, mods: [], rejected: '', busy: false };
    api.setRecording(true);
    $('#hk-list').classList.add('is-recording');
    document.body.classList.add('recording');
    renderRow(id);
    r.change.focus({ preventScroll: true });
    announce(`Recording a shortcut for ${r.action.title}. Press the keys. Escape cancels, Backspace clears.`);
  }

  function finishRecording() {
    if (!recording) return;
    const { id } = recording;
    recording = null;
    api.setRecording(false);
    $('#hk-list').classList.remove('is-recording');
    document.body.classList.remove('recording');
    rows.get(id).errorText = '';
    renderRow(id);
  }

  function reject(message, accel) {
    rows.get(recording.id).errorText = message;
    recording.rejected = accel;
    recording.mods = [];
    renderRow(recording.id);
    announce(message);
  }

  async function commit(accel) {
    const { id } = recording;
    const r = rows.get(id);
    recording.busy = true;
    const res = await callApi(() => api.setHotkey(id, accel), 'Could not save this shortcut.');
    const stillHere = recording && recording.id === id;
    if (res.ok) {
      r.errorText = '';
      if (stillHere) finishRecording();
      apply(res.settings);
      flash(r.row, 'saved');
      announce(accel ? `${r.action.title}: ${Keys.display(accel)}` : `${r.action.title}: no shortcut`);
      return;
    }
    if (!stillHere) return;
    recording.busy = false;
    reject(res.error, accel);
  }

  function onRecordKeyDown(e) {
    if (!recording) return;
    e.preventDefault();
    e.stopPropagation();
    if (recording.busy || e.repeat) return;

    if (NON_KEYS.has(e.key) || /^(Control|Alt|Shift|Meta|OS)(Left|Right)$/.test(e.code)) {
      recording.mods = heldModifiers(e);
      renderRow(recording.id);
      return;
    }
    const accel = Keys.fromKeyboardEvent(e);
    recording.mods = [];
    if (!accel) return reject('This key cannot be used in a shortcut.', '');
    if (accel === 'Esc') return finishRecording();
    if (accel === 'Backspace') return commit('');

    const action = rows.get(recording.id).action;
    const problem = Keys.validate(accel, { global: !!action.global });
    if (problem) return reject(problem, accel);
    if (accel === bindingOf(action.id)) return finishRecording();
    commit(accel);
  }

  function onRecordKeyUp(e) {
    if (!recording) return;
    e.preventDefault();
    e.stopPropagation();
    if (!recording.mods.length) return;
    recording.mods = heldModifiers(e);
    renderRow(recording.id);
  }

  async function resetRow(id) {
    finishRecording();
    const r = rows.get(id);
    const res = await callApi(() => api.setHotkey(id, defaultOf(id)), 'Could not reset this shortcut.');
    if (res.ok) {
      r.errorText = '';
      apply(res.settings);
      flash(r.row, 'saved');
    } else {
      r.errorText = res.error;
      renderRow(id);
      announce(r.errorText);
    }
    r.change.focus();
  }

  function searchText(action) {
    const accel = bindingOf(action.id);
    return [action.title, action.group, accel, Keys.display(accel),
      action.global ? 'works in any app global' : ''].join(' ').toLowerCase();
  }

  function applySearch() {
    const query = $('#hk-search').value.trim();
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    let anyVisible = false;
    for (const group of $$('.hk-group')) {
      let visible = 0;
      for (const row of group.querySelectorAll('.hk-row')) {
        const text = searchText(rows.get(row.dataset.id).action);
        const show = terms.every(t => text.includes(t));
        row.hidden = !show;
        if (show) visible++;
      }
      group.hidden = !visible;
      if (visible) anyVisible = true;
    }
    $('#hk-empty').hidden = anyVisible;
    $('#hk-empty-query').textContent = query;
    if (recording && rows.get(recording.id).row.hidden) finishRecording();
  }

  function init(applySettings) {
    apply = applySettings;
    buildHotkeys();

    const search = $('#hk-search');
    search.addEventListener('input', applySearch);
    search.addEventListener('focus', finishRecording);
    search.addEventListener('keydown', e => {
      if (e.key === 'Escape' && search.value) {
        e.preventDefault();
        search.value = '';
        applySearch();
      }
    });

    $('#hk-reset-all').addEventListener('click', async () => {
      finishRecording();
      const confirmed = await confirmDialog({
        title: 'Reset all shortcuts?',
        message: 'Every shortcut goes back to its default. Shortcuts you added yourself are removed.',
        ok: 'Reset all',
      });
      if (!confirmed) {
        $('#hk-reset-all').focus();
        return;
      }
      const next = await api.resetHotkeys();
      for (const r of rows.values()) r.errorText = '';
      apply(next);
      announce('All shortcuts are back to their defaults.');
    });

    // Capture phase so no button or input reacts to keys meant for the recorder.
    window.addEventListener('keydown', onRecordKeyDown, true);
    window.addEventListener('keyup', onRecordKeyUp, true);
    window.addEventListener('blur', finishRecording);
    document.addEventListener('pointerdown', e => {
      if (recording && !rows.get(recording.id).row.contains(e.target)) finishRecording();
    }, true);

    document.addEventListener('keydown', e => {
      if (recording || $('.nav-item.active').dataset.section !== 'hotkeys') return;
      const typing = e.target instanceof HTMLInputElement && e.target.type !== 'checkbox';
      const find = ((Keys.IS_MAC ? e.metaKey : e.ctrlKey) && e.code === 'KeyF') || (e.key === '/' && !typing);
      if (!find) return;
      e.preventDefault();
      search.focus();
      search.select();
    });
  }

  window.HFSettings.hotkeys = { init, render, stop: finishRecording };
})();
