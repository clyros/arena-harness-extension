'use strict';

// The nonstop calling seen live on 2026-11-24: 23 steps and eight minutes from one user message,
// with the task list already 3/3. autoTurns counted only *changes*, so a reply that kept reading
// the same files was unlimited. These checks pin the two gates and, just as importantly, the
// places that reset them: a tool result must never refill the budget.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const EXT = path.join(__dirname, '..', '..', 'extension');
const CONTENT = fs.readFileSync(path.join(EXT, 'content.js'), 'utf8');
const MENUS = fs.readFileSync(path.join(EXT, 'menus.js'), 'utf8');
const CONTROLS = fs.readFileSync(path.join(EXT, 'page-controls.js'), 'utf8');

function bodyOf(startMarker, endMarker) {
  const start = CONTENT.indexOf(startMarker);
  assert.ok(start >= 0, `${startMarker} remains in content.js`);
  const end = CONTENT.indexOf(endMarker, start);
  assert.ok(end > start, `${endMarker} remains after ${startMarker}`);
  return CONTENT.slice(start, end);
}

test('the new limits are on by default and can be turned off', () => {
  const defaults = CONTENT.slice(CONTENT.indexOf('  const DEFAULT_SETTINGS = '), CONTENT.indexOf('\n', CONTENT.indexOf('  const DEFAULT_SETTINGS = ')));
  assert.match(defaults, /maxToolSteps: 20/, 'twenty tool calls from one message');
  assert.match(defaults, /stopAfterTasks: true/, 'a completed list ends the job by default');
  assert.match(CONTENT, /if \(raw === '' \|\| raw === null \|\| raw === undefined \|\| typeof raw === 'boolean'\) return DEFAULT_SETTINGS\.maxToolSteps;/, 'a bad stored value never reads as unlimited');
  assert.match(CONTENT, /if \(limit > 0 && toolSteps >= limit\) return STEP_LIMIT_NOTE\(limit\);/, '0 disables the step gate');
  assert.match(CONTENT, /if \(settings\.stopAfterTasks !== false && tasksComplete\)/, 'false disables the task gate');
});

test('the gate applies to reads before any tool is run', () => {
  const decide = bodyOf('  function decide(id) {', '  // Sends the whole reply back at once');
  assert.match(decide, /const stop = toolStopNote\(\);[\s\S]{0,200}refuseCommand\(id, stop\);/, 'a stopped call is answered, not paused');
  assert.ok(decide.indexOf('const stop = toolStopNote();') < decide.indexOf('if (isSafeRead(tool))'), 'safe reads are gated too');
  assert.ok(decide.indexOf('const stop = toolStopNote();') < decide.indexOf('if (READ_ONLY_TOOLS.has(tool.kind))'), 'and so are unscoped reads');
  assert.match(decide, /toolSteps \+= 1;/, 'every accepted call counts');
  assert.match(decide, /autoTurns \+= 1;/, 'the change budget is still counted separately');
});

test('a closing list latches completion and an unfinished list clears it', () => {
  const runTodo = bodyOf('  function runTodo(id) {', '  // The list of the chat that is open');
  assert.match(runTodo, /tasksComplete = closing;/, 'the latch follows the model’s own list');
  assert.match(runTodo, /if \(closing\) return;/, 'the closing list is still silent');
});

test('only a real user message resets the budget', () => {
  const userTurn = bodyOf("      case 'user-turn':", "      case 'stream-start':");
  assert.match(userTurn, /toolSteps = 0;/, 'a fresh budget');
  assert.match(userTurn, /tasksComplete = false;/, 'and a fresh job');
  const resultCase = bodyOf("      case 'tool-call':", "      case 'adopt-end':");
  assert.doesNotMatch(resultCase, /toolSteps = 0;/, 'a result arriving as a tool call never resets it');
});

