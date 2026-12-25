'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseTodos, countDone, describeSaved, titleOf, mergeTasks, openTasks, MAX_TASKS } = require('../../extension/lib/todo.js');
const Protocol = require('../../extension/lib/protocol.js');
const { createToolScanner } = require('../../extension/lib/tool-scanner.js');

test('parseTodos reads the three marks', () => {
  const tasks = parseTodos('[x] Read the config\n[~] Fix the parser\n[ ] Run the tests');
  assert.deepEqual(tasks, [
    { text: 'Read the config', status: 'done' },
    { text: 'Fix the parser', status: 'active' },
    { text: 'Run the tests', status: 'pending' },
  ]);
  assert.equal(countDone(tasks), 1);
});

test('parseTodos accepts the ways a model writes a checklist', () => {
  const tasks = parseTodos('- [X] one\n* [>] two\n1. [ ] three\n2) [] four\n  - [✓] five\n[-] six');
  assert.deepEqual(tasks.map((task) => task.status), ['done', 'active', 'pending', 'pending', 'done', 'pending']);
  assert.deepEqual(tasks.map((task) => task.text), ['one', 'two', 'three', 'four', 'five', 'six']);
});

test('a whole list written on one line is still a list', () => {
  // Linear's site rule asks for each tag on one line, and the model answered by joining the list with semicolons.
  // Read as one task it said "Tasks 1/1" and "Every task is done", which blocked every later call with the done
  // note. Measured live 2026-12-01.
  const oneLine = '[x] Read design guidance and inspect the interface; [~] Apply native styling and interaction improvements; [ ] Build and run regression checks';
  assert.deepEqual(parseTodos(oneLine), [
    { text: 'Read design guidance and inspect the interface', status: 'done' },
    { text: 'Apply native styling and interaction improvements', status: 'active' },
    { text: 'Build and run regression checks', status: 'pending' },
  ]);
  assert.equal(titleOf(parseTodos(oneLine)), 'Tasks 1/3');
  assert.equal(describeSaved(parseTodos(oneLine)), 'Task list saved: 1 of 3 done. Working on: Apply native styling and interaction improvements');
  // A semicolon that is not followed by a box belongs to the task's own text.
  assert.deepEqual(parseTodos('[x] Fix the parser; add tests'), [{ text: 'Fix the parser; add tests', status: 'done' }]);
  // A sentence that merely mentions a box is still prose, not the tail of a list.
  assert.deepEqual(parseTodos('Here is the list: [x] a; [ ] b'), []);
});

test('a line without a box is prose, not a task', () => {
  // An answer that explains the tag in backticks once had its own lines read as tasks, so only a boxed line counts.
  assert.deepEqual(parseTodos('seven\n- eight\n* nine\n1. ten'), []);
});

test('parseTodos skips blank lines and boxes with no text, and keeps one task active', () => {
  assert.deepEqual(parseTodos(''), []);
  assert.deepEqual(parseTodos(null), []);
  assert.deepEqual(parseTodos('\n\n[ ]\n[x]   \n'), []);
  const tasks = parseTodos('[~] first\n[~] second\n[ ] third');
  assert.deepEqual(tasks.map((task) => task.status), ['active', 'pending', 'pending']);
});

test('parseTodos limits how many tasks, and how long each one is', () => {
  const many = Array.from({ length: MAX_TASKS + 10 }, (_, index) => `[ ] task ${index}`).join('\n');
  assert.equal(parseTodos(many).length, MAX_TASKS);
  assert.equal(parseTodos(`[ ] ${'x'.repeat(1000)}`)[0].text.length, 200);
});

test('the answer to the model says how far the list is', () => {
  assert.equal(describeSaved([]), 'The task list is now empty.');
  assert.equal(describeSaved(parseTodos('[x] a\n[~] b\n[ ] c')), 'Task list saved: 1 of 3 done. Working on: b');
  assert.equal(describeSaved(parseTodos('[x] a\n[x] b')), 'Task list saved: 2 of 2 done. Every task is done.');
  assert.match(describeSaved(parseTodos('[x] a\n[ ] b')), /No task is marked as being worked on/);
  assert.equal(titleOf(parseTodos('[x] a\n[ ] b')), 'Tasks 1/2');
  assert.equal(titleOf([]), 'Tasks cleared');
});

