'use strict';
// The automatic-change limit: how many changes run in a row before one asks, and that 0 means none asks.
// The gate is read out of content.js and run with stubs, so the test follows the code that ships.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'content.js'), 'utf8');

function slice(from, to) {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start + 1);
  assert.ok(start > 0 && end > start, `content.js has the block from ${JSON.stringify(from)}`);
  return source.slice(start, end);
}

// The three pieces `decide` needs: the preset test, the workspace test, and the decision itself.
const BLOCK = [
  slice('  let autoTurns = 0;', '  // The calls of the reply being read'),
  slice('  // Plan mode never skips a question', '  // ---- One reply, several calls'),
  slice('  // Reading sends file contents to the chat site', '  function handleToolCall(event) {'),
  slice('  function decide(id) {', '  // Sends the whole reply back at once, once the reply has ended'),
].join('\n');

function harness(overrides = {}) {
  const tools = new Map();
  const runs = [];
  const refused = [];
  const store = {
    get: (id) => tools.get(id),
    set: (id, patch) => {
      const next = { ...(tools.get(id) || {}), ...patch };
      tools.set(id, next);
      return next;
    },
    list: () => [...tools.values()],
  };
  const ctx = {
    // The older tests below are about the change budget alone, so this harness leaves the new
    // tool-call budget off by default. The tests that exercise it opt in with an override.
    settings: { mode: 'bypass', cwd: 'C:/work', maxAutoTurns: 25, maxToolSteps: 0, stopAfterTasks: false, ...overrides },
    DEFAULT_SETTINGS: { maxAutoTurns: 25, maxToolSteps: 20 },
    TASKS_DONE_NOTE: 'the task list is already complete',
    STEP_LIMIT_NOTE: (limit) => `stopped after ${limit} tool calls`,
    chatSessionId: () => 'current',
    permission: { allowed: () => false },
    hostInfo: { platform: 'win32' },
    READ_ONLY_TOOLS: new Set(['read', 'glob', 'grep']),
    WORKSPACE_WRITE_TOOLS: new Set(['write', 'edit']),
    PLAN_BLOCKED_TOOLS: new Set(['write', 'edit', 'mcp']),
    PLAN_REFUSED_NOTE: 'plan refuses this',
    PLAN_SHELL_NOTE: 'plan asks about this command',
    SENSITIVE_PATH: /(^|\/)(\.env(\.[^/]*)?|\.netrc|\.npmrc|\.pypirc|id_(rsa|dsa|ecdsa|ed25519)|credentials(\.[^/]*)?|[^/]*\.(pem|key|pfx|p12))$|(^|\/)(\.ssh|\.aws|\.gnupg)(\/|$)/i,
    store,
    runCommand: (id, options) => runs.push({ id, autoRun: options ? options.autoRun === true : false }),
    refuseCommand: (id, why) => refused.push({ id, why }),
    runTodo: (id) => runs.push({ id, todo: true }),
  };
  vm.createContext(ctx);
  vm.runInContext(`${BLOCK}\n;globalThis.__api = { decide, autoTurnLimit, toolStepLimit, toolStopNote, setTasksComplete: (value) => { tasksComplete = value; }, setToolSteps: (value) => { toolSteps = value; } };`, ctx);
  return { ctx, api: ctx.__api, tools, runs, refused, store };
}

// One call of the reply, as the content script stores it before deciding what to do with it.
function call(store, id, kind = 'shell', extra = {}) {
  store.set(id, { id, kind, sessionId: 'current', command: 'npm test', path: 'C:/work/a.txt', attributes: {}, status: 'awaiting', pausedReason: null, ...extra });
}

