// The Claude · Higgsfield MCP view: what Claude Code is waiting for an OK on, and its Higgsfield MCP calls.
// One module, mounted in two places: a panel docked among the tabs (shell) and its own window
// (claude/index.html). window.HFClaude.mount(root, api, { docked }) -> { dispose(), setDocked(bool) }.
// `api` is window.hf.claude in the shell and window.claudeApi in the window; both have the same calls.
(function () {
  'use strict';

  // ---------- helpers ----------

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = String(text);
    return node;
  }

  function button(className, text, onClick, title) {
    const b = el('button', className, text);
    b.type = 'button';
    if (title) b.title = title;
    b.addEventListener('click', e => { e.stopPropagation(); onClick(e); });
    return b;
  }

  function lastPart(cwd) {
    const parts = String(cwd || '').replace(/\\/g, '/').split('/').filter(Boolean);
    return parts.length ? parts[parts.length - 1] : '';
  }

  function clock(t) {
    const d = new Date(t);
    const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return d.toDateString() === new Date().toDateString()
      ? time : d.toLocaleDateString([], { day: 'numeric', month: 'short' }) + ' ' + time;
  }

  function duration(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    const m = Math.floor(s / 60);
    return m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : `${m}:${String(s % 60).padStart(2, '0')}`;
  }

  function ago(t) {
    const s = (Date.now() - t) / 1000;
    if (s < 60) return 'just now';
    if (s < 3600) return Math.floor(s / 60) + ' min ago';
    if (s < 86400) return Math.floor(s / 3600) + ' h ago';
    return clock(t);
  }

  const shortId = id => String(id || '').slice(0, 8);

  // "seedance_2_5" -> "Seedance 2.5", "nano_banana_2_1" -> "Nano Banana 2.1", "gpt_image_2" -> "GPT Image 2"
  const UPPER = new Set(['gpt', 'ai', 'hd', 'sd', 'xl', 'mj', 'v2', 'v3']);
  function modelLabel(model) {
    if (!model) return '';
    return String(model)
      .replace(/(\d)_(\d)/g, '$1.$2')
      .split(/[_\s]+/)
      .filter(Boolean)
      .map(w => (UPPER.has(w.toLowerCase()) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1)))
      .join(' ');
  }

  const LABELS = {
    generate_image: 'Generate image',
    generate_video: 'Generate video',
    generate_audio: 'Generate audio',
    generate_image_batch: 'Generate images',
    generate_video_batch: 'Generate videos',
    generate_audio_batch: 'Generate audio',
    upscale_video: 'Upscale video',
    jobs_wait: 'Wait for jobs',
  };

  function toolLabel(tool) {
    const name = String(tool || '').split('__').pop();
    if (LABELS[name]) return LABELS[name];
    const t = name.replace(/_/g, ' ');
    return t.charAt(0).toUpperCase() + t.slice(1);
  }

  function isGeneration(entry) {
    return !!entry.approval || /^(generate_|upscale_|gpu_)/.test(entry.tool || '');
  }

  // The generations in a call's input: one for generate_*, one per request for a batch.
  function requestsOf(input) {
    const i = input && typeof input === 'object' ? input : {};
    if (Array.isArray(i.requests)) {
      return i.requests.map((r, n) => ({ index: r && r.index != null ? Number(r.index) : n, params: (r && r.params) || r || {} }));
    }
    if (i.params && typeof i.params === 'object') return [{ index: null, params: i.params }];
    return [{ index: null, params: i }];
  }

  // A reference's own name, from the line of the prompt that describes it:
  // "<<<image_1>>> — THE ALIEN, appearance reference only." -> "THE ALIEN".
  function referenceName(prompt, token) {
    for (const line of String(prompt || '').split('\n')) {
      const at = line.indexOf(token);
      if (at < 0 || line.slice(0, at).trim()) continue; // only a line the token opens
      const name = line.slice(at + token.length)
        .replace(/^[\s:—–-]+/, '')
        .replace(/^(is|shows|=)\s+/i, '')
        .replace(/^(an?|the)\s+(?=[a-z])/, '')
        .split(/[.,;:(]|\s[—–-]\s/)[0]
        .trim();
      if (name) return name.length > 44 ? name.slice(0, 43) + '…' : name;
    }
    return '';
  }

  // medias [{ role: 'image_references', value }] -> [{ kind: 'image', n: 1, token: '<<<image_1>>>', id, name }]
  function referencesOf(params) {
    const medias = Array.isArray(params.medias) ? params.medias : [];
    const count = {};
    return medias.map(m => {
      const role = String((m && m.role) || 'media');
      const kind = role.replace(/_references?$/, '').replace(/s$/, '') || 'media';
      count[kind] = (count[kind] || 0) + 1;
      const token = `<<<${kind}_${count[kind]}>>>`;
      return { kind, n: count[kind], token, role, id: (m && m.value) || '', name: referenceName(params.prompt, token) };
    });
  }

  // A prompt with its <<<image_1>>> tokens marked.
  function promptText(text) {
    const pre = el('div', 'hfc-prompt');
    for (const part of String(text || '').split(/(<<<[^<>\n]{1,40}>>>)/)) {
      if (!part) continue;
      pre.append(/^<<<.*>>>$/.test(part) ? el('mark', 'hfc-token', part) : document.createTextNode(part));
    }
    return pre;
  }

  const SHOWN = new Set(['prompt', 'medias', 'model', 'resolution', 'aspect_ratio', 'folder_id']);

  function chipText(key, value) {
    switch (key) {
      case 'duration': return value + 's';
      case 'count': return '×' + value;
      case 'draft': return value ? 'draft' : 'final';
      case 'bitrate_mode': return 'bitrate ' + value;
      case 'generate_audio': return value ? 'audio on' : 'audio off';
      default: return `${key.replace(/_/g, ' ')} ${value}`;
    }
  }

  // ---------- the view ----------

  function mount(root, api, options = {}) {
    let docked = !!options.docked;
    const entries = new Map(); // uid -> entry
    const expanded = new Set();
    const openPrompts = new Set(); // "rid" or "uid" whose prompt is shown
    const notes = new Map(); // rid -> the note typed for Claude
    let pending = [];
    let prefs = {};
    let bridge = {};
    let projects = {}; // Higgsfield project/folder id -> { name, color, url, ... }
    let filter = localStorage.getItem('hfc-filter') || 'gen';
    const disposers = [];

    // -- skeleton --
    const view = el('div', 'hfc');
    const top = el('header', 'hfc-top');
    const title = el('div', 'hfc-title');
    const mark = el('span', 'hfc-mark', '✱');
    const titleText = el('div');
    const bridgeLine = el('p', 'hfc-bridge', 'Waiting for Claude Code…');
    bridgeLine.addEventListener('click', () => api.openFolder());
    titleText.append(el('h1', null, 'Higgsfield MCP'), bridgeLine);
    title.append(mark, titleText);
    const placeButton = button('hfc-place', '', () => (docked ? api.popOut() : api.dock()));
    top.append(title, placeButton);

    const switches = el('div', 'hfc-switches');
    const SWITCHES = [
      ['approvals', 'Approve here', 'Claude Code asks for Higgsfield calls here instead of in the terminal. Off: it asks in the terminal, as before.'],
      ['popup', 'Pop up', 'Comes up when Claude asks, without taking the keyboard.'],
      ['notify', 'Notify', 'A system notification when Claude asks.'],
      ['pinned', 'On top', 'Keep the pop-out window above other windows.'],
    ];
    const inputs = {};
    for (const [key, label, hint] of SWITCHES) {
      const sw = el('label', 'hfc-switch');
      sw.title = hint;
      sw.dataset.key = key;
      const input = el('input');
      input.type = 'checkbox';
      input.addEventListener('change', async () => {
        prefs = (await api.setPref(key, input.checked)) || prefs;
        renderPrefs();
      });
      inputs[key] = input;
      sw.append(input, el('span', 'hfc-track'), el('span', null, label));
      switches.append(sw);
    }

    const pendingBox = el('section', 'hfc-pending');
    pendingBox.setAttribute('aria-label', 'Waiting for your OK');

    const activity = el('section', 'hfc-activity');
    const head = el('div', 'hfc-activity-head');
    const filters = el('div', 'hfc-filters');
    filters.setAttribute('role', 'radiogroup');
    const filterButtons = [['gen', 'Generations'], ['all', 'All calls']].map(([id, label]) => {
      const b = button('hfc-filter', label, () => { filter = id; localStorage.setItem('hfc-filter', id); renderList(); });
      b.dataset.filter = id;
      b.setAttribute('role', 'radio');
      filters.append(b);
      return b;
    });
    head.append(el('h2', null, 'Activity'), filters, button('hfc-link hfc-clear', 'Clear', () => api.clear(), 'Empty the list'));
    const list = el('ol', 'hfc-list');
    const empty = el('p', 'hfc-empty', 'No Higgsfield MCP calls yet. They show up here as Claude Code makes them.');
    activity.append(head, list, empty);

    view.append(top, switches, pendingBox, activity);
    root.replaceChildren(view);

    // -- project and references --

    function projectFor(folderId) {
      if (!folderId) return null;
      return projects[String(folderId).toLowerCase()] || { name: 'Folder ' + shortId(folderId), id: folderId, unknown: true };
    }

    function projectChip(folderId) {
      const p = projectFor(folderId);
      if (!p) return el('span', 'hfc-muted', 'none (no folder)');
      const chip = el(p.url ? 'button' : 'span', 'hfc-project' + (p.unknown ? ' hfc-unknown' : ''));
      if (window.HFBadge && !p.unknown) {
        const { text, bg, fg } = window.HFBadge.badge(p);
        const badge = el('i', 'hfc-badge', text);
        badge.style.background = bg;
        badge.style.color = fg;
        chip.append(badge);
      }
      chip.append(el('span', null, p.name));
      chip.title = p.unknown ? `Higgsfield folder ${folderId}\nNot one of the projects this app has seen.` : `Open ${p.name} in a tab`;
      if (p.url) {
        chip.type = 'button';
        chip.addEventListener('click', e => { e.stopPropagation(); api.openUrl(p.url); });
      }
      return chip;
    }

    function referenceList(params) {
      const refs = referencesOf(params);
      if (!refs.length) return el('span', 'hfc-muted', 'none');
      const ul = el('ul', 'hfc-refs');
      for (const r of refs) {
        const li = el('li', 'hfc-ref');
        li.append(el('span', 'hfc-ref-kind hfc-kind-' + r.kind, `${r.kind} ${r.n}`));
        li.append(el('span', 'hfc-ref-name' + (r.name ? '' : ' hfc-muted'), r.name || 'unnamed'));
        li.append(el('span', 'hfc-ref-id', shortId(r.id)));
        li.title = `${r.token}  ${r.role}\n${r.id}`;
        ul.append(li);
      }
      return ul;
    }

    // Project, model, resolution, aspect ratio and references of one generation.
    function facts(params, { project = true } = {}) {
      const dl = el('dl', 'hfc-facts');
      const row = (label, value) => {
        dl.append(el('dt', null, label));
        const dd = el('dd');
        dd.append(typeof value === 'string' ? el('span', value ? '' : 'hfc-muted', value || '—') : value);
        dl.append(dd);
      };
      if (project) row('Project', projectChip(params.folder_id));
      row('Model', modelLabel(params.model));
      row('Resolution', params.resolution ? String(params.resolution) : '');
      row('Aspect ratio', params.aspect_ratio ? String(params.aspect_ratio) : '');
      row('References', referenceList(params));
      return dl;
    }

    function summaryFacts(reqs) {
      const box = el('div', 'hfc-gens');
      const folders = new Set(reqs.map(r => r.params.folder_id || ''));
      if (reqs.length === 1) {
        box.append(facts(reqs[0].params));
        return box;
      }
      if (folders.size === 1) {
        const dl = el('dl', 'hfc-facts');
        dl.append(el('dt', null, 'Project'));
        const dd = el('dd');
        dd.append(projectChip(reqs[0].params.folder_id));
        dl.append(dd);
        box.append(dl);
      }
      reqs.forEach((r, i) => {
        const block = el('div', 'hfc-gen');
        block.append(el('div', 'hfc-gen-index', `Request ${i + 1} of ${reqs.length}`), facts(r.params, { project: folders.size > 1 }));
        box.append(block);
      });
      return box;
    }

    // Behind "Show prompt": the context, every other setting and the prompt(s).
    function promptBox(key, input, reqs) {
      const box = el('div', 'hfc-more');
      const toggle = button('hfc-link hfc-more-toggle', '', () => {
        if (openPrompts.has(key)) openPrompts.delete(key); else openPrompts.add(key);
        fill();
      });
      const body = el('div', 'hfc-more-body');
      box.append(toggle, body);
      const fill = () => {
        const open = openPrompts.has(key);
        toggle.textContent = open ? 'Hide prompt' : 'Show prompt and other settings';
        body.replaceChildren();
        body.hidden = !open;
        if (!open) return;
        if (input && input.context) body.append(el('p', 'hfc-context', input.context));
        reqs.forEach((r, i) => {
          if (reqs.length > 1) body.append(el('div', 'hfc-gen-index', `Request ${i + 1}`));
          const chips = el('div', 'hfc-chips');
          for (const k of Object.keys(r.params).sort()) {
            const v = r.params[k];
            if (SHOWN.has(k) || v == null || v === '' || typeof v === 'object') continue;
            const chip = el('span', 'hfc-chip', chipText(k, v));
            chip.title = `${k}: ${v}`;
            chips.append(chip);
          }
          if (chips.childElementCount) body.append(chips);
          if (r.params.prompt) {
            const ph = el('div', 'hfc-prompt-head');
            ph.append(el('span', 'hfc-muted', `${String(r.params.prompt).length.toLocaleString()} characters`),
              button('hfc-link', 'Copy', () => api.copy(r.params.prompt)));
            body.append(ph, promptText(r.params.prompt));
          }
        });
      };
      fill();
      return box;
    }

    // ---------- waiting for an OK ----------

    function renderPending() {
      const focusedRid = document.activeElement && document.activeElement.dataset && document.activeElement.dataset.rid;
      pendingBox.replaceChildren(...pending.map(pendingCard));
      pendingBox.hidden = !pending.length;
      view.classList.toggle('hfc-has-pending', pending.some(p => !p.answered));
      if (focusedRid) {
        const note = pendingBox.querySelector(`textarea[data-rid="${focusedRid}"]`);
        if (note) { note.focus(); note.setSelectionRange(note.value.length, note.value.length); }
      }
      if (options.onWaiting) options.onWaiting(pending.filter(p => !p.answered).length);
    }

    function pendingCard(p) {
      const card = el('article', 'hfc-card' + (p.answered ? ' hfc-answered' : ''));
      const input = p.input || {};
      const reqs = requestsOf(input);

      const ch = el('header', 'hfc-card-head');
      const name = el('div', 'hfc-card-title');
      name.append(el('span', 'hfc-ask-dot'), el('strong', null, toolLabel(p.tool) + (reqs.length > 1 ? ` ×${reqs.length}` : '')));
      const meta = el('div', 'hfc-card-meta');
      if (lastPart(p.cwd)) {
        const where = el('span', 'hfc-where', lastPart(p.cwd));
        where.title = 'Claude Code session in ' + p.cwd;
        meta.append(where);
      }
      const timer = el('span', 'hfc-timer');
      timer.dataset.since = p.seenAt;
      timer.dataset.until = p.seenAt + (Number(p.wait) || 900) * 1000;
      meta.append(timer);
      ch.append(name, meta);
      card.append(ch, summaryFacts(reqs), promptBox(p.rid, input, reqs));

      const foot = el('footer', 'hfc-card-foot');
      if (p.answered) {
        foot.append(el('span', 'hfc-muted', p.answered === 'allow' ? 'Allowed. The MCP is sending it…' : 'Denied. Claude has been told.'));
      } else {
        const note = el('textarea', 'hfc-note');
        note.rows = 1;
        note.placeholder = 'Note with Deny (optional)';
        note.dataset.rid = p.rid;
        note.value = notes.get(p.rid) || '';
        note.addEventListener('input', () => notes.set(p.rid, note.value));
        const error = el('span', 'hfc-error');
        const answer = async behavior => {
          foot.querySelectorAll('button').forEach(b => { b.disabled = true; });
          const result = await api.decide(p.rid, behavior, behavior === 'deny' ? note.value : '');
          if (!result || !result.ok) {
            error.textContent = (result && result.error) || 'Could not answer.';
            foot.querySelectorAll('button').forEach(b => { b.disabled = false; });
          } else {
            notes.delete(p.rid);
          }
        };
        const actions = el('div', 'hfc-actions');
        actions.append(
          button('hfc-btn hfc-deny', 'Deny', () => answer('deny'), 'Claude is told no, with your note.'),
          button('hfc-btn hfc-allow', 'Allow', () => answer('allow'), 'The MCP sends it to Higgsfield.'),
        );
        foot.append(note, error, actions);
      }
      card.append(foot);
      return card;
    }

    // ---------- activity ----------

    const APPROVAL = {
      waiting: ['Waiting for you', 'hfc-st-wait'],
      terminal: ['Asked in terminal', 'hfc-st-muted'],
      allowed: ['Allowed', 'hfc-st-ok'],
      'allowed-terminal': ['Allowed in terminal', 'hfc-st-ok'],
      denied: ['Denied', 'hfc-st-bad'],
      'denied-terminal': ['Denied in terminal', 'hfc-st-bad'],
      expired: ['No answer here: asked in terminal', 'hfc-st-muted'],
      withdrawn: ['Cancelled', 'hfc-st-muted'],
    };

    const JOB_STATES = {
      completed: ['done', 'hfc-st-ok'],
      failed: ['failed', 'hfc-st-bad'],
      nsfw: ['blocked: content filter', 'hfc-st-bad'],
      ip_detected: ['blocked: protected content', 'hfc-st-bad'],
      canceled: ['canceled', 'hfc-st-muted'],
      cancelled: ['canceled', 'hfc-st-muted'],
    };

    function statusChips(entry) {
      const row = el('span', 'hfc-status');
      if (entry.approval && APPROVAL[entry.approval]) {
        const [text, cls] = APPROVAL[entry.approval];
        row.append(el('span', 'hfc-st ' + cls, text));
      }
      if (entry.result === 'failed') row.append(el('span', 'hfc-st hfc-st-bad', 'Failed'));
      else if (entry.result === 'done' && !entry.approval) row.append(el('span', 'hfc-st hfc-st-plain', 'Done'));
      return row;
    }

    function jobRow(jobs) {
      if (!jobs.length) return null;
      const row = el('div', 'hfc-jobs');
      for (const job of jobs) {
        const [text, cls] = JOB_STATES[job.status] || [String(job.status || 'queued').replace(/_/g, ' '), 'hfc-st-run'];
        const chip = el('span', 'hfc-job ' + cls);
        chip.append(el('span', 'hfc-job-dot'), el('span', null, `${shortId(job.id)} ${text}`));
        chip.title = `Job ${job.id}${job.model ? ' · ' + job.model : ''}${job.error ? '\n' + job.error : ''}`;
        if (job.url) chip.append(button('hfc-link', 'Open', () => api.openUrl(job.url), job.url));
        row.append(chip);
      }
      return row;
    }

    // "Seedance 2.5 · 480p · 16:9 · 2 references" for a generation; the scalar inputs otherwise.
    function shortLine(entry, reqs) {
      const p = (reqs[0] && reqs[0].params) || {};
      if (p.model || p.prompt) {
        const refs = referencesOf(p).length;
        return [modelLabel(p.model), p.resolution, p.aspect_ratio, refs ? `${refs} reference${refs > 1 ? 's' : ''}` : '']
          .filter(Boolean).join(' · ');
      }
      return Object.entries(entry.input || {}).filter(([, v]) => v != null && typeof v !== 'object')
        .map(([k, v]) => `${k}: ${v}`).join(' · ').slice(0, 160);
    }

    function row(entry) {
      const li = el('li', 'hfc-row' + (expanded.has(entry.uid) ? ' hfc-open' : '') + (isGeneration(entry) ? '' : ' hfc-minor'));
      li.dataset.uid = entry.uid;
      const reqs = requestsOf(entry.input);
      const first = (reqs[0] && reqs[0].params) || {};

      const line = el('div', 'hfc-row-line');
      const time = el('span', 'hfc-time', clock(entry.t));
      time.title = new Date(entry.t).toLocaleString() + (entry.cwd ? '\nClaude Code in ' + entry.cwd : '');
      line.append(time, el('span', 'hfc-tool', toolLabel(entry.tool) + (reqs.length > 1 ? ` ×${reqs.length}` : '')), statusChips(entry));
      if (first.folder_id) line.append(projectChip(first.folder_id));
      li.append(line);

      const text = shortLine(entry, reqs);
      if (text) li.append(el('div', 'hfc-row-sub', text));
      if (entry.decision && entry.decision.message) li.append(el('div', 'hfc-row-note', 'Note: ' + entry.decision.message));
      const jobs = jobRow(entry.jobs || []);
      if (jobs) li.append(jobs);
      if (entry.error && entry.result === 'failed') li.append(el('div', 'hfc-row-error', entry.error.slice(0, 300)));

      if (expanded.has(entry.uid)) li.append(details(entry, reqs));
      li.addEventListener('click', e => {
        if (window.getSelection().toString() || e.target.closest('.hfc-details')) return;
        if (expanded.has(entry.uid)) expanded.delete(entry.uid); else expanded.add(entry.uid);
        li.replaceWith(row(entries.get(entry.uid)));
      });
      return li;
    }

    function details(entry, reqs) {
      const box = el('div', 'hfc-details');
      const generation = reqs.some(r => r.params && (r.params.model || r.params.prompt));
      if (generation) {
        box.append(summaryFacts(reqs), promptBox(entry.uid, entry.input, reqs));
      }
      const raw = (label, text, open) => {
        const d = el('details', 'hfc-raw');
        d.open = !!open;
        d.append(el('summary', null, label), el('pre', null, text));
        box.append(d);
      };
      raw('Input', JSON.stringify(entry.input, null, 2));
      if (entry.resp) {
        let pretty = entry.resp;
        try { pretty = JSON.stringify(JSON.parse(entry.resp), null, 2); } catch { /* not JSON */ }
        raw('Response' + (entry.ms ? ` · ${(entry.ms / 1000).toFixed(1)} s` : ''), pretty);
      }
      if (entry.error) raw('Error', entry.error, true);
      box.append(el('p', 'hfc-ids hfc-muted', [entry.cwd && 'Claude Code in ' + entry.cwd, entry.callId && 'call ' + entry.callId]
        .filter(Boolean).join(' · ')));
      return box;
    }

    const visible = entry => filter === 'all' || isGeneration(entry);

    function renderList() {
      const shown = [...entries.values()].filter(visible).sort((a, b) => b.t - a.t);
      list.replaceChildren(...shown.map(row));
      empty.hidden = shown.length > 0;
      for (const b of filterButtons) b.setAttribute('aria-checked', String(b.dataset.filter === filter));
    }

    function upsert(entry) {
      entries.set(entry.uid, entry);
      const old = list.querySelector(`li[data-uid="${entry.uid}"]`);
      if (!visible(entry)) { if (old) old.remove(); return; }
      if (old) old.replaceWith(row(entry)); else renderList();
    }

    // ---------- header ----------

    function renderPlace() {
      placeButton.textContent = docked ? 'Pop out' : 'Dock in app';
      placeButton.title = docked ? 'Move this panel to its own window' : 'Put this back among the app\'s tabs';
      view.classList.toggle('hfc-docked', docked);
    }

    function renderPrefs() {
      for (const key of Object.keys(inputs)) inputs[key].checked = !!prefs[key];
      view.classList.toggle('hfc-approvals-off', !prefs.approvals);
      renderBridge();
    }

    function renderBridge() {
      const last = bridge.lastEventAt || Math.max(0, ...[...entries.values()].map(e => e.updated || e.t));
      bridgeLine.textContent = [
        prefs.approvals ? 'Claude Code asks here' : 'Approvals off: Claude Code asks in the terminal',
        last ? 'last call ' + ago(last) : 'no calls yet',
      ].join(' · ');
      bridgeLine.title = 'Folder shared with the Claude Code hook:\n' + (bridge.dir || '') + '\nClick to open it.';
    }

    function tick() {
      const now = Date.now();
      for (const t of view.querySelectorAll('.hfc-timer')) {
        const until = Number(t.dataset.until);
        t.textContent = `waiting ${duration(now - Number(t.dataset.since))}`;
        t.title = until > now ? `If you don't answer, Claude asks in the terminal in ${duration(until - now)}` : '';
      }
      renderBridge();
    }

    function applyState(s) {
      entries.clear();
      for (const e of s.entries || []) entries.set(e.uid, e);
      pending = s.pending || [];
      prefs = s.prefs || {};
      bridge = s.bridge || {};
      projects = s.projects || {};
      renderPrefs();
      renderPending();
      renderList();
      tick();
    }

    disposers.push(
      api.onEntry(upsert),
      api.onPending(listValue => { pending = listValue || []; renderPending(); tick(); }),
      api.onBridge(b => { bridge = b || {}; renderBridge(); }),
      api.onProjects(p => { projects = p || {}; renderPending(); renderList(); }),
      api.onReset(s => { expanded.clear(); applyState(s || {}); }),
    );
    const timer = setInterval(tick, 1000);
    disposers.push(() => clearInterval(timer));
    renderPlace();
    api.getState().then(s => applyState(s || {}));

    return {
      setDocked(value) { docked = !!value; renderPlace(); },
      dispose() { for (const d of disposers) if (typeof d === 'function') d(); root.replaceChildren(); },
    };
  }

  window.HFClaude = { mount };
})();
