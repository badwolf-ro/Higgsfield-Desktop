// Helpers the Settings page scripts share, as window.HFSettings; hotkeys.js and lists.js add their pages to it.
(function () {
  'use strict';

  const $ = sel => document.querySelector(sel);
  const $$ = sel => Array.from(document.querySelectorAll(sel));

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function button(className, text) {
    const btn = el('button', className, text);
    btn.type = 'button';
    return btn;
  }

  function svg(markup) {
    const wrap = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    wrap.setAttribute('viewBox', '0 0 24 24');
    wrap.setAttribute('aria-hidden', 'true');
    for (const [tag, attrs] of markup) {
      const child = document.createElementNS('http://www.w3.org/2000/svg', tag);
      for (const [k, v] of Object.entries(attrs)) child.setAttribute(k, v);
      wrap.append(child);
    }
    return wrap;
  }

  let announceTimer = 0;
  function announce(text) {
    const live = $('#live');
    live.textContent = '';
    clearTimeout(announceTimer);
    announceTimer = setTimeout(() => { live.textContent = text; }, 30);
  }

  function confirmDialog({ title, message, ok, tone = 'primary' }) {
    const dialog = $('#confirm-dialog');
    $('#confirm-title').textContent = title;
    $('#confirm-desc').textContent = message;
    const okBtn = $('#confirm-ok');
    okBtn.textContent = ok;
    okBtn.className = 'btn btn-' + tone;
    dialog.returnValue = '';
    return new Promise(resolve => {
      dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok'), { once: true });
      dialog.showModal();
    });
  }

  function flash(node, className) {
    node.classList.remove(className);
    void node.offsetWidth; // restart the animation
    node.classList.add(className);
    setTimeout(() => node.classList.remove(className), 1600);
  }

  // Never rejects: a failure comes back as { ok: false, error }.
  async function callApi(call, failed = 'Something went wrong. Try again.') {
    try {
      return await call();
    } catch (err) {
      console.error(err);
      return { ok: false, error: failed };
    }
  }

  window.HFSettings = { $, $$, el, button, svg, announce, confirmDialog, flash, callApi };
})();
