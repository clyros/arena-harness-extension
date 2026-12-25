'use strict';

// A reply's end can arrive before the last calls of that reply have been reported. Flushing on the first result sent
// one block while the model had written five; it re-asked, and the other four arrived in the next turn. The turn now
// waits a settle window after the end (and after the last result), so one reply goes back as one batch.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const CONTENT = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'content.js'), 'utf8');

function slice(from, to) {
  const start = CONTENT.indexOf(from);
  const end = CONTENT.indexOf(to, start + 1);
  assert.ok(start >= 0 && end > start, `content.js has ${JSON.stringify(from)}`);
  return CONTENT.slice(start, end);
}

const BLOCK = [
  slice('  function currentTurn() {', '  // Runs the calls of the reply that are ready'),
  slice('  function flushTurn() {', '  // Reading sends file contents to the chat site'),
].join('\n');

function harness(ids = ['a', 'b', 'c', 'd', 'e']) {
  const posted = [];
  const context = {
    turn: { id: 'turn-1', ids: [...ids], results: ids.map((id) => ({ id, status: 'ok', output: id })), closed: true },
    PENDING: new Set(['queued', 'running', 'awaiting', 'writing', 'no-host']),
    suspended: false, transportInterrupted: false,
    store: { get: (id) => ({ id, sessionId: 'chat-1' }) },
    postToPage: (message) => posted.push(message),
    reportToolWorkState: () => {},
    watchDelivery: () => {},
    heldResults: [],
    setTimeout,
    clearTimeout,
    Date,
    JSON,
  };
  vm.createContext(context);
  vm.runInContext(`${BLOCK}\n;this.api = { settleTurn, clearTurnSettle, flushTurn };`, context);
  return { context, posted, api: context.api };
}

test('a closed turn sends one batch after the settle, not one result at the end event', async () => {
  const { context, posted, api } = harness();
  api.settleTurn();
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.strictEqual(posted.length, 0, 'nothing goes out while calls may still be arriving');
  assert.strictEqual(context.turn.closed, true);

  await new Promise((resolve) => setTimeout(resolve, 650));
  assert.strictEqual(posted.length, 1, 'one message for the whole reply');
  assert.strictEqual(posted[0].type, 'send-results');
  assert.deepStrictEqual(posted[0].results.map((result) => result.id), ['a', 'b', 'c', 'd', 'e']);
  assert.strictEqual(posted[0].remaining, 0);
});

test('a new call or result pushes the settle back, so the batch grows instead of splitting', async () => {
  const { posted, api } = harness();
  api.settleTurn();
  await new Promise((resolve) => setTimeout(resolve, 300));
  api.settleTurn();
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.strictEqual(posted.length, 0, 'still waiting');
  await new Promise((resolve) => setTimeout(resolve, 650));
  assert.strictEqual(posted.length, 1);
  assert.strictEqual(posted[0].results.length, 5);
});

test('flushing clears the settle so it cannot send twice', async () => {
  const { posted, api } = harness();
  api.settleTurn();
  api.flushTurn();
  assert.strictEqual(posted.length, 1, 'the turn goes out now');
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.strictEqual(posted.length, 1, 'and the armed timer did not send it again');
});

test('the end event settles the turn instead of flushing it', () => {
  const start = CONTENT.indexOf("      case 'stream-end':");
  const body = CONTENT.slice(start, start + 900);
  assert.match(body, /settleTurn\(\);/);
  assert.doesNotMatch(body, /flushTurn\(\);/);
});

test('a result on a closed turn re-arms the settle', () => {
  const start = CONTENT.indexOf('      // The turn settles now rather than on the next stream event');
  const body = CONTENT.slice(start, start + 400);
  assert.match(body, /if \(turn && turn\.closed\) settleTurn\(\);/);
});

test('a late call joins the open turn instead of starting a second one', () => {
  assert.doesNotMatch(CONTENT, /if \(currentTurn\(\)\.closed\) turn = null;/);
  assert.match(CONTENT, /it is still here until it is flushed/);
});
test('interrupted turns retain results',()=>{const h=harness();h.context.transportInterrupted=true;h.api.flushTurn();assert.equal(h.posted.length,0);assert.equal(h.context.turn.results.length,5);});