test('a manual approval is the way out of a stop note', () => {
  const action = bodyOf('  function handleAction(action, id) {', '      case \'reject\':');
  assert.match(action, /case 'retry':[\s\S]{0,400}toolSteps = 0;[\s\S]{0,400}runCommand\(id\);/, 'retry runs the call directly with a fresh budget');
  assert.match(CONTENT, /const TASKS_DONE_NOTE = 'The task list is already complete/, 'the refusal tells the model to finish');
  assert.match(CONTENT, /const STEP_LIMIT_NOTE = \(limit\) => `Stopped after/, 'and says why it was stopped');
});

// The two gates used to be storage keys a person could only reach from the service worker console.
// These checks pin the menu wiring: the same keys, through the same saveSettings path, with the
// values the gates actually use shown back to the user.
test('the permission menu offers the tool-call budget and the task gate', () => {
  assert.match(MENUS, /active\.view === 'tool-steps'/, 'a submenu of its own');
  assert.match(MENUS, /const TOOL_STEPS = \[[\s\S]{0,400}\{ value: 0, label: 'No limit' \}/, 'including no limit');
  assert.match(MENUS, /item\('Tool-call limit', \{[\s\S]{0,300}action: 'tool-steps-row'/, 'a row in the main view');
  assert.match(MENUS, /toolStepsLabel\(getState\(\)\.maxToolSteps\)/, 'showing the value the gate uses');
  assert.match(MENUS, /actions\.setMaxToolSteps\(entry\.value\)/, 'picking a preset writes the key');
  assert.match(MENUS, /actions\.setStopAfterTasks\(!getState\(\)\.stopAfterTasks\)/, 'the toggle writes the other key');
  assert.match(MENUS, /tick: state\.stopAfterTasks/, 'and shows whether the task gate is on');
});

test('a limit written by hand is still shown honestly', () => {
  const block = MENUS.slice(MENUS.indexOf('  const TOOL_STEPS = ['), MENUS.indexOf('  const GAP_PX = 8;'));
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(`${block}\n;globalThis.label = toolStepsLabel;`, ctx);
  assert.equal(ctx.label(20), '20 calls');
  assert.equal(ctx.label(0), 'No limit');
  assert.equal(ctx.label(37), '37 calls', 'a console value need not be a preset');
  assert.equal(ctx.label(''), '20 calls', 'a blank value never reads as no limit');
  assert.equal(ctx.label(undefined), '20 calls');
});

test('the menu writes the same storage keys the gates read', () => {
  assert.match(CONTROLS, /function createPageControls\(\{[^}]*onSetMaxToolSteps, onSetStopAfterTasks/, 'the callbacks arrive');
  assert.match(CONTROLS, /setMaxToolSteps: \(value\) => \{/, 'and reach the menu actions');
  assert.match(CONTROLS, /setStopAfterTasks: \(value\) => \{/, 'for both gates');
  assert.match(CONTENT, /onSetMaxToolSteps: \(value\) => saveSettings\(\{ maxToolSteps: value \}\)/, 'stored as maxToolSteps');
  assert.match(CONTENT, /onSetStopAfterTasks: \(value\) => saveSettings\(\{ stopAfterTasks: value \}\)/, 'stored as stopAfterTasks');
});

test('the controls show the numbers the gates use', () => {
  const render = bodyOf('  function renderControls() {', '  renderControls();');
  assert.match(render, /maxToolSteps: toolStepLimit\(\),/, 'normalised by the same reader');
  assert.match(render, /stopAfterTasks: settings\.stopAfterTasks !== false,/, 'and the task gate as a boolean');
  assert.match(CONTROLS, /maxToolSteps: Number\.isFinite\(maxToolSteps\) && maxToolSteps >= 0 \? maxToolSteps : 20/, 'a bad value falls back');
  assert.match(CONTROLS, /stopAfterTasks: stopAfterTasks !== false,/, 'and a missing value stays on');
  assert.match(CONTENT, /Tool calls per message: \$\{toolStepLimit\(\) === 0 \? 'no limit' : toolStepLimit\(\)\}/, '/status reports the cap');
  assert.match(CONTENT, /Stop when tasks complete: \$\{settings\.stopAfterTasks !== false \? 'on' : 'off'\}/, 'and the task gate');
  assert.match(CONTROLS, /stepsNote = steps > 0 \? `Stops after \$\{steps\} tool calls per message` : 'No tool-call limit'/, 'the tooltip explains both budgets');
});

test('raising the limit by hand re-arms a spent job without granting a second budget', () => {
  const changed = bodyOf('  chrome.storage.onChanged.addListener', '  // ---- Background connection');
  assert.match(changed, /if \(changes\.maxToolSteps\) \{[\s\S]{0,400}if \(limit === 0 \|\| toolSteps < limit\) stepLimitHit = false;/, 'the one-refusal latch clears only when calls remain');
  assert.doesNotMatch(changed, /toolSteps = 0;/, 'the counter is not silently refilled');
});
