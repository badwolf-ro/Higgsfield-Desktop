// "Claude · Higgsfield MCP": Claude Code's calls to the Higgsfield MCP, and the approvals it asks for.
//
// Claude Code's hooks (higgsfield-desk.py) and this app share one folder, so it works from WSL
// and macOS terminals alike, with no port to open:
//   app.json              this app's heartbeat: { pid, version, approvals, beat }
//   inbox/*.json          events from the hooks (ask, decided, expired, withdrawn, done, failed);
//                         read in name order, appended to the history and deleted
//   requests/<rid>.json   an approval Claude Code is waiting for, there only while its hook waits
//   decisions/<rid>.json  the answer written here: { rid, behavior: 'allow' | 'deny', message }
// While the app is closed, or approvals are off, the hooks leave Claude Code to ask in the terminal.
const { app, BrowserWindow, Notification, ipcMain, clipboard, screen } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./store');

const DIR = process.env.HIGGSFIELD_MCP_DIR || path.join(app.getPath('home'), '.higgsfield-mcp');
const INBOX = path.join(DIR, 'inbox');
const REQUESTS = path.join(DIR, 'requests');
const DECISIONS = path.join(DIR, 'decisions');
const HEARTBEAT = path.join(DIR, 'app.json');
const APP_LOG = path.join(DIR, 'logs', 'app.log'); // next to the hook's logs/hook.log
const LOG_MAX = 2 * 1024 * 1024;
// In userData, read once the app is ready (main.js may move userData to a test profile first).
const own = name => path.join(app.getPath('userData'), 'claude-mcp', name);
const PAGE = path.join(__dirname, '..', 'renderer', 'claude', 'index.html');
const PRELOAD = path.join(__dirname, '..', 'preload', 'claude.js');

const BEAT_MS = 5000;
const POLL_MS = 500;
const MAX_ENTRIES = 500;
const MAX_RESP = 6000; // characters of a response kept per call
// Approvals with a known answer, from the app or read from the terminal; nothing later overrides them.
const ANSWERED = new Set(['allowed', 'denied', 'allowed-terminal', 'denied-terminal']);
const HISTORY_MAX = 8e6; // bytes; trimmed to half on start
const LINK_MS = 2 * 60 * 60 * 1000; // a result is linked to an approval asked at most this long before

let opts = null;
let win = null;
let entries = []; // oldest first
let seq = 0;
const byRid = new Map(); // approval request id -> entry
const byCallId = new Map(); // tool_use_id -> entry
const jobs = new Map(); // job id -> { id, status, url, model, type }
const jobOwners = new Map(); // job id -> Set of entries
const pending = new Map(); // rid -> { request, seenAt, answered }
let lastEventAt = 0;
let timers = [];

// ---------- the log ----------

// One line per step: cards shown and why they went, clicks, events from the hooks, errors.
let quietLog = false; // while the history is replayed at start
function log(message) {
  if (quietLog) return;
  try {
    fs.mkdirSync(path.dirname(APP_LOG), { recursive: true });
    try { if (fs.statSync(APP_LOG).size > LOG_MAX) fs.renameSync(APP_LOG, APP_LOG + '.1'); } catch { /* new log */ }
    const d = new Date();
    const p = (n, w = 2) => String(n).padStart(w, '0');
    const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
    fs.appendFileSync(APP_LOG, `${stamp} [app ${process.pid}] ${message}\n`);
  } catch { /* logging never breaks the app */ }
}
const short = id => String(id || '').slice(0, 8);
function describeEvent(e) {
  const bits = [e.ev, toolName(e.tool || ''), e.rid && 'rid=' + short(e.rid), e.key && 'key=' + short(e.key),
    e.sid && 'sid=' + short(e.sid), e.via && 'via=' + e.via, e.by && 'by=' + e.by, e.behavior,
    e.error && 'error: ' + String(e.error).slice(0, 160)];
  return bits.filter(Boolean).join(' ');
}

// ---------- the shared folder ----------

function ensureDirs() {
  for (const d of [INBOX, REQUESTS, DECISIONS]) fs.mkdirSync(d, { recursive: true });
}

function writeAtomic(file, data) {
  const tmp = path.join(path.dirname(file), `.tmp-${crypto.randomBytes(6).toString('hex')}`);
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}

