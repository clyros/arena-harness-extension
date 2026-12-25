'use strict';

// A command the page never managed to post is not a command the person has to reload for. Measured 2026-12-03: a card
// sat at "Reload this page to run this command" while the host process was alive (pid 2368) and executing the model's
// next command — the port had hiccuped, the card had been marked `reload` with `pendingRun: false`, and nothing ever
// re-armed it. The model saw no result, retried the same edit, and the chat burned seventeen steps on one change.
//
// The distinction that makes an automatic retry safe: `notSent` means the command never left the page. The watchdog's
// other `reload` case — posted but never acknowledged — must not be retried, because it may have run.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const CONTENT = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'content.js'), 'utf8');
const vm = require('node:vm');
const { worker } = require('./execution-routing-fixture.cjs');

test('a call that never left the page is marked as such', () => {
  assert.match(CONTENT, /hostProblem: 'reload', pendingRun: false, notSent: true/, 'the never-posted branch says so');
});

test('reconnect immediately retries only never-posted commands and ordinary pending runs', () => {
  const calls = [];
  const ctx = {};
  vm.runInNewContext(fs.readFileSync(require.resolve('../../extension/cards.js'), 'utf8'), ctx);
  const store = ctx.DsxCards.createCardStore();
  const failure = { status: 'no-host', hostProblem: 'reload', pendingRun: false };
  store.set('unsent', { ...failure, notSent: true, autoRun: true });
  store.set('other-chat', { ...failure, notSent: true });
  store.set('uncertain', { ...failure, pausedReason: 'No acknowledgment' });
  store.set('waiting', { status: 'no-host', pendingRun: true });
  const runCommand = (id, options) => {
    calls.push([id, options.autoRun]);
    store.set(id, { pendingRun: false, status: 'ok' });
  };
  const retry = CONTENT.slice(CONTENT.indexOf('function runApprovedCommands()'), CONTENT.indexOf('function finishCommand(message)'));
  const context = { store, runCommand, ownsResult: tool => tool.id !== 'other-chat' };
  vm.runInNewContext(retry, context);
  context.runApprovedCommands();
  assert.deepEqual(calls, [['unsent', true], ['waiting', false]]);
  assert.equal(store.get('unsent').notSent, false);
  assert.equal(store.get('uncertain').pendingRun, false);
  context.runApprovedCommands();
  assert.equal(calls.length, 2);
});

test('the browser worker records the native disconnect reason and reports it to the tab', async () => {
  const w = worker();
  const tab = w.tab(1);
  tab.onMessage.fire({ type: 'connect-host' });
  w.runtime.lastError = { message: 'Native host exited' };
  w.native.onDisconnect.fire();
  assert.equal(tab.messages.at(-1).error, 'Native host exited');
  await new Promise(resolve => setImmediate(resolve));
  const { diagnostics } = await w.local.get('diagnostics');
  assert.equal(diagnostics.at(-1).event, 'host-disconnected');
  assert.equal(diagnostics.at(-1).detail, 'Native host exited');
});
