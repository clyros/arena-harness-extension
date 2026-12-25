'use strict';

// The two loops measured live on 2026-11-24: eight reads of three files while the model said the results
// had not come back, and seventeen `status="rejected"` results all carrying the step-budget note. The
// fixes are small; these tests run the shipped decision functions so the loops cannot quietly return.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { executionFixture } = require('./execution-regression-fixture.cjs');
const root = path.join(__dirname, '..', '..', 'extension');
const CONTENT = fs.readFileSync(path.join(root, 'content.js'), 'utf8');
const HOOK = fs.readFileSync(path.join(root, 'page-hook.js'), 'utf8');
const NET = fs.readFileSync(path.join(root, 'providers', 'arena', 'net.js'), 'utf8');

function slice(source, from, to) {
  const start = source.indexOf(from);
  assert.ok(start >= 0, `${from} remains in the shipped file`);
  const end = source.indexOf(to, start);
  assert.ok(end > start, `${to} remains after ${from}`);
  return source.slice(start, end);
}

const REFUSE = slice(CONTENT, '  function refuseCommand(id, note) {', '  function rejectCommand(id) {');

function refusalHarness(limit = 3) {
  const sent = [];
  const context = {
    store: { set: (id, patch) => ({ id, ...patch }) },
    sendResult: (tool, result) => sent.push({ tool, result }),
    STEP_LIMIT_NOTE: (n) => `stopped after ${n}`,
    toolStepLimit: () => limit,
    stepLimitHit: false,
  };
  vm.createContext(context);
  vm.runInContext(`${REFUSE}\n;globalThis.__api = { refuseCommand, isHit: () => stepLimitHit };`, context);
  return { context, sent, api: context.__api };
}

test('a spent step budget answers once, then stays silent until a user turn', () => {
  const { context, sent, api } = refusalHarness();
  const note = 'stopped after 3';
  api.refuseCommand('a', note);
  api.refuseCommand('b', note);
  api.refuseCommand('c', note);
  assert.equal(sent.length, 1, 'one refusal result, so only one follow-up turn is woken');
  assert.equal(api.isHit(), true);
  // A real user message clears the latch; the next job may refuse once again.
  context.stepLimitHit = false;
  api.refuseCommand('d', note);
  assert.equal(sent.length, 2);
});

test('a refusal for any other reason is never suppressed', () => {
  const { sent, api } = refusalHarness();
  api.refuseCommand('a', 'The user rejected this. It did not run.');
  api.refuseCommand('b', 'The user rejected this. It did not run.');
  assert.equal(sent.length, 2);
});

test('the refusal note tells the model that no further calls will be answered', () => {
  assert.match(CONTENT, /No further tool calls in this job will be answered/);
  assert.match(CONTENT, /Do not write another call/);
});

test('grep of the same path executes each pattern and returns its own matches', () => {
  const h = executionFixture();
  for (const [id, pattern, output] of [['one','alpha','src/a:alpha'], ['two','beta','src/b:beta']]) {
    h.run({ id, kind: 'grep', path: 'src', command: pattern, attributes: { path: 'src', glob: '*.js' } });
    h.finish(output, { id }); h.b.turn.id = 'next';
  }
  assert.deepEqual(h.posted.map(m => [m.path, m.body]), [['src','alpha'], ['src','beta']]);
  assert.deepEqual(h.sent.map(r => r.output), ['src/a:alpha', 'src/b:beta']);
});

test('only equal invocation and payload may reuse a cached read', () => {
  const h = executionFixture();
  const read = { kind: 'read', path: 'a', command: '', attributes: { path: 'a', offset: '1', limit: '4' } };
  h.run(read); h.finish('lines 1-4'); h.b.turn.id = 'next';
  h.run({ ...read, attributes: { limit: '4', offset: '1', path: 'a' } });
  assert.equal(h.posted.length, 1, 'attribute insertion order is not a different request');
  assert.equal(h.sent.at(-1).output, 'lines 1-4');
  h.run({ ...read, attributes: { ...read.attributes, offset: '5' } });
  assert.equal(h.sent.length, 2, 'no earlier output for another range');
  assert.equal(h.posted.at(-1).offset, '5');
});

test('switching workspace while a read is running cannot cache A output as B output', () => {
  const h = executionFixture();
  const read = { kind: 'read', path: 'a', command: '', attributes: { path: 'a' }, cwd: 'src' };
  h.run(read);
  h.b.settings.cwd = '/another-workspace'; h.finish('contents in A'); h.b.turn.id = 'next';
  h.run(read);
  assert.deepEqual(h.posted.map(m => m.workspace), ['/work', '/another-workspace']);
  assert.deepEqual(h.sent.map(r => r.output), ['contents in A'], 'B must wait for its own read');
  h.finish('contents in B');
  h.b.settings.cwd = '/work'; h.b.turn.id = 'back-in-A';
  h.run(read);
  assert.equal(h.posted.length, 2, 'the original invocation can still reuse its A result');
  assert.deepEqual(h.sent.map(r => r.output), ['contents in A', 'contents in B', 'contents in A']);
});