let beatError = '';
function beat() {
  try {
    ensureDirs();
    writeAtomic(HEARTBEAT, {
      pid: process.pid,
      version: app.getVersion(),
      approvals: !!opts.settings.get().claude.approvals,
      beat: Date.now(),
    });
    if (beatError) { log('heartbeat written again'); beatError = ''; }
  } catch (err) {
    console.warn('Claude bridge: no heartbeat:', err.message);
    if (beatError !== err.message) log('cannot write the heartbeat (hooks will ask in the terminal): ' + err.message);
    beatError = err.message;
  }
  checkHooksAlive();
}

// A waiting hook touches its request file every few seconds. One that has gone quiet for
// QUIET_BEATS heartbeats was killed without cleaning up (a crash, kill -9, WSL shut down): its card goes.
// Counted in heartbeats, not clock time, so a sleeping PC does not count as quiet.
const QUIET_BEATS = 4;
function checkHooksAlive() {
  for (const [rid, p] of pending) {
    if (!p.request.touch) continue; // from a hook that does not touch its file
    let mtime = 0;
    try { mtime = fs.statSync(path.join(REQUESTS, rid + '.json')).mtimeMs; } catch { continue; }
    if (mtime !== p.mtime) { p.mtime = mtime; p.quiet = 0; continue; }
    if (++p.quiet < QUIET_BEATS) continue;
    closeRequest(rid, `its hook stopped touching the request file for ${QUIET_BEATS} heartbeats (killed?)`);
    const e = { ev: 'withdrawn', rid, t: Date.now(), error: 'Claude Code stopped asking' };
    const changed = apply(e);
    if (changed.length) {
      appendHistory([e]);
      for (const entry of changed) send('claude:entry', view(entry));
    }
  }
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function listJson(dir) {
  try { return fs.readdirSync(dir).filter(n => n.endsWith('.json') && !n.startsWith('.')).sort(); } catch { return []; }
}

// ---------- calls ----------

// "mcp__claude_ai_Higgsfield__generate_video" -> "generate_video"
function toolName(tool) {
  const parts = String(tool || '').split('__');
  return parts[0] === 'mcp' && parts.length > 2 ? parts.slice(2).join('__') : String(tool || '');
}

function shortResp(text) {
  const s = String(text || '');
  return s.length > MAX_RESP ? s.slice(0, MAX_RESP) + '\n…' : s;
}

// Job ids and statuses in a response: generate_* returns { results: [{ id, status }] }, the batch
// tools and jobs_wait return { jobs: [{ job_id, status, result_url }] }.
function jobsIn(text) {
  let body;
  try { body = JSON.parse(text); } catch { return []; }
  if (!body || typeof body !== 'object') return [];
  const found = [];
  const add = j => {
    if (!j || typeof j !== 'object') return;
    const id = j.job_id || j.id;
    if (typeof id !== 'string' || !/^[0-9a-f-]{16,}$/i.test(id)) return;
    found.push({
      id,
      status: typeof j.status === 'string' ? j.status : null,
      url: typeof j.result_url === 'string' ? j.result_url : null,
      model: typeof j.model === 'string' ? j.model : null,
      type: typeof j.type === 'string' ? j.type : null,
      error: typeof j.error === 'string' ? j.error : null,
    });
  };
  for (const k of ['results', 'jobs', 'generations', 'items']) if (Array.isArray(body[k])) body[k].forEach(add);
  if (!found.length && (body.job_id || (body.id && body.status))) add(body);
  return found;
}

function newEntry(e) {
  const entry = {
    uid: 'c' + (++seq),
    t: e.t,
    sid: e.sid || '',
    cwd: e.cwd || '',
    tool: toolName(e.tool),
    key: e.key || '',
    input: e.input || null,
    approval: null, // waiting | terminal | allowed | denied | allowed-terminal | denied-terminal | expired | withdrawn
    decision: null, // { behavior, message, t }
    result: null, // done | failed
    resp: null,
    error: null,
    ms: null,
    callId: null,
    rid: null,
    jobIds: [],
    updated: e.t,
  };
  entries.push(entry);
  if (entries.length > MAX_ENTRIES) {
    const old = entries.shift();
    if (old.rid) byRid.delete(old.rid);
    if (old.callId) byCallId.delete(old.callId);
    for (const id of old.jobIds) {
      const owners = jobOwners.get(id);
      if (owners) { owners.delete(old); if (!owners.size) { jobOwners.delete(id); jobs.delete(id); } }
    }
  }
  return entry;
}

// The approval this result belongs to: same session and same call, asked recently, no result yet.
function openAsk(e) {
  for (let i = entries.length - 1; i >= 0; i--) {
    const x = entries[i];
    if (e.t - x.t > LINK_MS) break;
    if (x.sid === e.sid && x.key === e.key && x.approval && !x.result) return x;
  }
  return null;
}

function trackJobs(entry, found) {
  const changed = new Set();
  for (const j of found) {
    if (!entry.jobIds.includes(j.id)) entry.jobIds.push(j.id);
    if (!jobOwners.has(j.id)) jobOwners.set(j.id, new Set());
    jobOwners.get(j.id).add(entry);
    const job = jobs.get(j.id) || { id: j.id, status: null, url: null, model: null, type: null, error: null };
    for (const k of ['status', 'url', 'model', 'type', 'error']) if (j[k]) job[k] = j[k];
    jobs.set(j.id, job);
    for (const owner of jobOwners.get(j.id)) changed.add(owner);
  }
  return changed;
}

// Applies one event; returns the entries it changed.
function apply(e) {
  if (!e || typeof e !== 'object' || !e.ev) return [];
  const t = Number(e.t) || Date.now();
  e.t = t;
  let entry = null;
  let changed = new Set();
  switch (e.ev) {
    case 'ask':
      entry = newEntry(e);
      entry.approval = e.via === 'app' ? 'waiting' : 'terminal';
      if (e.rid) { entry.rid = e.rid; byRid.set(e.rid, entry); }
      break;
    case 'decided':
    case 'expired':
    case 'withdrawn':
      entry = byRid.get(e.rid);
      if (!entry) return [];
      if (e.ev === 'decided') {
        // The call ran before the app's answer arrived: the terminal answered first, and that stands.
        if (e.by !== 'terminal' && entry.result) {
          log(`answer from the app for rid=${short(e.rid)} ignored: its call had already run (the terminal answered first)`);
          break;
        }
        // by: 'terminal' is the hook reading the answer given in Claude Code's own prompt.
        const allow = e.behavior === 'allow';
        entry.approval = e.by === 'terminal'
          ? (allow ? 'allowed-terminal' : 'denied-terminal')
          : (allow ? 'allowed' : 'denied');
        entry.decision = { behavior: e.behavior, message: e.message || '', by: e.by || 'app', t };
      } else if (!ANSWERED.has(entry.approval)) {
        entry.approval = e.ev;
      } else {
        log(`${e.ev} for rid=${short(e.rid)} ignored: already answered (${entry.approval})`);
      }
      if (e.error) entry.error = e.error;
      break;
    case 'done':
    case 'failed': {
      entry = (e.id && byCallId.get(e.id)) || openAsk(e) || newEntry(e);
      if (e.id) { entry.callId = e.id; byCallId.set(e.id, entry); }
      if (!entry.input && e.input) entry.input = e.input;
      entry.result = e.ev;
      entry.ms = e.ms || null;
      // The call ran without an answer from the app, so it was allowed in the terminal.
      if (!ANSWERED.has(entry.approval) && entry.approval) entry.approval = 'allowed-terminal';
      // It ran, so nothing is left to answer: its card goes, even if its hook is still waiting.
      if (entry.rid) closeRequest(entry.rid, 'its call ran');
      if (e.ev === 'done') {
        entry.resp = shortResp(e.resp);
        changed = trackJobs(entry, jobsIn(e.resp));
      } else {
        entry.error = String(e.error || 'failed').slice(0, MAX_RESP);
      }
      break;
    }
    case 'job': { // from the app's own view of Higgsfield's job stream
      const owners = jobOwners.get(e.id);
      if (!owners) return [];
      changed = trackJobs([...owners][0], [{ id: e.id, status: e.status, url: e.url }]);
      break;
    }
    default:
      return [];
  }
  if (entry) { entry.updated = t; changed.add(entry); }
  return [...changed];
}

// What the window shows for an entry, with its jobs filled in.
function view(entry) {
  const { key: _k, ...rest } = entry;
  return { ...rest, jobs: entry.jobIds.map(id => jobs.get(id)).filter(Boolean) };
}

// The events kept in the history drop what an earlier event already holds.
function compact(e, entry) {
  const out = { ...e };
  if (out.input && entry && entry.input && (e.ev === 'done' || e.ev === 'failed')
      && JSON.stringify(entry.input) === JSON.stringify(out.input)) {
    out.input = null;
  }
  if (typeof out.resp === 'string') out.resp = shortResp(out.resp);
  return out;
}

function appendHistory(lines) {
  if (!lines.length) return;
  try {
    fs.mkdirSync(path.dirname(own('history.jsonl')), { recursive: true });
    fs.appendFileSync(own('history.jsonl'), lines.map(l => JSON.stringify(l)).join('\n') + '\n');
  } catch (err) {
    console.warn('Claude bridge: history not saved:', err.message);
    log('history not saved: ' + err.message);
  }
}

function loadHistory() {
  quietLog = true;
  try { loadHistoryQuiet(); } finally { quietLog = false; }
}

function loadHistoryQuiet() {
  let text = '';
  try { text = fs.readFileSync(own('history.jsonl'), 'utf8'); } catch { return; }
  if (text.length > HISTORY_MAX) {
    text = text.slice(text.indexOf('\n', text.length - HISTORY_MAX / 2) + 1);
    try { fs.writeFileSync(own('history.jsonl'), text); } catch { /* kept in memory anyway */ }
  }
  const clearedAt = opts.settings.get().claude.clearedAt || 0;
  for (const line of text.split('\n')) {
    if (!line) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e.t > clearedAt) apply(e);
  }
  // Approvals that were still open when the app last closed: their hooks are gone by now.
  for (const entry of entries) if (entry.approval === 'waiting' && !pendingFor(entry.rid)) entry.approval = 'withdrawn';
}

