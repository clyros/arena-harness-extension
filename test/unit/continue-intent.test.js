'use strict';

// The last-resort auto-continue: a live reply with prose, no tool tag, no open task list and no question is
// answered automatically so the person does not have to type "continue". The heuristic for "this reply promises
// more work" is a word list, and "I'll" is on it.
//
// Measured on Linear 2026-12-01. The agent finished installing LazyReel and closed with two offer lines:
//   "Just ask me in normal language—I'll call the appropriate LazyReel tool."
//   "No commands are needed—just tell me what you want to research or create, and I'll use LazyReel for it"
// Both matched "I'll", so each earned an automatic "keep working" message, and the agent answered both with
// "The usage explanation is complete; nothing is pending execution". A finished job grew two turns nobody asked for.
// An offer that waits for the person to speak is a final answer, not a promise.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createRecovery } = require('../../extension/lib/recovery.js');

const source = fs.readFileSync('extension/content.js', 'utf8');
const from = source.indexOf('  const CONTINUE_INTENT =');
const to = source.indexOf('  // A reply that ended without a tag', from);
if (from < 0 || to < 0) throw new Error('the continue slice moved; fix this fixture');
const slice = source.slice(from, to);

const CURLY = String.fromCharCode(8217);
const ill = `I${CURLY}ll`;

function run(answer) {
  const timers = [];
  const sent = [];
  const box = {
    settings: { autoContinue: true, mode: 'bypass' },
    suspended: false,
    transportInterrupted: false,
    tasksComplete: false,
    refusalStopped: () => false,
    looksLikeBrokenTag: () => false,
    endsInsideCall: () => false,
    continuedReplies: new Set(),
    streamStarts: 1,
    resultsDelivered: 0,
    recoveryEpoch: 1,
    inSameSession: () => true,
    store: { list: () => [] },
    PENDING: new Set(['running']),
    turn: null,
    abortedSessions: new Set(),
    interactedDuringStream: false,
    recovery: createRecovery({ maxAutoReplies: 2 }),
    setTimeout: (fn) => timers.push(fn),
    postToPage: (message) => sent.push(message),
    CONTINUE_SETTLE_MS: 1800,
  };
  vm.createContext(box);
  vm.runInContext(`${slice};this.run=continueJobLater;`, box);
  const claimed = box.run({ live: true, sessionId: 's', messageId: 'r', answer });
  timers.splice(0).forEach((fn) => fn());
  return { claimed, sent };
}

test('an offer that waits for the person does not earn a keep-working message', () => {
  const closing = `No commands are needed—just tell me what you want to research or create, and ${ill} use LazyReel for it`;
  const { claimed, sent } = run(closing);
  assert.equal(claimed, false, 'the reply is a final answer');
  assert.equal(sent.length, 0, 'nothing is sent back');
});

test('a table of what the agent can do, closed with an offer, is a final answer too', () => {
  const closing = `Just ask me in normal language—${ill} call the appropriate LazyReel tool.`;
  const { claimed, sent } = run(closing);
  assert.equal(claimed, false);
  assert.equal(sent.length, 0);
});

test('a reply that says it will do the work next is still pushed', () => {
  const { claimed, sent } = run(`${ill} check whether the earlier change landed, then continue with small edits`);
  assert.equal(claimed, true, 'this one is a promise, not an offer');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].results[0].command, 'continue');
});

test('a plain statement of finished work is left alone', () => {
  const { claimed, sent } = run('The usage explanation is complete; nothing is pending execution');
  assert.equal(claimed, false);
  assert.equal(sent.length, 0);
});
