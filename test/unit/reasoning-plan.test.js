'use strict';

// A reply whose call was written in the model's thinking. Nothing reads reasoning, so the call never runs and the
// reply is drawn as an empty answer under the site's collapsed thought block. Measured 2026-12-07: the empty-reply
// repair sent the generic "write the next call, or the answer" note, the model planned the same call again, and the
// chat stopped on two blank turns. These tests hold the two halves of the fix: the repair reads the hidden tag and
// says what went wrong, and Arena's event stream reports a tag read in the reasoning channel.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const SOURCE = fs.readFileSync('extension/content.js', 'utf8');
const SLICE_START = SOURCE.indexOf('function replyHasContent(');
const SLICE_END = SOURCE.indexOf('  // A reply that ran the page', SLICE_START);

function harness({ plan = null, allowEmpty = () => true, content = false, list = null, reminderSpent = false } = {}) {
  const timers = [];
  const sent = [];
  const notices = [];
  const box = {
    settings: { autoRecover: true, mode: 'ask' },
    streamStarts: 3,
    recoveryEpoch: 1,
    refusalStopped: () => false,
    inSameSession: () => true,
    hasPendingToolWork: () => false,
    abortedSessions: new Set(),
    interactedDuringStream: false,
    replyAlreadyRan: () => false,
    hiddenPlan: plan,
    HIDDEN_PLAN_FRESH_MS: 60 * 1000,
    todoTouchedThisTurn: Boolean(list),
    listReminderSpent: reminderSpent,
    todoLists: { chat: list || { tasks: [] } },
    DsxTodo: { openTasks: (tasks) => tasks.filter((task) => task.status !== 'done'), describeNudge: (tasks) => `reminder for ${tasks.length}` },
    recovery: { allowEmpty: (...args) => allowEmpty(...args) },
    harnessNotice: (text) => notices.push(text),
    REASONING_PLAN_NOTICE: 'Harness: the call was written in thinking.',
    reasoningCallCorrection: (tool) => `correction for ${tool}`,
    EMPTY_REPLY_NOTE: 'generic empty note',
    EMPTY_SETTLE_MS: 2000,
    ui: { messages: { selector: '.assistant' } },
    document: { querySelectorAll: () => (content ? [{ id: 'reply-1', textContent: 'an answer' }] : []) },
    messageIdOf: (row) => row.id,
    setTimeout: (fn) => timers.push(fn),
    postToPage: (message) => sent.push(message),
  };
  require('node:vm').createContext(box);
  require('node:vm').runInContext(SOURCE.slice(SLICE_START, SLICE_END), box);
  return { box, sent, notices, tick: () => timers.splice(0).forEach((fn) => fn()) };
}

const message = { live: true, sessionId: 'chat', messageId: 'reply-1' };

test('a plan hidden this turn is answered with the reasoning correction, not the generic note', () => {
  const plan = { streamStarts: 3, tool: 'shell', row: null, at: Date.now() };
  const h = harness({ plan });
  h.box.emptyReplyLater(message);
  h.tick();
  assert.equal(h.sent.length, 1, 'one repair goes out');
  const result = h.sent[0].results[0];
  assert.equal(result.command, 'reasoning');
  assert.equal(result.output, 'correction for shell');
  assert.equal(result.plain, true, 'it is the harness speaking, not a tool result');
  assert.equal(h.box.hiddenPlan, null, 'the plan is spent');
});

test('a reply with no plan keeps the original empty-reply note', () => {
  const h = harness();
  h.box.emptyReplyLater(message);
  h.tick();
  assert.equal(h.sent[0].results[0].command, 'empty');
  assert.equal(h.sent[0].results[0].output, 'generic empty note');
});

test('a plan left by another turn does not answer this one', () => {
  const plan = { streamStarts: 2, tool: 'shell', row: null, at: Date.now() };
  const h = harness({ plan });
  h.box.emptyReplyLater(message);
  h.tick();
  assert.equal(h.sent[0].results[0].command, 'empty', 'the turn stamp decides it');
});

test('a plan adoption took after the scrub is not corrected', () => {
  const row = { dataset: { dsxAdopted: '1' } };
  const plan = { streamStarts: 3, tool: 'shell', row, at: Date.now() };
  const h = harness({ plan });
  h.box.emptyReplyLater(message);
  h.tick();
  assert.equal(h.sent[0].results[0].command, 'empty');
});

test('a stale plan is ignored', () => {
  const plan = { streamStarts: 3, tool: 'shell', row: null, at: Date.now() - 10 * 60 * 1000 };
  const h = harness({ plan });
  h.box.emptyReplyLater(message);
  h.tick();
  assert.equal(h.sent[0].results[0].command, 'empty');
});