function pendingFor(rid) {
  return rid && fs.existsSync(path.join(REQUESTS, rid + '.json'));
}

// ---------- polling the folder ----------

function readInbox() {
  const names = listJson(INBOX);
  if (!names.length) return;
  const changed = new Set();
  const lines = [];
  for (const name of names) {
    const file = path.join(INBOX, name);
    const e = readJson(file);
    try { fs.unlinkSync(file); } catch { /* another reader got it */ }
    if (!e) { log(`unreadable event file ${name}, deleted`); continue; }
    log('event ' + describeEvent(e));
    const before = e.ev === 'done' || e.ev === 'failed' ? ((e.id && byCallId.get(e.id)) || openAsk({ ...e, t: Number(e.t) || Date.now() })) : null;
    lines.push(compact(e, before));
    for (const entry of apply(e)) changed.add(entry);
    lastEventAt = Date.now();
  }
  appendHistory(lines);
  for (const entry of changed) send('claude:entry', view(entry));
  send('claude:bridge', bridgeInfo());
}

function readRequests() {
  const names = new Set(listJson(REQUESTS).map(n => n.slice(0, -5)));
  let changed = false;
  const now = Date.now();
  for (const rid of names) {
    if (pending.has(rid)) continue;
    const request = readJson(path.join(REQUESTS, rid + '.json'));
    if (!request || request.rid !== rid) continue;
    pending.set(rid, { request, seenAt: now, answered: null });
    changed = true;
    const prefs = opts.settings.get().claude;
    log(`card shown: rid=${short(rid)} ${toolName(request.tool)} sid=${short(request.sid)} `
      + `(${docked() ? 'docked' : 'own window'}, popup ${prefs.popup ? 'on' : 'off'}, notify ${prefs.notify ? 'on' : 'off'})`);
    announce(request);
  }
  for (const [rid, p] of pending) {
    const waitMs = (Number(p.request.wait) || 900) * 1000;
    if (!names.has(rid)) {
      // Answered in the terminal just as the app answered: the hook has gone, so its answer file is left over.
      let leftover = false;
      try { fs.unlinkSync(path.join(DECISIONS, rid + '.json')); leftover = true; } catch { /* none */ }
      const entry = byRid.get(rid);
      const known = entry && entry.approval !== 'waiting' ? entry.approval : '';
      log(`card removed: rid=${short(rid)} its hook ended` + (known ? ` (${known})` : ', its answer not reported yet')
        + (leftover ? '; an unused answer file was deleted' : ''));
      pending.delete(rid);
      changed = true;
      continue;
    }
    // The hook was killed without cleaning up: drop its request once it could no longer be waiting.
    if (now - p.seenAt > waitMs + 60000) {
      log(`card removed: rid=${short(rid)} still there ${Math.round((now - p.seenAt) / 1000)} s after it appeared`);
      try { fs.unlinkSync(path.join(REQUESTS, rid + '.json')); } catch { /* gone already */ }
      pending.delete(rid);
      changed = true;
    }
  }
  if (changed) pendingChanged();
}

