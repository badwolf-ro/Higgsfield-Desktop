// The Claude · Higgsfield MCP view in its own (popped-out) window.
window.HFClaude.mount(document.getElementById('root'), window.claudeApi, {
  docked: false,
  onWaiting: n => {
    document.title = n > 0 ? `Waiting for your OK (${n}) · Claude · Higgsfield MCP` : 'Claude · Higgsfield MCP';
  },
});