test('todo is a tool the stream filter recognises, and the prompt teaches it', () => {
  assert.ok(Protocol.TOOL_NAMES.includes('todo'));
  const calls = [];
  const scanner = createToolScanner({ nextId: () => 't-1', onCall: (call) => calls.push(call) });
  const shown = scanner.push('On it.\n<dsx:todo>\n[~] one\n[ ] two\n</dsx:todo>\n<dsx:read path="a.js"></dsx:read>') + scanner.flush();
  assert.equal(calls[0].tool, 'todo');
  assert.equal(calls[0].command, '[~] one\n[ ] two');
  assert.doesNotMatch(shown, /\[~\]/);

  assert.match(Protocol.buildSystemPrompt({ platform: 'win32' }), /<dsx:todo>/);
  assert.match(Protocol.injectPrompt('x', { platform: 'win32' }, { full: false }), /<dsx:todo>/);
  assert.equal(Protocol.stripInjected(Protocol.injectPrompt('x', { platform: 'win32' }, { full: true })), 'x');
});

test('the words after a task list are the answer, not output it has not seen yet', () => {
  // A command holds back the text after it, because the model there is describing a result it does not have. A list
  // runs nothing, so a reply that was the list and a closing line lost that line: measured 2026-12-07, the page drew
  // an empty answer under the model's badge and the task list it had written.
  const calls = [];
  const scanner = createToolScanner({ nextId: () => 't-1', onCall: (call) => calls.push(call) });
  const shown = scanner.push('<dsx:todo>[~] one</dsx:todo>\nBench is warm.') + scanner.flush();
  assert.equal(calls.length, 1);
  assert.match(shown, /Bench is warm\./, 'the closing line reaches the page and the answer');
  assert.doesNotMatch(shown, /\[~\] one/, 'the list itself still becomes the card');

  const shellCalls = [];
  const shell = createToolScanner({ nextId: () => 's-1', onCall: (call) => shellCalls.push(call) });
  const afterShell = shell.push('<dsx:shell>echo ok</dsx:shell>\ndone, exit 0.') + shell.flush();
  assert.equal(shellCalls.length, 1);
  assert.doesNotMatch(afterShell, /done, exit 0/, 'a command keeps holding its narration back');
});

test('a list written again mid-task keeps what is already done', () => {
  // The reminder tells the model to carry on, and it often answers with only the work that is left. Taking that as
  // the whole list dropped the finished items and, when it re-planned, replaced the user's task with another.
  const previous = [
    { text: 'Read the config', status: 'done' },
    { text: 'Review the host', status: 'active' },
    { text: 'Write the report', status: 'pending' },
  ];
  const written = [
    { text: 'Review the host', status: 'done' },
    { text: 'Write the report', status: 'active' },
  ];
  const merged = mergeTasks(previous, written);
  assert.deepStrictEqual(merged.map((task) => `${task.status}:${task.text}`), [
    'done:Read the config',
    'done:Review the host',
    'active:Write the report',
  ]);
});

test('a task the model adds is kept, and an empty list still clears', () => {
  const previous = [{ text: 'Read the config', status: 'done' }];
  assert.deepStrictEqual(mergeTasks(previous, [{ text: 'New task', status: 'pending' }]).map((t) => t.text), ['Read the config', 'New task']);
  assert.deepStrictEqual(mergeTasks(previous, []), []);
});

test('a completed rewrite drops an omitted placeholder instead of keeping an open nudge target', () => {
  const previous = [
    { text: 'Run npm test', status: 'done' },
    { text: 'Read the extension code', status: 'done' },
    { text: '--', status: 'pending' },
  ];
  const rewritten = [
    { text: 'Run npm test', status: 'done' },
    { text: 'Read the extension code', status: 'done' },
  ];

  const merged = mergeTasks(previous, rewritten);

  assert.deepStrictEqual(merged, rewritten);
  assert.deepStrictEqual(openTasks(merged), []);
});
