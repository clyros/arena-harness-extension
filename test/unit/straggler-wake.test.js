'use strict';

// A result that arrives after its reply's batch went out may open a turn of its own — once per user message.
// Without that cap a reply whose calls finish out of order wakes the model once per late call: each wake writes
// new calls, those finish late in turn, and the chat never settles. See #4 in docs/harness-review-2026-12-01.md.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'content.js'), 'utf8');

const SEND_START = SOURCE.indexOf('  function sendResult(tool, result) {');
const SEND_END = SOURCE.indexOf('\n  function refuseCommand(id, note) {', SEND_START);
assert.ok(SEND_START >= 0 && SEND_END > SEND_START, 'sendResult remains extractable');

const FLUSH_START = SOURCE.indexOf('  function currentTurn() {');
const FLUSH_END = SOURCE.indexOf('\n  function isSafeRead(tool) {', FLUSH_START);
assert.ok(FLUSH_START >= 0 && FLUSH_END > FLUSH_START, 'the turn helpers remain extractable');

function makeStore(initial = []) {
  const tools = new Map(initial.map((tool) => [tool.id, { ...tool }]));
  return {
    tools,
    get: (id) => tools.get(id),
    set(id, fields) {
      const next = { ...(tools.get(id) || { id }), ...fields };
      tools.set(id, next);
      return next;
    },
  };
}

// sendResult's tail — the path taken when the call is not part of the turn still open.
function stragglerHarness({ turn = null, alreadyWoke = false } = {}) {
  const store = makeStore([{ id: 'late', sessionId: 'chat', kind: 'read', resultGeneration: 1, resultDocumentId: 'doc' }]);
  const posted = [];
  const context = {
    store,
    turn,
    autoTurns: 0,
    stragglerWoke: alreadyWoke,
    heldResults: [],
    postToPage: (message) => posted.push(message),
    watchDelivery: () => {},
    reportToolWorkState: () => {},
    pendingResultSessions: new Map(),
    chatSessionId: () => 'chat',
    recordResult: () => false,
    nextInTurn: () => {},
    settleTurn: () => {},
    armTurnWatchdog: () => {},
    transportInterrupted: false,
    resultGeneration: 1,
    resultDocumentId: 'doc',
  };
  vm.createContext(context);
  vm.runInContext(`${SOURCE.slice(SEND_START, SEND_END)}\n;this.send = sendResult;`, context);
  return { context, store, posted };
}

test('the first late result of a user turn wakes the model and counts as an automatic turn', () => {
  const { context, posted } = stragglerHarness();
  context.send({ id: 'late', sessionId: 'chat', kind: 'read', resultGeneration: 1, resultDocumentId: 'doc' }, { status: 'ok', output: 'x' });
  assert.equal(posted.length, 1, 'one message, so the model gets the output it is missing');
  assert.equal(posted[0].type, 'send-result');
  assert.equal(context.stragglerWoke, true);
  assert.equal(context.autoTurns, 1, 'the wake counts against the same budget as an automatic change');
  assert.equal(context.heldResults.length, 0);
});

test('a second late result in the same user turn is held, not sent as another turn', () => {
  const { context, store, posted } = stragglerHarness({ alreadyWoke: true });
  context.send({ id: 'late', sessionId: 'chat', kind: 'read', resultGeneration: 1, resultDocumentId: 'doc' }, { status: 'ok', output: 'x' });
  assert.equal(posted.length, 0, 'no second wake');
  assert.equal(context.heldResults.length, 1);
  assert.equal(context.heldResults[0].id, 'late');
  const tool = store.get('late');
  assert.equal(tool.sendFailed, true);
  assert.equal(tool.deliveryUncertain, true, 'the output is kept, not dropped');
  assert.match(tool.pausedReason, /goes out with the next message/);
  assert.equal(context.autoTurns, 0, 'a held result is not an automatic turn');
});

function flushHarness({ held = [], closed = true } = {}) {
  const store = makeStore([
    { id: 'a', sessionId: 'chat', status: 'ok' },
    { id: 'h', sessionId: 'chat', status: 'ok', sendFailed: true, deliveryUncertain: true, pausedReason: 'held' },
  ]);
  const posted = [];
  const context = {
    store,
    transportInterrupted: false,
    suspended: false,
    PENDING: new Set(['running', 'writing', 'awaiting', 'queued']),
    heldResults: held,
    postToPage: (message) => posted.push(message),
    reportToolWorkState: () => {},
    watchDelivery: () => {},
    clearTurnSettle: () => {},
    TURN_SETTLE_MS: 600,
    turnSettleTimer: null,
  };
  context.turn = { id: 'turn-1', ids: ['a'], results: [{ id: 'a', status: 'ok', output: 'A' }], closed };
  vm.createContext(context);
  vm.runInContext(`${SOURCE.slice(FLUSH_START, FLUSH_END)}\n;this.flush = flushTurn;`, context);
  return { context, store, posted };
}

test('a held result rides with the next batch instead of opening a turn of its own', () => {
  const { context, store, posted } = flushHarness({
    held: [{ id: 'h', sessionId: 'chat', result: { status: 'ok', output: 'H' } }],
  });
  context.flush();
  assert.equal(posted.length, 1);
  const ids = posted[0].results.map((result) => result.id);
  assert.deepEqual([...ids], ['a', 'h'], 'the late output goes out with the reply that is being answered');
  assert.equal(context.heldResults.length, 0, 'and it is not held twice');
  assert.equal(store.get('h').pausedReason, null, 'the card stops saying it was not sent');
  assert.equal(store.get('h').sendFailed, false);
});

test('a held result for another chat is left alone', () => {
  const { context, posted } = flushHarness({
    held: [{ id: 'h', sessionId: 'other-chat', result: { status: 'ok', output: 'H' } }],
  });
  context.flush();
  assert.equal(posted[0].results.length, 1, 'only this chat\'s results go out');
  assert.equal(context.heldResults.length, 1, 'the other chat keeps its own');
});

test('a held result from a previous user generation never poisons the fresh batch', () => {
  const f=flushHarness({held:[{id:'h',sessionId:'chat',result:{output:'old'}}]});
  f.store.set('h',{resultGeneration:1});f.store.set('a',{resultGeneration:2});
  f.context.flush();assert.deepEqual([...f.posted[0].results].map(x=>x.id),['a']);
  assert.equal(f.context.heldResults.length,1);
});
