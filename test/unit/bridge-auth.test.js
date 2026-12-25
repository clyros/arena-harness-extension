'use strict';

// The upstream fork's finding: any script on the chat page could post
//   { source: 'dsx-page', type: 'tool-call', tool: 'write', ... }
// and a workspace write ran with no card and no approval. This build closes that path: the two
// extension worlds agree on a secret over a MessageChannel at document_start, before any page
// script runs, and the content script refuses page messages that do not carry it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const EXTENSION = path.join(__dirname, '..', '..', 'extension');
const HOOK = fs.readFileSync(path.join(EXTENSION, 'page-hook.js'), 'utf8');
const CONTENT = fs.readFileSync(path.join(EXTENSION, 'content.js'), 'utf8');

test('the content script refuses a page message without the bridge secret', () => {
  const listener = CONTENT.slice(CONTENT.indexOf("if (event.source !== window || !event.data || event.data.source !== 'dsx-page') return;"));
  const body = listener.slice(0, 700);
  assert.match(body, /if \(message\.token !== bridgeToken\) return;/, 'the check is the first thing after the source test');
  assert.ok(body.indexOf('message.token !== bridgeToken') < body.indexOf('switch (message.type)'), 'before any tool call can be handled');
});

test('the secret is made in the isolated world and handed over privately', () => {
  assert.match(CONTENT, /crypto\.getRandomValues\(bytes\)/, 'a fresh random secret per page');
  assert.match(CONTENT, /new MessageChannel\(\)/, 'over a port, not a readable window message');
  assert.match(CONTENT, /channel\.port1\.postMessage\(\{ type: 'dsx-bridge-token', token: bridgeToken \}\)/, 'the token travels through the port, not the offer');
  assert.match(CONTENT, /window\.postMessage\(\{ source: 'dsx-content', type: BRIDGE_OFFER, port: channel\.port2 \}/, 'the offer itself carries no secret');
});

test('the hook holds its messages until the handshake and then seals them', () => {
  assert.match(HOOK, /function post\(message\) \{[\s\S]{0,400}if \(!bridgeToken\)[\s\S]{0,200}pageOutbox\.push\(message\)/);
  assert.match(HOOK, /source: 'dsx-page', \.\.\.message, token: bridgeToken/);
  assert.match(HOOK, /event\.stopImmediatePropagation\(\)/, 'the offer never reaches a later listener');
  const listenerStart = HOOK.indexOf("window.addEventListener('message'");
  const captureEnd = HOOK.indexOf('}, true);', listenerStart);
  assert.ok(listenerStart >= 0 && captureEnd > listenerStart, 'the offer listener is capture phase');
});

test('the hook flushes what it held as soon as the secret arrives', () => {
  assert.match(HOOK, /for \(const message of pageOutbox\.splice\(0\)\) post\(message\);/);
});
