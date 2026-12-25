'use strict';

// How many calls of one reply run at once.
//
// The reply's calls used to run strictly one after another, which is right for a write and wrong for five reads of
// five files: five round trips of wall time. Only read-only calls may now overtake each other — they cannot see each
// other's work — and anything that changes a file still waits for the reads before it and then runs alone.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'content.js'), 'utf8');
const START = SOURCE.indexOf('  const MAX_PARALLEL_READS = 4;');
const END = SOURCE.indexOf('\n  function decide(id) {', START);
assert.ok(START >= 0 && END > START, 'the scheduler remains extractable');
const BODY = SOURCE.slice(START, END);

// `calls` is the reply in the order the model wrote it: [id, kind, status].
function schedule(calls) {
  const tools = new Map(calls.map(([id, kind, status]) => [id, { id, kind, status }]));
  const started = [];
  const context = {
    transportInterrupted: false,
    QUEUED: 'queued',
    READ_ONLY_TOOLS: new Set(['read', 'glob', 'grep']),
    currentTurn: () => ({ id: 'turn-1', ids: calls.map(([id]) => id), results: [], closed: false }),
    store: {
      get: (id) => tools.get(id),
      set: (id, fields) => {
        const next = { ...tools.get(id), ...fields };
        tools.set(id, next);
        return next;
      },
    },
    // Standing in for the real decide: it starts the call, or leaves it paused, exactly as the caller expects.
    decide: (id) => started.push(id),
  };
  vm.createContext(context);
  vm.runInContext(`${BODY}\n;this.next = nextInTurn;`, context);
  context.next();
  return { started, tools };
}

test('five reads of five files start together', () => {
  const { started } = schedule([
    ['a', 'read', 'queued'],
    ['b', 'read', 'queued'],
    ['c', 'read', 'queued'],
    ['d', 'read', 'queued'],
    ['e', 'read', 'queued'],
  ]);
  assert.deepEqual(started, ['a', 'b', 'c', 'd'], 'four at a time, and the fifth waits for a slot');
});

test('reads and searches run together', () => {
  const { started } = schedule([
    ['a', 'read', 'queued'],
    ['b', 'grep', 'queued'],
    ['c', 'glob', 'queued'],
  ]);
  assert.deepEqual(started, ['a', 'b', 'c']);
});

test('a write after the reads waits for them, and then runs alone', () => {
  const { started } = schedule([
    ['a', 'read', 'queued'],
    ['b', 'read', 'queued'],
    ['c', 'write', 'queued'],
    ['d', 'read', 'queued'],
  ]);
  assert.deepEqual(started, ['a', 'b'], 'the write does not overtake the reads, and the read after it does not either');
});

test('a write first holds everything after it', () => {
  const { started } = schedule([
    ['a', 'write', 'queued'],
    ['b', 'read', 'queued'],
    ['c', 'read', 'queued'],
  ]);
  assert.deepEqual(started, ['a'], 'nothing runs beside a call that changes a file');
});

test('a command in flight holds the reads', () => {
  const { started } = schedule([
    ['a', 'shell', 'running'],
    ['b', 'read', 'queued'],
  ]);
  assert.deepEqual(started, [], 'a command can change anything, so nothing runs beside it');
});

test('a call the model is still writing holds the whole reply', () => {
  const { started } = schedule([
    ['a', 'read', 'queued'],
    ['b', 'read', 'writing'],
  ]);
  assert.deepEqual(started, [], 'the reply is not finished being written');
});

test('a call waiting on the user holds the ones after it', () => {
  const { started } = schedule([
    ['a', 'write', 'awaiting'],
    ['b', 'read', 'queued'],
  ]);
  assert.deepEqual(started, [], 'the question is not skipped');
});

test('a finished read does not hold the ones after it', () => {
  const { started } = schedule([
    ['a', 'read', 'ok'],
    ['b', 'read', 'failed'],
    ['c', 'read', 'queued'],
  ]);
  assert.deepEqual(started, ['c']);
});
