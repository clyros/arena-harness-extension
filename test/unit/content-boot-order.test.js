'use strict';

// `content.js` is one big IIFE, and its state is declared all the way down it. A call that runs while the file is
// still being evaluated reads whatever is declared above it and nothing below, so a top-level call placed above the
// `const` it needs does not fail loudly at review time: it throws a ReferenceError out of the IIFE, and everything
// after it never runs. The bindings it skipped stay uninitialized for the life of the page, so the observer and the
// message handler that were already registered keep throwing too, and one misplaced line reads as a dead extension.
//
// That is exactly what the boot mount did when it was added next to the observer instead of at the end of the file.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'content.js'), 'utf8');

// The mount that runs at boot, as opposed to the one the observer asks for on every mutation.
const BOOT_CALL = '\n  scheduleControls();';
const DEFINITION = 'function scheduleControls() {';
const FRAME = 'let controlsFrame = 0;';
const CONTROLS = 'const controls = createPageControls({';
const OBSERVER = 'new MutationObserver((records) => {';

test('the scheduler and its frame counter are declared above the observer that calls them', () => {
  const definition = SOURCE.indexOf(DEFINITION);
  const frame = SOURCE.indexOf(FRAME);
  const observer = SOURCE.indexOf(OBSERVER);
  assert.ok(definition > 0 && frame > 0 && observer > 0, 'all three are still in the file');
  assert.ok(frame < definition, 'the counter comes before the function that closes over it');
  // A function declaration hoists, the `let` it reads does not. Registering the observer above the counter means the
  // first mutation reads an uninitialized binding.
  assert.ok(frame < observer, 'the frame counter is declared before the observer is registered');
  assert.ok(definition < observer, 'the scheduler is defined before the observer is registered');
});

test('the boot mount is called at the end, after the controls it reaches for exist', () => {
  const boot = SOURCE.lastIndexOf(BOOT_CALL);
  const controls = SOURCE.indexOf(CONTROLS);
  const frame = SOURCE.indexOf(FRAME);
  assert.ok(boot > 0, 'the boot mount is still there');
  assert.ok(controls > 0, 'the controls are still created in this file');
  assert.ok(boot > controls, 'the boot mount runs after the controls are created');
  assert.ok(boot > frame, 'the boot mount runs after its own frame counter is declared');
  // Only the call at the very end counts: one next to the observer is the bug this file guards against.
  assert.equal(SOURCE.indexOf(BOOT_CALL), boot, 'the boot mount appears once, at the end');
});

test('a tab whose first connection was refused heals instead of sitting at "Not connected"', () => {
  // A content script at document_start can reach for the port before the worker has registered its listener, and the
  // connection is refused with "Receiving end does not exist". Outside a try that throw escapes into the boot path,
  // which kills the rest of the file — the watchdog included, so nothing ever tried again.
  assert.match(
    SOURCE,
    /try \{\s*port = chrome\.runtime\.connect\(\{ name: 'dsx-tab' \}\);?\s*\} catch \(error\) \{/,
    'the connection is attempted inside a try',
  );
  // And the watchdog has to open a port that is missing, not only nudge one that already exists: that difference is
  // what left the pill at "Not connected" until the tab was reloaded by hand.
  assert.match(SOURCE, /else if \(!port\) connect\(\);/, 'the watchdog reconnects a missing port');
  // A tab that outlived a reload of the extension has to be told to reload itself; "Not connected" sends the user to
  // the host, which is healthy, and no retry of theirs can fix a context that is gone.
  // `alive` is false once the extension context is gone (chrome.runtime.id throws), and the pill
  // turns that into "Reload page". The old `broken: contextLost` flag was folded into this.
  assert.match(SOURCE, /alive: extensionAlive\(\)/, 'the status reads whether the context is still alive');
  const CONTROLS = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'page-controls.js'), 'utf8');
  assert.match(CONTROLS, /stale \|\| !alive \|\| noHook \|\| lost \? 'Reload page'/, 'a dead context says to reload');
});

test('a hidden window still mounts the toolbar', () => {
  // requestAnimationFrame is throttled to nothing in a background tab, and to nothing in a minimised desktop
  // window — which is exactly when the agent keeps working and the controls matter. It was the only thing that
  // mounted the toolbar, so the timer is not a nicety: it is the mount. Whichever runs first cancels the other, so
  // a visible page still mounts inside the frame and a throttled one still mounts at all.
  const start = SOURCE.indexOf(DEFINITION);
  assert.ok(start > 0, 'the scheduler is still in the file');
  const scheduler = SOURCE.slice(start, start + 1600);
  assert.match(scheduler, /controlsTimer = setTimeout\(run, 250\)/, 'a timer backs the frame');
  assert.match(scheduler, /if \(done\) return;/, 'only one of the two mounts');
  assert.match(scheduler, /cancelAnimationFrame\(controlsFrame\)/, 'the frame is cancelled when the timer wins');
  assert.match(scheduler, /clearTimeout\(controlsTimer\)/, 'the timer is cleared when the frame wins');
  assert.match(SOURCE, /let controlsTimer = 0;/, 'the timer handle is declared beside the frame handle');
});
