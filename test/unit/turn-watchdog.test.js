'use strict';

// A reply that ends without its own end event leaves the turn open. A result recorded against an open turn is never
// flushed, so the card never gets its answer, nothing retries, and the chat looks idle: one card, no result, no error.
// Seen live — card 01a1fa70-d3dd had no result block six minutes after its turn ended.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const CONTENT = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'content.js'), 'utf8');
const START = CONTENT.indexOf('  function armTurnWatchdog() {');
const END = CONTENT.indexOf('\n  function sendResult(', START);
assert.ok(START >= 0 && END > START, 'armTurnWatchdog remains extractable');
const BODY = CONTENT.slice(START, END);

function harness({ idleMs, pageIdleMs }) {
  const calls = { next: 0, flush: 0 };
  const context = {
    TURN_IDLE_MS: idleMs,
    turnWatchdog: null,
    recoveryEpoch: 0,
    inSameSession: () => true,
    store: { get: () => null },
    turn: { closed: false, ids: [], results: [] },
    lastPageEventAt: Date.now() - pageIdleMs,
    // The quiet is measured on the transcript, not on page events: a site keeps talking after its reply has stopped.
    transcriptChangedAt: Date.now() - pageIdleMs,
    nextInTurn: () => { calls.next += 1; },
    flushTurn: () => { calls.flush += 1; },
    setTimeout,
    clearTimeout,
    Date,
  };
  vm.createContext(context);
  vm.runInContext(`${BODY}\nthis.arm = armTurnWatchdog;`, context);
  context.arm();
  return { context, calls };
}

test('a turn the page never closed is closed once the page has been quiet', async () => {
  const { context, calls } = harness({ idleMs: 30, pageIdleMs: 500 });
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(context.turn.closed, true, 'the result can go out now');
  assert.equal(calls.flush, 1, 'and it is flushed');
  assert.equal(calls.next, 1, 'after the queue has been advanced');
});

test('a reply still being written keeps the turn open', async () => {
  // Idle window longer than the wait: the page spoke a moment ago, so the turn must stay open.
  const { context, calls } = harness({ idleMs: 200, pageIdleMs: 0 });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(context.turn.closed, false, 'nothing is closed while the page is still talking');
  assert.equal(calls.flush, 0);
  context.turn = null; // let the re-armed timer find nothing and stop
});

test('the quiet is the reply stopping, not the page going quiet', async () => {
  // The site keeps talking after its reply has stopped — heartbeats, stats, a poll — so a watchdog measuring page
  // events never sees the quiet it waits for, and the turn it was meant to close stays open for ever.
  assert.match(BODY, /transcriptChangedAt/, 'the clock is the transcript');
  assert.doesNotMatch(BODY, /Date\.now\(\) - lastPageEventAt/, 'and not page events');
  assert.match(BODY, /function sampleTranscript\(\)|typeof sampleTranscript === 'function'/, 'the transcript is sampled');
});

test('a turn from before the tab was hidden is not flushed when it comes back', async () => {
  const { context, calls } = harness({ idleMs: 30, pageIdleMs: 500 });
  context.recoveryEpoch += 1; // the page was hidden and the chat may have moved on
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(context.turn.closed, false, 'the stale turn is left alone');
  assert.equal(calls.flush, 0, 'and nothing is sent to the agent');
});

test('watchdog does not throw when flushTurn clears turn before mainReplyEnd', async () => {
  const calls = [];
  const context = {
    TURN_IDLE_MS: 20,
    turnWatchdog: null,
    recoveryEpoch: 0,
    inSameSession: () => true,
    store: { get: () => null },
    turn: { id: 'msg-1', closed: false, ids: [], results: [] },
    transcriptChangedAt: Date.now() - 500,
    nextInTurn: () => {},
    flushTurn: () => { context.turn = null; },
    mainReplyEnd: (msg) => calls.push(msg),
    chatSessionId: () => 's1',
    setTimeout,
    clearTimeout,
    Date,
  };
  vm.createContext(context);
  vm.runInContext(`${BODY}\nthis.arm = armTurnWatchdog;`, context);
  context.arm();
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(context.turn, null);
  assert.equal(calls.length, 0, 'flushed tool turns skip mainReplyEnd instead of throwing on null turn');
});
