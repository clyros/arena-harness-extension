'use strict';

// The list a model leaves behind when a task finishes: who tells it to close the list out, and what it is told
// about the list it has on screen. Three separate places decide that, so all three are checked here.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { parseTodos, mergeTasks, describeSaved } = require('../../extension/lib/todo.js');
const Protocol = require('../../extension/lib/protocol.js');
const { createRecovery } = require('../../extension/lib/recovery.js');

const CONTENT = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'content.js'), 'utf8');

test('a task left in hand is worth the reminder even when the list was not rewritten', () => {
  const recovery = createRecovery();
  const base = { live: true, answer: 'Done — the suite passes.', openTasks: 2 };
  assert.equal(recovery.allowNudge({ ...base, listTouched: false, listStale: false }), false,
    'a list an earlier job left behind says nothing about this one');
  assert.equal(recovery.allowNudge({ ...base, listTouched: false, listStale: true }), true,
    'a task still marked [~] after the reply ended is a claim about the present');
  assert.equal(recovery.allowNudge({ ...base, listTouched: true, listStale: false }), true);
  assert.equal(recovery.allowNudge({ ...base, listTouched: true, listStale: true }), false,
    'the budget is two per user turn, however the list got here');
  recovery.userTurn();
  assert.equal(recovery.allowNudge({ ...base, listTouched: false, listStale: true }), true,
    'the user writing starts the count again');
});

test('the answer counts the list on screen, not only the rewrite', () => {
  const before = parseTodos('[x] Read the config\n[~] Run the tests');
  const written = parseTodos('[x] Run the tests');
  const merged = mergeTasks(before, written);
  assert.equal(describeSaved(written), 'Task list saved: 1 of 1 done. Every task is done.');
  assert.equal(describeSaved(merged), 'Task list saved: 2 of 2 done. Every task is done.');

  // The content script answers from what applyTodo stored.
  assert.match(CONTENT, /const tasks = applyTodo\(tool\) \|\| globalThis\.DsxTodo\.parseTodos\(tool\.command\);/);
  assert.match(CONTENT, /const summary = globalThis\.DsxTodo\.describeSaved\(tasks\);/);
});

test('the nudge gate reads the list, not only the turn', () => {
  const start = CONTENT.indexOf('  function nudgeLater(message) {');
  const end = CONTENT.indexOf('\n  // A reply that ended with nothing in it', start);
  assert.notEqual(start, -1);
  assert.ok(end > start, 'the gate is bounded');
  const gate = CONTENT.slice(start, end);
  assert.match(gate, /if \(!settings\.autoNudge\) return false;/);
  assert.match(gate, /if \(!todoTouchedThisTurn && !listStale && !listRecent\) return false;/,
    'a list written recently opens the gate too: on a long job the list is written once and worked through');
  assert.match(gate, /const listStale = list\.tasks\.some\(\(task\) => task\.status === 'active'\);/);
  assert.match(gate, /listTouched: todoTouchedThisTurn \|\| listRecent,/);
  assert.ok(gate.indexOf('if (!open.length) return false;') < gate.indexOf('const listStale'),
    'the stale read happens only once there is a list to read');
});

test('both prompt shapes tell the model how the job ends', () => {
  const full = Protocol.buildSystemPrompt({ platform: 'win32' });
  assert.match(full, /finish with every task done or removed/);
  const compact = Protocol.injectPrompt('x', { platform: 'win32' }, { full: false });
  assert.match(compact, /the last reply of the job writes the list once more with nothing left at \[~\]/);
});
// The closing list is a display update, not a call. Answering it starts another turn in which the model writes the
// same list again, and that one is answered again: seen live as five identical final answers, each with the closing
// list, two to four seconds apart. A list written with another call is still answered with that call's result.
test('a closing list written alone is applied without waking the model', () => {
  const start = CONTENT.indexOf('  function runTodo(id) {');
  const end = CONTENT.indexOf('\n  // The list of the chat that is open.', start);
  assert.ok(start >= 0 && end > start, 'runTodo remains extractable');
  const BODY = CONTENT.slice(start, end);

  const run = (tasks, ids) => {
    let sent = null;
    const context = {
      store: {
        get: () => ({ id: 't1', command: 'todo' }),
        set: (_id, patch) => ({ id: 't1', ...patch }),
      },
      markExecuted: () => {},
      applyTodo: () => tasks,
      currentTurn: () => ({ ids }),
      sendResult: (_tool, result) => { sent = result; },
      globalThis: { DsxTodo: { describeSaved: () => 'Task list saved: 2 of 2 done. Every task is done.', parseTodos: () => tasks } },
      Date,
    };
    require('node:vm').runInNewContext(`${BODY}\nrunTodo('t1');`, context);
    return sent;
  };

  assert.strictEqual(run([{ text: 'a', status: 'done' }, { text: 'b', status: 'done' }], ['t1']), null, 'all done, alone: silent');
  assert.strictEqual(run([], ['t1']), null, 'cleared alone: silent');
  assert.notStrictEqual(run([{ text: 'a', status: 'done' }, { text: 'b', status: 'active' }], ['t1']), null, 'an unfinished list is answered');
  assert.notStrictEqual(run([{ text: 'a', status: 'done' }], ['t1', 'r1']), null, 'a list written with a call is answered');
});

// A chat that was open while the one-line list was still misread kept the collapsed entry in sessionStorage, and
// the stored rank stops the history replay from re-reading it. The list has to be repaired where it is read, or the
// chat shows one item for ever and the model keeps reporting that its update did not render (measured 2026-12-01).
test('a list stored as one semicolon-joined task is split again when it is read back', () => {
  const start = CONTENT.indexOf('  function readTodoLists() {');
  const end = CONTENT.indexOf('  function saveTodoLists() {', start);
  assert.ok(start > 0 && end > start, 'readTodoLists remains extractable');
  const stored = JSON.stringify({
    chat: {
      tasks: [{ text: 'Read guidance; [x] Apply styling; [ ] Run checks', status: 'done' }],
      rank: 1001,
    },
  });
  const context = {
    sessionStorage: { getItem: (key) => (key === 'dsx-todos' ? stored : null) },
    JSON,
    DsxTodo: require('../../extension/lib/todo.js'),
  };
  require('node:vm').runInNewContext(
    `const TODO_KEY = 'dsx-todos';\n${CONTENT.slice(start, end)}\n;this.read = readTodoLists;`,
    context,
  );
  const tasks = [...context.read().chat.tasks];
  assert.deepEqual(tasks.map((task) => task.status), ['done', 'done', 'pending']);
  assert.deepEqual(tasks.map((task) => task.text), ['Read guidance', 'Apply styling', 'Run checks']);
});

// The list above the composer is keyed by the chat's id. Linear addresses an agent chat by slug, so a uuid regex
// read against the address never matched and the panel stayed empty while the card counted the list — the model
// itself reported "the task-list update failed to render" (measured 2026-12-01).
test('the task list is keyed by the id the site gives, not by a uuid in the address', () => {
  const start = CONTENT.indexOf('  function renderTodos() {');
  const end = CONTENT.indexOf('  // The user approved the plan', start);
  assert.ok(start > 0 && end > start, 'renderTodos remains extractable');
  const body = CONTENT.slice(start, end);
  assert.match(body, /const session = chatSessionId\(\);/);
  assert.match(body, /todoLists\[session\]/);
  assert.doesNotMatch(body, /SESSION_IN_PATH/, 'a slug-addressed chat would never match a uuid');
});
