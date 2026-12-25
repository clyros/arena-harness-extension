'use strict';

// A page hook that never loads is the one failure nothing reports: the model's tags appear as plain text, no call runs,
// and the rest of the extension is healthy. The two halves have to agree on a greeting for that to be noticed at all.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (name) => fs.readFileSync(path.join(__dirname, '..', '..', 'extension', name), 'utf8');
const HOOK = read('page-hook.js');
const CONTENT = read('content.js');

test('the hook says hello once it has patched the site', () => {
  const installed = HOOK.indexOf('hookInstalled = true;');
  const hello = HOOK.indexOf("post({ type: 'hook-ready' });");
  assert.notEqual(installed, -1, 'the flag exists');
  assert.ok(hello > installed, 'the greeting follows the patch, never before it');
});

test('the content script notices a hook that never said hello', () => {
  assert.match(CONTENT, /case 'hook-ready':\n\s*pageHookReady = true;/, 'the greeting is recorded');
  assert.match(CONTENT, /let pageHookReady = false;/, 'and it starts unset');
  // The message has to be readable without a debugger attached, because this is what a person is left with.
  assert.match(CONTENT, /page hook did not load: replies will show their tags as text/);
  // And the state has to be readable from the page, which is the only place a report of the failure can be checked.
  assert.match(CONTENT, /document\.documentElement\.dataset\.dsxHook = 'missing';/);
  assert.match(CONTENT, /document\.documentElement\.dataset\.dsxHook = 'ready';/);
});

test('the status pill says to reload instead of pretending all is well', () => {
  // A grace period, so a hook that is a moment late cannot flash a warning at start-up.
  assert.match(CONTENT, /let pageHookChecked = false;/);
  assert.match(CONTENT, /hookMissing: pageHookChecked && !pageHookReady,/);
  const CONTROLS = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'page-controls.js'), 'utf8');
  assert.match(CONTROLS, /const noHook = hookMissing === true;/);
  assert.match(CONTROLS, /stale \|\| !alive \|\| noHook \|\| lost \? 'Reload page'/, 'the pill offers the way out');
  assert.match(CONTROLS, /The page hook did not load, so replies show their tags as text/, 'and says why');
});
