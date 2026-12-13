// Cinema Studio project details from Higgsfield's API responses in each tab (it calls projects
// folders): opening one (/fnf/generate/<user>/<slug>) gives its id, real name and owner; the lists
// (/fnf/folders/accessible, /pinned) and single-folder fetches update the projects already known;
// deleting one (DELETE /fnf/folders/<id>, answered 2xx) removes it.
const cdp = require('./cdp');
const projects = require('./projects');

const API = 'https://fnf-api-gw.higgsfield.ai/fnf/';
const OPENED = /^generate\/[^/?]+\/[^/?]+(\?|$)/;
const LIST = /^folders\/(accessible|pinned)(\?|$)/;
const ONE = /^folders\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\?|$)/i;

// What a request to Higgsfield's API tells about projects: { kind: 'opened' | 'list' | 'one' }, read
// from its JSON body, or { kind: 'deleted', id } once it is answered 2xx; null for anything else.
// A project missing from a list proves nothing (the lists are paged and filtered, and list only the
// signed-in account's projects), so only the delete itself removes one.
function classify(method, url) {
  if (!url.startsWith(API)) return null;
  const rest = url.slice(API.length);
  const one = rest.match(ONE);
  if (method === 'DELETE') return one ? { kind: 'deleted', id: one[1] } : null;
  if (method !== 'GET') return null;
  if (OPENED.test(rest)) return { kind: 'opened' };
  if (LIST.test(rest)) return { kind: 'list' };
  if (one) return { kind: 'one' };
  return null;
}

// A list refreshes the projects already known; opening a project also adds it.
function apply(kind, body) {
  if (kind !== 'list') projects.fromHiggsfield([body], kind === 'opened');
  else projects.fromHiggsfield(Array.isArray(body) ? body : body && Array.isArray(body.items) ? body.items : [], false);
}

// Called for every tab's webContents, after notify.watch has enabled the Network domain.
function watch(contents) {
  let dbg;
  try {
    dbg = cdp.attach(contents);
  } catch {
    return; // notify.js already reported it
  }
  const requests = new Map(); // CDP requestId -> what classify() made of it
  dbg.on('message', (_event, method, params) => {
    if (method === 'Network.requestWillBeSent') {
      const request = classify(params.request.method, params.request.url);
      if (request) requests.set(params.requestId, request);
    } else if (method === 'Network.responseReceived') {
      const request = requests.get(params.requestId);
      if (!request || request.kind !== 'deleted') return;
      requests.delete(params.requestId);
      if (params.response.status >= 200 && params.response.status < 300) projects.deletedOnHiggsfield(request.id);
    } else if (method === 'Network.loadingFinished' && requests.has(params.requestId)) {
      const { kind } = requests.get(params.requestId);
      requests.delete(params.requestId);
      cdp.responseJson(dbg, params.requestId).then(body => apply(kind, body)).catch(() => {});
    } else if (method === 'Network.loadingFailed') {
      requests.delete(params.requestId);
    }
  });
}

module.exports = { watch };