test('glob accepts a tag body or pattern attribute and rejects an empty search', () => {
  const { createToolScanner } = require('../../extension/lib/tool-scanner');
  const { store, api, runs, refused } = harness();
  for (const [id, tag] of [['body', '<dsx:glob>*.js</dsx:glob>'], ['attribute', '<dsx:glob pattern="*.js"/>'], ['empty', '<dsx:glob pattern="  "/>']]) {
    const scanner = createToolScanner({ nextId: () => id, onCall(event) {
      call(store, id, 'glob', event);
      api.decide(id);
    } });
    scanner.push(tag);
    scanner.flush();
  }
  assert.deepEqual(runs.map(r => r.id), ['body', 'attribute']);
  assert.deepEqual(refused.map(r => r.id), ['empty']);
});

test('Full access does not ask again at the automatic-change limit', () => {
  const { api, tools, runs, store } = harness();
  for (let index = 1; index <= 25; index += 1) {
    call(store, `c${index}`);
    api.decide(`c${index}`);
  }
  assert.equal(runs.length, 25, 'the first 25 changes run by themselves');
  assert.equal([...tools.values()].filter((tool) => tool.pausedReason).length, 0, 'and none of them asks');

  call(store, 'c26');
  api.decide('c26');
  assert.equal(runs.length, 26);

  assert.equal(tools.get("c26").pausedReason, null);
});

test('the limit is the stored number, not a fixed 25', () => {
  const { api, tools, runs, store, ctx } = harness({ mode: 'ask', maxAutoTurns: 50 });
  ctx.permission.allowed = () => true;
  for (let index = 1; index <= 26; index += 1) {
    call(store, `c${index}`);
    api.decide(`c${index}`);
  }
  assert.equal(runs.length, 26, 'a limit of 50 lets the twenty-sixth through');
  for (let index = 27; index <= 50; index += 1) {
    call(store, `c${index}`);
    api.decide(`c${index}`);
  }
  assert.equal(runs.length, 50);
  call(store, 'c51');
  api.decide('c51');
  assert.equal(runs.length, 50, 'the fifty-first asks');
  assert.match(tools.get('c51').pausedReason, /Paused after 50 automatic changes in a row/);
});

test('a limit of 0 never asks, however long the run is', () => {
  const { api, tools, runs, store, ctx } = harness({ mode: 'ask', maxAutoTurns: 0 });
  ctx.permission.allowed = () => true;
  for (let index = 1; index <= 120; index += 1) {
    call(store, `c${index}`);
    api.decide(`c${index}`);
  }
  assert.equal(runs.length, 120, 'every change runs');
  assert.equal([...tools.values()].filter((tool) => tool.pausedReason).length, 0, 'nothing asks');
});

test('reads never count towards the limit', () => {
  const { api, tools, runs, store, ctx } = harness({ mode: 'ask', maxAutoTurns: 1 });
  ctx.permission.allowed = () => true;
  for (let index = 1; index <= 40; index += 1) {
    call(store, `r${index}`, 'read');
    api.decide(`r${index}`);
  }
  assert.equal(runs.length, 40, 'the reads run');
  call(store, 'c1');
  api.decide('c1');
  assert.equal(runs.length, 41, 'and the change after them still runs by itself');
  assert.equal(tools.get('c1').pausedReason, null);
  call(store, 'c2');
  api.decide('c2');
  assert.equal(runs.length, 41);
  assert.match(tools.get('c2').pausedReason, /Paused after 1 automatic/);
});

test('Full access never authorizes a command from another or unidentified chat', () => {
  const { api, runs, store } = harness();
  for (const sessionId of [null, 'other']) {
    call(store, 'command', 'shell', { sessionId });
    api.decide('command');
  }
  assert.equal(runs.length, 0);
});

test('a stored limit that is not a number falls back to 25 rather than to never asking', () => {
  for (const broken of ['', 'many', null, undefined, -5, NaN]) {
    const { api } = harness({ maxAutoTurns: broken });
    assert.equal(api.autoTurnLimit(), 25, `maxAutoTurns ${String(broken)} reads as the default`);
  }
  const { api } = harness({ maxAutoTurns: '100' });
  assert.equal(api.autoTurnLimit(), 100, 'a number stored as text still counts');
});