test('when no repair may be sent the blank turn is explained on the page', () => {
  const plan = { streamStarts: 3, tool: 'shell', row: null, at: Date.now() };
  const h = harness({ plan, allowEmpty: () => false });
  h.box.emptyReplyLater(message);
  h.tick();
  assert.equal(h.sent.length, 0, 'nothing is sent');
  assert.deepEqual(h.notices, ['Harness: the call was written in thinking.'], 'the note says why the turn is blank');
});

test('a reply whose only content became the task list is answered with the list reminder', () => {
  const list = { tasks: [{ text: 'find the specs', status: 'active' }, { text: 'read them', status: 'pending' }] };
  const h = harness({ list });
  h.box.emptyReplyLater(message);
  h.tick();
  const result = h.sent[0].results[0];
  assert.equal(result.command, 'todo');
  assert.equal(result.output, 'reminder for 2', 'the open tasks are named, not the generic note');
  assert.equal(h.box.listReminderSpent, true, 'once per user turn');
});

test('a second empty reply in the same turn gets the generic note, not the reminder again', () => {
  const list = { tasks: [{ text: 'find the specs', status: 'active' }] };
  const h = harness({ list, reminderSpent: true });
  h.box.emptyReplyLater(message);
  h.tick();
  assert.equal(h.sent[0].results[0].command, 'empty');
});

test('a reply the site filled after the settle is left alone', () => {
  const plan = { streamStarts: 3, tool: 'shell', row: null, at: Date.now() };
  const h = harness({ plan, content: true });
  h.box.emptyReplyLater(message);
  h.tick();
  assert.equal(h.sent.length, 0);
  assert.deepEqual(h.notices, []);
});

// ---- Arena's event stream -------------------------------------------------------------------------

const { createEventRewriter } = require('../../extension/providers/arena/stream.js');

function frame(records) {
  return 'event: batch\nid: 0,1,0\ndata: ' + JSON.stringify({
    records: records.map((data, index) => ({ seq_num: index, body: JSON.stringify({ data }) })),
    tail: {},
  }) + '\n\n';
}

const TAG = '<dsx:shell >echo ok</dsx:shell>';

test('a tag read in a reasoning delta is reported, and the page keeps its reasoning', () => {
  const events = [];
  const rewriter = createEventRewriter({ sessionId: 'chat', onEvent: (event) => events.push(event) });
  const out = rewriter.push(frame([
    { type: 'start', messageId: 'm1' },
    { type: 'reasoning-delta', delta: 'I should run it. ' },
    { type: 'reasoning-delta', delta: TAG },
    { type: 'text-delta', delta: '' },
    { type: 'finish' },
  ]));
  const calls = events.filter((event) => event.type === 'reasoning-call');
  assert.equal(calls.length, 1, 'the plan is reported once');
  assert.equal(calls[0].tool, 'shell');
  assert.equal(calls[0].command, 'echo ok');
  assert.equal(calls[0].live, true);
  assert.match(out, /echo ok/, 'the page still receives the reasoning it drew');
  const end = events.find((event) => event.type === 'reply-end');
  assert.deepEqual(end.reasoningCalls, [{ tool: 'shell', command: 'echo ok', incomplete: false }]);
});

test('the same plan repeated in one delta is reported once', () => {
  const events = [];
  const rewriter = createEventRewriter({ sessionId: 'chat', onEvent: (event) => events.push(event) });
  rewriter.push(frame([
    { type: 'start', messageId: 'm1' },
    { type: 'reasoning-delta', delta: `${TAG}${TAG}` },
    { type: 'finish' },
  ]));
  assert.equal(events.filter((event) => event.type === 'reasoning-call').length, 1);
});

test('each turn of one subscription gets a fresh reasoning scan', () => {
  const events = [];
  const rewriter = createEventRewriter({ sessionId: 'chat', onEvent: (event) => events.push(event) });
  rewriter.push(frame([
    { type: 'start', messageId: 'm1' },
    { type: 'reasoning-delta', delta: TAG },
    { type: 'finish' },
  ]));
  rewriter.push(frame([
    { type: 'start', messageId: 'm2' },
    { type: 'reasoning-delta', delta: TAG },
  ]));
  const calls = events.filter((event) => event.type === 'reasoning-call');
  assert.equal(calls.length, 2, 'a flushed scanner would have swallowed the second turn');
  assert.equal(calls[1].messageId, 'm2');
});

test('a tag in the answer is still a call, not a plan', () => {
  const events = [];
  const calls = [];
  const rewriter = createEventRewriter({ sessionId: 'chat', onEvent: (event) => events.push(event), onCall: (call) => calls.push(call) });
  rewriter.push(frame([
    { type: 'start', messageId: 'm1' },
    { type: 'text-delta', delta: TAG },
    { type: 'finish' },
  ]));
  assert.equal(events.filter((event) => event.type === 'reasoning-call').length, 0);
  assert.equal(calls.length, 1, 'answer text still runs its call');
});