function pendingList() {
  return [...pending.values()].map(p => ({ ...p.request, seenAt: p.seenAt, answered: p.answered }))
    .sort((a, b) => a.seenAt - b.seenAt);
}

function waitingCount() {
  let n = 0;
  for (const p of pending.values()) if (!p.answered) n++;
  return n;
}

// A request whose call has already run (answered in the terminal): drop its card and its file.
function closeRequest(rid, reason) {
  try { fs.unlinkSync(path.join(REQUESTS, rid + '.json')); } catch { /* the hook removed it */ }
  if (pending.delete(rid)) {
    log(`card removed: rid=${short(rid)} ${reason}`);
    pendingChanged();
  }
}

function pendingChanged() {
  const n = waitingCount();
  send('claude:pending', pendingList());
  opts.onPending(n);
  if (n === 0) { const main = opts.getMainWindow(); if (main) main.flashFrame(false); }
  if (win && !win.isDestroyed()) {
    win.setAlwaysOnTop(n > 0 ? !!opts.settings.get().claude.popup : !!opts.settings.get().claude.pinned, 'floating');
    if (n === 0) win.flashFrame(false);
  }
}

// ---------- telling the user ----------

const TOOL_LABELS = {
  generate_image: 'generate an image',
  generate_video: 'generate a video',
  generate_audio: 'generate audio',
  upscale_video: 'upscale a video',
};

