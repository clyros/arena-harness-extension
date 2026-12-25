'use strict';

// A repair is the harness speaking, not a tool reporting. The distinction matters on a site whose agent has its own
// idea of what a tool result is: measured 2026-12-03, a continuation notice arrived as a `todo` result and Linear's
// agent answered "the notice refers to a checklist tag, not the Windows inventory command… I won't resend it based on
// an unrelated notice" — it read the harness's instruction as one of its own checklists and ignored it.
//
// `page-hook` already knows the shape: a single result marked `plain` is sent as the person's words instead of inside
// a result block. Two repairs were using it (`no-access`, `mcp-hand-back`); the three that fire most often were not.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const vm = require('node:vm');
const { section } = require('./execution-regression-fixture.cjs');
const CONTENT = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'content.js'), 'utf8');
const HOOK = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'page-hook.js'), 'utf8');

// Anchored on the thing that makes each repair unique: its id, or the call that builds its text. A bare
// `command: 'todo'` would find a real todo result, which is the very shape being distinguished from.
function repair(anchor) {
  const at = CONTENT.indexOf(anchor);
  assert.ok(at > 0, `${anchor} is still in the file`);
  return CONTENT.slice(at, at + 900);
}

test('a stalled reply sends one plain continuation rather than a tool result', () => {
  const sent = [];
  const ctx = { settings: { cwd: '/work', autoRecover: true }, hostInfo: { home: '/home' },
    chatSessionId: () => 'chat', resultDocumentId: 'document', resultGeneration: 1, pageDeliveryEpoch: 1,
    ui: { stopReply: () => true }, stepLimitHit: false, streamsOpen: 1, lastPageEventAt: 0, STALL_MS: 1, STALL_RETRY_MS: 1,
    store: { list: () => [] }, todoLists: { chat: { tasks: ['open'] } }, DsxTodo: { openTasks: t => t, describeNudge: () => 'continue' },
    crypto: require('node:crypto').webcrypto, transportInterrupted: false, postToPage: m => sent.push(m) };
  vm.runInNewContext(section('  let stallHandledAt', '  setInterval(recoverStalledReply') + ';recoverStalledReply();recoverStalledReply();', ctx);
  assert.deepEqual(sent.map(m => [m.type, m.sessionId, m.results.length, m.results[0].plain, m.results[0].output]),
    [['send-results', 'chat', 1, true, 'continue']]);
});

test('a repair that fires on every stall is sent as the person speaking', () => {
  for (const anchor of ['nudge-continue-', 'nudge-empty-', 'id: `nudge-${replyKey']) {
    assert.match(repair(anchor), /plain: true/, `${anchor} is not a tool result`);
  }
});

test('the two that already knew still say so', () => {
  for (const anchor of ["command: 'no-access',", "command: 'mcp-hand-back',"]) {
    assert.match(repair(anchor), /plain: true/, `${anchor} keeps its shape`);
  }
});

test('the hook honours the mark rather than wrapping it in a result block', () => {
  // The half that makes the flag mean anything.
  assert.match(HOOK, /ordered\[0\]\.plain === true\) return String\(ordered\[0\]\.output \|\| ''\)/);
  // And a repair is sent alone: a batch of results plus a correction would be one message, and the correction would
  // read as a tool output again.
  assert.match(CONTENT, /results: \[\{/, 'a repair is its own message');
});
