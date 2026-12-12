// Settings window: the sections, General and Downloads, and startup; hotkeys.js and lists.js hold the other
// pages. The main process owns the settings; this page only renders what it sends back.
(function () {
  'use strict';

  const api = window.settingsApi;
  const Keys = window.HFKeys;
  const { $, $$, el, hotkeys, lists } = window.HFSettings;
  const SECTIONS = ['general', 'downloads', 'projects', 'workspaces', 'hotkeys'];

  function getPath(obj, path) {
    return path.split('.').reduce((o, k) => o[k], obj);
  }

  function patchFor(path, value) {
    return path.split('.').reduceRight((v, k) => ({ [k]: v }), value);
  }

  function showSection(name) {
    if (!SECTIONS.includes(name)) name = 'general';
    hotkeys.stop();
    const active = $('.nav-item.active');
    const changed = !active || active.dataset.section !== name;
    for (const btn of $$('.nav-item')) {
      const on = btn.dataset.section === name;
      btn.classList.toggle('active', on);
      if (on) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    }
    for (const page of $$('.page')) page.hidden = page.dataset.section !== name;
    if (changed) $('#content').scrollTop = 0;
  }

  function initNav() {
    const items = $$('.nav-item');
    items.forEach((btn, i) => {
      btn.addEventListener('click', () => showSection(btn.dataset.section));
      btn.addEventListener('keydown', e => {
        let next = null;
        if (e.key === 'ArrowDown') next = items[(i + 1) % items.length];
        else if (e.key === 'ArrowUp') next = items[(i - 1 + items.length) % items.length];
        else if (e.key === 'Home') next = items[0];
        else if (e.key === 'End') next = items[items.length - 1];
        if (!next) return;
        e.preventDefault();
        next.focus();
        showSection(next.dataset.section);
      });
    });
  }

  function initToggles() {
    for (const input of $$('input[data-setting]')) {
      input.addEventListener('change', async () => {
        const value = input.checked;
        try {
          apply(await api.update(patchFor(input.dataset.setting, value)));
        } catch (err) {
          console.error(err);
          input.checked = !value;
        }
      });
    }
    $('#choose-folder').addEventListener('click', async () => {
      const folder = await api.chooseDownloadFolder();
      if (folder) apply(await api.update({ downloads: { folder } }));
    });
    $('#open-folder').addEventListener('click', () => api.openDownloadFolder());
  }

  function apply(settings) {
    for (const input of $$('input[data-setting]')) input.checked = getPath(settings, input.dataset.setting);
    $('#folder-path').textContent = settings.downloads.folder;
    $('#folder-path').title = settings.downloads.folder;
    hotkeys.render(settings);
  }

  async function init() {
    // macOS wording (data-mac): the Dock instead of the tray and taskbar, Finder instead of Explorer.
    if (Keys.IS_MAC) {
      for (const node of $$('[data-mac]')) node.textContent = node.dataset.mac;
      $('[data-setting="menuBar.autoHide"]').closest('.row').hidden = true;
    }
    initNav();
    showSection(new URLSearchParams(location.search).get('section'));
    api.onShowSection(showSection);
    try {
      const state = await api.getState();
      initToggles();
      hotkeys.init(apply);
      lists.init(state);
      apply(state.settings);
      api.onChanged(apply);
    } catch (err) {
      console.error(err);
      const msg = el('p', 'load-error', 'Settings could not be loaded. Close this window and open it again.');
      $('#content').replaceChildren(msg);
    }
    document.body.classList.add('ready');
  }

  init();
})();