function describe(request) {
  const tool = toolName(request.tool);
  const input = request.input || {};
  const batch = Array.isArray(input.requests) ? input.requests : null;
  const params = batch ? (batch[0] && batch[0].params) || {} : input.params || input;
  let what = TOOL_LABELS[tool];
  if (!what && batch) what = `send ${batch.length} ${tool.replace(/^generate_|_batch$/g, '')} generations`;
  if (!what) what = 'run ' + tool.replace(/_/g, ' ');
  const bits = [params.model, params.resolution, params.duration && params.duration + 's', params.aspect_ratio]
    .filter(Boolean).join(' · ');
  const where = request.cwd ? path.posix.basename(String(request.cwd).replace(/\\/g, '/')) : '';
  return { title: `Claude wants to ${what}`, body: [bits, where && `in ${where}`].filter(Boolean).join(' — ') };
}

const shown = new Set(); // keeps Notification objects alive
function announce(request) {
  const prefs = opts.settings.get().claude;
  if (prefs.popup) show({ inactive: true });
  const host = docked() ? opts.getMainWindow() : win;
  const live = host && !host.isDestroyed();
  if (live && !host.isFocused()) host.flashFrame(true);
  if (!prefs.notify || !Notification.isSupported()) return;
  if (live && host.isVisible() && host.isFocused()) return;
  const { title, body } = describe(request);
  const n = new Notification({ title, body: body || 'Waiting for your OK in Higgsfield.', icon: opts.icon });
  shown.add(n);
  n.on('click', () => { shown.delete(n); show(); });
  n.on('close', () => shown.delete(n));
  n.show();
}

// ---------- answering ----------

