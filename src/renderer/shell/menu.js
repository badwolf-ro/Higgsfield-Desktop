// Popup menus under a toolbar or tab header button: window.HFMenu.
// A builder fills one with add(text, onClick, opts), label(text, opts), separator() and search(placeholder);
// `refreshing` is true when an open menu is rebuilt. A checkable item leaves the menu open.
(() => {
  'use strict';

  const { el, icon } = window.HFDom;
  let activeMenu = null; // { element, anchor, build, align, dispose }
  let menuQuery = ''; // the search box text, kept while the menu is rebuilt

  function toggleMenu(anchor, build, align) {
    const same = activeMenu && activeMenu.anchor === anchor;
    closeMenu();
    menuQuery = '';
    if (!same) openMenu(anchor, build, align);
  }

  // Everything in a menu that takes keyboard focus, in order.
  function focusables(menu) {
    return [...menu.querySelectorAll('.hf-menu-search, .hf-menu-item:not(:disabled), .hf-menu-side')];
  }

  // Rebuilds the menu if `build` is the one open, keeping keyboard focus on the same item.
  function refreshMenu(build) {
    if (!activeMenu || activeMenu.build !== build) return;
    const { anchor, align, element } = activeMenu;
    const focusIndex = focusables(element).indexOf(document.activeElement);
    closeMenu();
    openMenu(anchor, build, align, focusIndex < 0 ? null : focusIndex, true);
  }

  // Hides the items that do not match the search box, and the group labels with them.
  function filterMenu(menu, query) {
    const q = query.trim().toLowerCase();
    let shown = 0;
    for (const item of menu.querySelectorAll('[data-filter]')) {
      const match = !q || item.dataset.filter.toLowerCase().includes(q);
      (item.closest('.hf-menu-row') || item).hidden = !match;
      if (match) shown++;
    }
    for (const groupLabel of menu.querySelectorAll('.hf-menu-filter-group')) groupLabel.hidden = !!q;
    menu.querySelector('.hf-menu-none').hidden = !q || shown > 0;
  }

  // focusIndex: of focusables(menu); null focuses the search box, or else the first item.
  function openMenu(anchor, build, align, focusIndex = null, refreshing = false) {
    const menu = el('div', 'hf-menu');
    menu.setAttribute('role', 'menu');
    let searchBox = null;
    build({
      // opts: { disabled, icon, lead (node), checked, current, title, hint (quiet text at the end),
      //         filter (search text), side: { icon, label, on, onClick } (a small button at the end of the row) }
      add: (text, onClick, opts = {}) => {
        const item = el('button', 'hf-menu-item');
        const checkable = opts.checked !== undefined;
        item.setAttribute('role', checkable ? 'menuitemcheckbox' : 'menuitem');
        item.disabled = !!opts.disabled;
        if (opts.title) item.title = opts.title;
        if (opts.filter) item.dataset.filter = opts.filter;
        if (opts.current) item.classList.add('hf-current');
        if (opts.lead) item.appendChild(el('span', 'hf-menu-lead')).appendChild(opts.lead);
        else if (opts.icon) item.appendChild(icon(opts.icon));
        item.appendChild(el('span', 'hf-menu-text', text));
        if (opts.hint) item.appendChild(el('span', 'hf-menu-hint', opts.hint));
        if (checkable) {
          item.setAttribute('aria-checked', String(!!opts.checked));
          const check = icon('check');
          check.classList.add('hf-menu-check');
          item.appendChild(check);
        }
        item.addEventListener('click', e => {
          if (!checkable) closeMenu();
          if (onClick) onClick(e);
        });
        if (!opts.side) {
          menu.appendChild(item);
          return;
        }
        const row = el('div', 'hf-menu-row');
        const side = el('button', 'hf-menu-side');
        side.title = opts.side.label;
        side.setAttribute('aria-label', opts.side.label + ': ' + text);
        side.setAttribute('aria-pressed', String(!!opts.side.on));
        side.appendChild(icon(opts.side.icon));
        side.tabIndex = -1;
        side.addEventListener('click', opts.side.onClick);
        row.append(item, side);
        menu.appendChild(row);
      },
      label: (text, opts = {}) => menu.appendChild(el('div', 'hf-menu-label' + (opts.filterGroup ? ' hf-menu-filter-group' : ''), text)),
      separator: () => menu.appendChild(el('div', 'hf-menu-separator')),
      refreshing,
      search: placeholder => {
        const box = el('label', 'hf-menu-search-box');
        searchBox = el('input', 'hf-menu-search');
        searchBox.type = 'search';
        searchBox.placeholder = placeholder;
        searchBox.spellcheck = false;
        searchBox.setAttribute('aria-label', placeholder);
        searchBox.value = menuQuery;
        searchBox.addEventListener('input', () => {
          menuQuery = searchBox.value;
          filterMenu(menu, searchBox.value);
        });
        searchBox.addEventListener('keydown', e => {
          if (e.key !== 'Enter') return;
          e.preventDefault();
          const first = items().find(i => i.dataset.filter);
          if (first) first.click();
        });
        box.append(icon('search'), searchBox);
        menu.append(box, el('div', 'hf-menu-label hf-menu-none', 'No matching projects'));
      },
    });
    if (searchBox) filterMenu(menu, searchBox.value);

    const box = anchor.getBoundingClientRect();
    menu.style.top = Math.round(box.bottom + 4) + 'px';
    if (align === 'left') menu.style.left = Math.round(box.left) + 'px';
    else menu.style.right = Math.round(document.documentElement.clientWidth - box.right) + 'px';
    document.body.appendChild(menu);
    anchor.setAttribute('aria-expanded', 'true');
    anchor.classList.add('hf-open');
    document.body.classList.add('hf-menu-open');

    const items = () => [...menu.querySelectorAll('.hf-menu-item:not(:disabled)')].filter(i => !i.closest('[hidden]'));
    // Up and Down move between items; Right reaches a row's pin and Left goes back; P toggles it.
    const onKey = e => {
      const active = document.activeElement;
      const row = active.closest('.hf-menu-row');
      const inSearch = active === searchBox;
      if (e.key === 'Escape') {
        e.preventDefault();
        closeMenu();
        anchor.focus();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const list = items();
        const from = row ? row.querySelector('.hf-menu-item') : active;
        const i = list.indexOf(from);
        const next = e.key === 'ArrowDown' ? i + 1 : (i < 0 ? 0 : i) - 1;
        if (list.length) list[(next + list.length) % list.length].focus();
      } else if (row && !inSearch && e.key === 'ArrowRight') {
        e.preventDefault();
        row.querySelector('.hf-menu-side').focus();
      } else if (row && !inSearch && e.key === 'ArrowLeft') {
        e.preventDefault();
        row.querySelector('.hf-menu-item').focus();
      } else if (row && !inSearch && (e.key === 'p' || e.key === 'P') && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        row.querySelector('.hf-menu-side').click();
      }
    };
    const onDown = e => {
      if (!menu.contains(e.target) && !anchor.contains(e.target)) closeMenu();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('blur', closeMenu);
    activeMenu = {
      element: menu,
      anchor,
      build,
      align,
      dispose: () => {
        window.removeEventListener('keydown', onKey, true);
        window.removeEventListener('pointerdown', onDown, true);
        window.removeEventListener('blur', closeMenu);
      },
    };
    const target = focusIndex === null ? searchBox || items()[0] : focusables(menu)[focusIndex] || items()[0];
    if (target) target.focus();
  }

  function closeMenu() {
    const menu = activeMenu;
    if (!menu) return;
    activeMenu = null;
    menu.dispose();
    menu.element.remove();
    menu.anchor.setAttribute('aria-expanded', 'false');
    menu.anchor.classList.remove('hf-open');
    document.body.classList.remove('hf-menu-open');
  }

  window.HFMenu = { toggleMenu, openMenu, closeMenu, refreshMenu };
})();