test('successful undo invalidates an otherwise identical read replay', async () => {
  const h = executionFixture();
  const read = { kind: 'read', path: 'a', command: '', attributes: { path: 'a' }, adoptId: 'row' };
  h.run(read); h.finish('before undo');
  h.b.hostInfo.features = ['checkpoints'];
  h.b.askHost = async () => ({ restored: [{ action: 'restored', path: 'a' }] });
  await h.b.undoChanges(1); h.b.turn.id = 'next'; h.run(read);
  assert.equal(h.posted.length, 2); assert.equal(h.sent.length, 1);
});

test('a write, edit, shell command or new user message invalidates cached reads', () => {
  const finish = slice(CONTENT, '  function finishCommand(message) {', '\n  function sendResult(tool, result) {');
  assert.equal((finish.match(/readResults\.clear\(\);/g) || []).length, 2, 'shell and write/edit');
  const userTurn = slice(CONTENT, "      case 'user-turn':", "      case 'stream-start':");
  assert.match(userTurn, /toolSteps = 0;/);
  assert.match(userTurn, /stepLimitHit = false;/);
  assert.match(userTurn, /readResults\.clear\(\);/);
});

test('the stall recovery cannot wake a turn while the budget is spent', () => {
  const recover = slice(CONTENT, '  function recoverStalledReply() {', '  setInterval(recoverStalledReply');
  assert.match(recover, /if \(stepLimitHit\) return;/);
});

test('the scan preserves a spent budget in the same chat and resets it on a switch', () => {
  const end = '}, FULL_SCAN_MS);';
  const stop = CONTENT.indexOf(end);
  const start = CONTENT.lastIndexOf('setInterval(', stop);
  assert.ok(start >= 0 && stop > start);
  const gate = slice(CONTENT, '  function toolStopNote()', '\n  }') + '\n  }';
  let chat = 'first';
  let scan;
  const state = {
    setInterval(fn) { scan = fn; }, FULL_SCAN_MS: 1500,
    document: { hidden: true }, // Skip DOM work after session handling.
    chatSessionId: () => chat, lastChatSession: null,
    permission: { revoke() {} }, invalidateAttachmentMetadata() {},
    resultGeneration: 0, bumpRecoveryEpoch() {}, clearTurnSettle() {},
    liveBoundary: null, turn: null, cardScroll: null,
    adoptedCommandResults: new Map(), readResults: new Map([['file', 'old']]),
    settings: { stopAfterTasks: true }, toolStepLimit: () => 3,
    STEP_LIMIT_NOTE: () => 'spent', TASKS_DONE_NOTE: 'done',
    toolSteps: 3, stepLimitHit: true, tasksComplete: false,
  };
  vm.runInNewContext(`'use strict';\n${gate}\n${CONTENT.slice(start, stop + end.length)}`, state);
  scan(); // Establish the initial chat.
  scan();
  assert.equal(state.toolStopNote(), 'spent');
  assert.equal(state.stepLimitHit, true);
  assert.equal(state.readResults.get('file'), 'old');

  state.tasksComplete = true;
  chat = 'second';
  scan();
  assert.equal(state.toolStopNote(), null);
  assert.equal(state.toolSteps, 0);
  assert.equal(state.stepLimitHit, false);
  assert.equal(state.tasksComplete, false);
  assert.equal(state.readResults.size, 0);

  state.toolSteps = 1;
  scan();
  assert.equal(state.toolSteps, 1, 'the new chat gets a fresh budget only once');
});

test('Agent Mode events chunks refresh the byte-quiet clock', () => {
  const events = slice(NET, '  function rewriteEventStream(', '  async function eventsCall(');
  assert.match(events, /core\.streamActivity\(\{ sessionId \}\)/,
    'a reply longer than ten seconds is not mistaken for a dead stream');
  const comparison = slice(NET, '    const transform = new TransformStream({', '    const headers = new Headers(');
  assert.match(comparison, /core\.streamActivity\(\{ sessionId: request\.sessionId \}\)/);
  assert.match(HOOK, /const RESULT_QUIET_MS = 10000;/);
  assert.match(HOOK, /if \(quiet < RESULT_QUIET_MS\) \{/);
});

test('a self-closing call is hidden by the display scrub', () => {
  const range = slice(CONTENT, '  function renderedTagRange(text) {', '  // Cut a raw tool block');
  assert.match(range, /\.test\(open\[0\]\)\) return \{ start: open\.index/);
  assert.match(range, /openings\.lastIndex = after;/);
});

test('a finished turn does not make the next result wait out the gap', () => {
  // The gap exists so a second result does not land while the model is still writing its reply to the first. Once the
  // reply is over there is nothing left to collide with — measured 2026-11-27, 4.5 s of pure delay after a turn that
  // had already finished.
  assert.ok(HOOK.includes('if (activeStreams === 0) lastResultAt = 0;'));
});
