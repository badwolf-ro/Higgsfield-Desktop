// DOM helpers and line icons for the tab UI's scripts: window.HFDom.
(() => {
  'use strict';

  // Buttons are type="button": the prompt dialog is a form, and only its OK button may submit it.
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (tag === 'button') node.type = 'button';
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  const ICONS = {
    back: ['M19 12H5', 'M11 18l-6-6 6-6'],
    forward: ['M5 12h14', 'M13 6l6 6-6 6'],
    reload: ['M20 11a8 8 0 1 0-2.34 5.66', 'M20 4v7h-7'],
    plus: ['M12 5v14', 'M5 12h14'],
    close: ['M7 7l10 10', 'M17 7L7 17'],
    chevron: ['M7 10l5 5 5-5'],
    layout: ['M4 5h16v14H4z', 'M10 5v14', 'M10 12h10'],
    lock: ['M6 11h12v9H6z', 'M8.5 11V8a3.5 3.5 0 0 1 7 0v3'],
    unlock: ['M6 11h12v9H6z', 'M8.5 11V8a3.5 3.5 0 0 1 6.8-1.2'],
    download: ['M12 4v11', 'M7 11l5 5 5-5', 'M5 20h14'],
    explore: ['M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18', 'M15.5 8.5l-2 5-5 2 2-5z'],
    image: ['M4 5h16v14H4z', 'M4 16l5-5 4 4 3-3 4 4', 'M15.5 9h.01'],
    video: ['M3 6h12v12H3z', 'M15 10l6-3.5v11L15 14'],
    audio: ['M4 10v4', 'M8 7v10', 'M12 4v16', 'M16 8v8', 'M20 11v2'],
    cinema: ['M4 9h16v11H4z', 'M4 9l2.5-4.5h14L18 9', 'M10 9l2.5-4.5', 'M15.5 9L18 4.5'],
    canvas: ['M4 4h7v7H4z', 'M13 4h7v4h-7z', 'M13 10h7v10h-7z', 'M4 13h7v7H4z'],
    supercomputer: ['M7 7h10v10H7z', 'M10 3v4', 'M14 3v4', 'M10 17v4', 'M14 17v4', 'M3 10h4', 'M3 14h4', 'M17 10h4', 'M17 14h4'],
    effects: ['M11 3l1.8 4.7 4.7 1.8-4.7 1.8L11 16l-1.8-4.7-4.7-1.8 4.7-1.8z', 'M18.5 14.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z'],
    marketing: ['M4 10v4h3l8 4.5v-13L7 10z', 'M18.5 9a4 4 0 0 1 0 6'],
    community: ['M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z', 'M2.5 20a6.5 6.5 0 0 1 13 0', 'M16 4.5a3.5 3.5 0 0 1 0 6.5', 'M18 14.2a6.5 6.5 0 0 1 3.5 5.8'],
    dot: ['M12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6'],
    check: ['M5 12.5l4.5 4.5L19 7.5'],
    pin: ['M9 4h6', 'M10 4v5l-3 4h10l-3-4V4', 'M12 13v7'],
    search: ['M11 4a7 7 0 1 0 0 14a7 7 0 1 0 0-14', 'M16 16l4 4'],
    folder: ['M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z'],
    rename: ['M5 19h3.5L18.2 9.3a2.1 2.1 0 0 0-3-3L5.5 16v3z', 'M13.5 8l3 3'],
    claude: ['M12 3v18', 'M3 12h18', 'M5.6 5.6l12.8 12.8', 'M18.4 5.6L5.6 18.4'],
    sliders: ['M4 7h10', 'M18 7h2', 'M4 17h4', 'M12 17h8', 'M16 5a2 2 0 1 0 0 4a2 2 0 1 0 0-4', 'M10 15a2 2 0 1 0 0 4a2 2 0 1 0 0-4'],
  };

  function icon(name) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', 'hf-icon');
    for (const d of ICONS[name] || ICONS.dot) {
      const path = document.createElementNS(NS, 'path');
      path.setAttribute('d', d);
      svg.appendChild(path);
    }
    return svg;
  }

  window.HFDom = { el, icon };
})();
