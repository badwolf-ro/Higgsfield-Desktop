// One DevTools Protocol session per tab, shared by notify.js, folders.js and viewport.js.
// Throws when it cannot attach (for example if another debugger holds the tab).
function attach(contents) {
  const dbg = contents.debugger;
  if (!dbg.isAttached()) dbg.attach('1.3');
  return dbg;
}

// The parsed JSON body of a finished response; rejects when it cannot be read or is not JSON.
async function responseJson(dbg, requestId) {
  const result = await dbg.sendCommand('Network.getResponseBody', { requestId });
  return JSON.parse(result.base64Encoded ? Buffer.from(result.body, 'base64').toString('utf8') : result.body);
}

module.exports = { attach, responseJson };