test('the preset still decides what runs at all: Read Only asks before a command whatever the limit', () => {
  const { api, tools, runs, store } = harness({ mode: 'ask', maxAutoTurns: 0 });
  call(store, 'c1');
  api.decide('c1');
  assert.equal(runs.length, 0, 'a command in Read Only waits for the user');
  assert.equal(tools.get('c1').pausedReason, null, 'and it is not a paused card: it is a plain question');
});

// 1.1.9: the change budget alone could not stop the read loop seen live (23 steps, eight minutes).
test('reads count towards the tool-call budget and the next one is refused', () => {
  const { api, runs, refused, store } = harness({ maxToolSteps: 3, stopAfterTasks: false });
  for (let index = 1; index <= 3; index += 1) {
    call(store, `r${index}`, 'read');
    api.decide(`r${index}`);
  }
  assert.equal(runs.length, 3, 'the first three reads run');
  call(store, 'r4', 'read');
  api.decide('r4');
  assert.equal(runs.length, 3, 'the fourth does not run');
  assert.equal(refused.length, 1, 'it is answered with a refusal, not a paused card');
  assert.match(refused[0].why, /stopped after 3 tool calls/, 'the model is told why it must stop');
});

test('a completed task list stops later calls even with no step limit', () => {
  const { api, runs, refused, store } = harness({ maxToolSteps: 0, stopAfterTasks: true });
  api.setTasksComplete(true);
  call(store, 'r1', 'read');
  api.decide('r1');
  assert.equal(runs.length, 0, 'the read after the closing list does not run');
  assert.equal(refused.length, 1, 'the model gets one clear stop result');
  assert.match(refused[0].why, /task list is already complete/);
});

test('an unfinished list reopens the job and a step limit of 0 is unlimited', () => {
  const { api, runs, refused, store } = harness({ maxToolSteps: 0, stopAfterTasks: true });
  api.setTasksComplete(false);
  for (let index = 1; index <= 30; index += 1) {
    call(store, `r${index}`, 'read');
    api.decide(`r${index}`);
  }
  assert.equal(runs.length, 30, 'every read runs');
  assert.equal(refused.length, 0, 'nothing is refused');
});

test('a stored tool-step limit that is not a number falls back to 20', () => {
  for (const broken of ['', 'many', null, undefined, -5, NaN, true]) {
    const { api } = harness({ maxToolSteps: broken });
    assert.equal(api.toolStepLimit(), 20, `maxToolSteps ${String(broken)} reads as the default`);
  }
  const { api } = harness({ maxToolSteps: '12' });
  assert.equal(api.toolStepLimit(), 12, 'a number stored as text still counts');
});

test('blank glob never reaches dispatch', () => {
  for (const mode of ['bypass', 'ask', 'plan']) {
    for (const command of ['', '   ']) {
      const h = harness({ mode });
      h.tools.set('blank', { kind: 'glob', command });
      h.api.decide('blank');
      assert.equal(h.runs.length, 0);
      assert.equal(h.refused.length, 1);
      assert.match(h.refused[0].why, /pattern is empty/);
    }
  }
});

test('Workspace Write counts only automatic edits within the active workspace', () => {
  const { api, store, runs } = harness({ mode: 'workspace', maxAutoTurns: 1 });
  call(store, 'outside', 'edit', { path: 'D:/other/a.txt' });
  call(store, 'other-chat', 'edit', { sessionId: 'other' });
  call(store, 'first', 'edit');
  call(store, 'second', 'edit');
  for (const id of ['outside', 'other-chat', 'first', 'second']) api.decide(id);
  assert.deepEqual(runs, [{ id: 'first', autoRun: true }]);
  assert.match(store.get('second').pausedReason, /Paused after 1 automatic/);
});
