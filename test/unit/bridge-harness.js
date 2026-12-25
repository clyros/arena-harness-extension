'use strict';

// The page hook does not report anything until the two worlds have agreed on a bridge secret
// (see extension/page-hook.js). A VM harness has no content script, so it performs the same
// document_start handshake by handing the hook a small MessagePort stand-in.
const TOKEN = 'bridge-harness-token-0123456789abcdef';

function handshake(messageListeners, source) {
  const port = {
    onmessage: null,
    start() {},
    postMessage() {},
    close() {},
  };
  const event = {
    source,
    data: { source: 'dsx-content', type: 'dsx-bridge-offer', port },
    ports: [port],
    stopImmediatePropagation() {},
  };
  for (const listener of messageListeners) listener(event);
  if (typeof port.onmessage === 'function') {
    port.onmessage({ data: { type: 'dsx-bridge-token', token: TOKEN } });
  }
  return TOKEN;
}

module.exports = { TOKEN, handshake };