function decide(rid, behavior, message) {
  const p = pending.get(String(rid));
  if (!p || p.answered || !['allow', 'deny'].includes(behavior)) {
    log(`${behavior} clicked for rid=${short(rid)}, refused: no longer waiting`);
    return { ok: false, error: 'That request is no longer waiting.' };
  }
  if (!fs.existsSync(path.join(REQUESTS, p.request.rid + '.json'))) {
    log(`${behavior} clicked for rid=${short(rid)}, refused: its hook has already stopped`);
    return { ok: false, error: 'Claude stopped waiting for it.' };
  }
  try {
    writeAtomic(path.join(DECISIONS, p.request.rid + '.json'), {
      rid: p.request.rid,
      behavior,
      message: String(message || '').slice(0, 2000),
      t: Date.now(),
    });
  } catch (err) {
    log(`${behavior} clicked for rid=${short(rid)}, answer file not written: ${err.message}`);
    return { ok: false, error: 'Could not send the answer: ' + err.message };
  }
  log(`${behavior} clicked for rid=${short(rid)}${message ? ' with a note' : ''}: answer file written for the hook`);
  p.answered = behavior;
  pendingChanged();
  return { ok: true };
}

// ---------- the window ----------

// Both places that can show the view: the popped-out window and the tab UI (docked panel).
function send(channel, value) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, value);
  const main = opts.getMainWindow();
  if (main && !main.isDestroyed()) main.webContents.send(channel, value);
}

// Higgsfield project (folder) id -> what the app knows of it, from its Projects list.
function projectsById() {
  const map = {};
  for (const p of opts.projects()) if (p.id) map[String(p.id).toLowerCase()] = { id: p.id, key: p.key, name: p.name, color: p.color, url: p.url };
  return map;
}

function projectsChanged() {
  send('claude:projects', projectsById());
}

function bridgeInfo() {
  return { dir: DIR, lastEventAt };
}

function state() {
  return {
    entries: entries.map(view),
    pending: pendingList(),
    prefs: opts.settings.get().claude,
    bridge: bridgeInfo(),
    projects: projectsById(),
  };
}

function loadBounds() {
  const b = store.readJson(own('window.json'));
  if (!b) return { width: 560, height: 760 };
  const onScreen = screen.getAllDisplays().some(({ workArea: a }) =>
    b.x < a.x + a.width && b.x + b.width > a.x && b.y < a.y + a.height && b.y + b.height > a.y);
  return onScreen ? b : { width: b.width || 560, height: b.height || 760 };
}

function create(inactive) {
  win = new BrowserWindow({
    ...loadBounds(),
    minWidth: 420,
    minHeight: 420,
    title: 'Claude · Higgsfield MCP',
    icon: opts.icon,
    backgroundColor: '#0f1113',
    autoHideMenuBar: true,
    show: false,
    webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true },
  });
  win.setMenu(null);
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.once('ready-to-show', () => {
    if (inactive) win.showInactive(); else { win.show(); win.focus(); }
    pendingChanged();
  });
  win.on('focus', () => win.flashFrame(false));
  win.on('close', () => store.writeJson(own('window.json'), win.getNormalBounds()));
  win.on('closed', () => { win = null; });
  win.loadFile(PAGE);
}

function docked() {
  return opts.settings.get().claude.place !== 'window' && !!opts.getMainWindow();
}

// Docked: the panel among the tabs. Otherwise: its own window.
// inactive: comes up without taking the keyboard, so typing elsewhere cannot answer it.
function show({ inactive = false } = {}) {
  if (docked()) {
    opts.sendCommand({ type: 'claudePanel', op: 'show', focus: !inactive });
    opts.showMainWindow({ inactive });
    return;
  }
  if (!win || win.isDestroyed()) return create(inactive);
  if (inactive) { if (!win.isVisible() || win.isMinimized()) win.showInactive(); else win.moveTop(); return; }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// Moves the view between the tabs ('dock') and its own window ('window').
function place(where) {
  const mode = where === 'window' ? 'window' : 'dock';
  log(mode === 'window' ? 'panel popped out' : 'panel docked');
  opts.settings.update({ claude: { place: mode } });
  if (mode === 'window') {
    opts.sendCommand({ type: 'claudePanel', op: 'close' });
    show();
  } else {
    if (win && !win.isDestroyed()) win.close();
    show();
  }
  return { ok: true };
}

function setPref(key, value) {
  if (!['approvals', 'popup', 'notify', 'pinned'].includes(key)) return opts.settings.get().claude;
  const prefs = opts.settings.update({ claude: { [key]: !!value } }).claude;
  log(`switch ${key} turned ${value ? 'on' : 'off'}`);
  if (key === 'approvals') beat();
  pendingChanged();
  return prefs;
}

function clearHistory() {
  const now = Date.now();
  log('activity list cleared');
  opts.settings.update({ claude: { clearedAt: now } });
  entries = entries.filter(e => e.approval === 'waiting');
  byCallId.clear();
  for (const [rid, e] of byRid) if (!entries.includes(e)) byRid.delete(rid);
  for (const [id, owners] of jobOwners) {
    for (const e of owners) if (!entries.includes(e)) owners.delete(e);
    if (!owners.size) { jobOwners.delete(id); jobs.delete(id); }
  }
  send('claude:reset', state());
}

function registerIpc() {
  const fromWin = event => {
    const main = opts.getMainWindow();
    return (!!win && !win.isDestroyed() && event.sender === win.webContents)
      || (!!main && !main.isDestroyed() && event.sender === main.webContents);
  };
  const handle = (channel, fn) => ipcMain.handle(channel, (event, ...args) => (fromWin(event) ? fn(...args) : null));
  handle('claude:get-state', state);
  handle('claude:decide', (rid, behavior, message) => decide(rid, String(behavior), message));
  handle('claude:set-pref', (key, value) => setPref(String(key), value));
  handle('claude:clear', () => { clearHistory(); return true; });
  handle('claude:copy', text => { clipboard.writeText(String(text || '')); return true; });
  handle('claude:open-url', url => { opts.openUrl(String(url || '')); return true; });
  handle('claude:open-folder', () => { opts.openFolder(DIR); return true; });
  handle('claude:place', where => place(String(where)));
}

// ---------- the app's own job stream ----------

// From notify.js: Higgsfield's live job updates, for jobs Claude started.
function onJob(id, status, url) {
  if (!jobOwners.has(id)) return;
  const job = jobs.get(id);
  if (job && job.status === status && (!url || job.url === url)) return;
  const e = { v: 1, t: Date.now(), ev: 'job', id, status, url: url || null };
  log(`job ${short(id)} ${status} (from Higgsfield's job stream)`);
  appendHistory([e]);
  for (const entry of apply(e)) send('claude:entry', view(entry));
}

// opts: { settings, icon, onPending(count), openUrl(url), openFolder(dir), projects() (the Projects list),
//         getMainWindow(), showMainWindow({ inactive }), sendCommand(command) (to the tab UI) }
function init(options) {
  opts = options;
  try { ensureDirs(); } catch (err) { console.warn('Claude bridge unavailable:', err.message); log('folder unavailable: ' + err.message); }
  const prefs = opts.settings.get().claude;
  log(`app ${app.getVersion()} started; folder ${DIR}; approvals ${prefs.approvals ? 'on' : 'off'}, panel ${prefs.place}`);
  loadHistory();
  registerIpc();
  beat();
  readInbox();
  // Requests already waiting are picked up once the tab UI has loaded, so they can show docked.
  let started = false;
  const poll = () => { readInbox(); if (started) readRequests(); };
  timers = [setInterval(beat, BEAT_MS), setInterval(poll, POLL_MS)];
  const first = setTimeout(() => { started = true; readRequests(); }, 2500);
  timers.push({ close: () => clearTimeout(first) });
  // Windows sees writes from WSL at once; the interval is the fallback.
  try {
    const w = fs.watch(DIR, { recursive: true }, () => setImmediate(poll));
    w.on('error', err => log('folder watch error, polling only: ' + err.message));
    timers.push({ close: () => w.close() });
  } catch (err) { log('cannot watch the folder, polling only: ' + err.message); }
}

function dispose() {
  for (const t of timers) { if (t.close) t.close(); else clearInterval(t); }
  timers = [];
  // Hooks fall back to the terminal at once instead of waiting for the heartbeat to go stale.
  try { fs.unlinkSync(HEARTBEAT); } catch { /* not there */ }
  log(`app quitting: heartbeat removed, ${pending.size} card(s) left to the terminal`);
}

module.exports = { init, show, onJob, dispose, waitingCount, projectsChanged };
