'use strict';

// Arena's agent surface takes the result marker into its composer and does nothing with it: the marker sits there with
// the send arrow beside it. A plain .click() is enough for a handler on click and nothing at all for one that listens
// for a press, so the send now clicks, then presses, then falls back to the keyboard.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const HOOK = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'page-hook.js'), 'utf8');

test('a press carries the events a pointer-driven handler listens for', () => {
  const start = HOOK.indexOf('function pressButton(button) {');
  assert.notEqual(start, -1);
  const body = HOOK.slice(start, start + 700);
  assert.match(body, /new PointerEvent\('pointerdown'/, 'pointerdown');
  assert.match(body, /new MouseEvent\('mousedown'/, 'mousedown');
  assert.match(body, /new PointerEvent\('pointerup'/, 'pointerup');
  assert.match(body, /new MouseEvent\('mouseup'/, 'mouseup');
  assert.match(body, /button\.click\(\);/, 'and the click a plain handler needs');
});

test('a preferred click ends the submission attempt', () => {
  const start = HOOK.indexOf('async function submitComposer(');
  const body = HOOK.slice(start, HOOK.indexOf('// How long after a message', start));
  assert.ok(body.includes('clickSendButton(area)) return;'));
  assert.ok(!body.includes('pressButton('));
  assert.ok(body.includes('pressEnter(area)'));
});

test('a named send button is never guessed at when it is absent', () => {
  // Arena draws one control for both jobs and relabels it "Stop generating" while a run is live, so the last button
  // in the composer is the one that kills the run. A provider that names its own send button has answered when it
  // returns nothing: there is none to press, and the keyboard is the safe fallback.
  const start = HOOK.indexOf('function clickSendButton(area) {');
  assert.notEqual(start, -1);
  const body = HOOK.slice(start, start + 1100);
  const guard = body.indexOf("if (net && typeof net.findSendButton === 'function') return false;");
  const guess = body.indexOf('buttons[buttons.length - 1]');
  assert.ok(guard !== -1, 'the provider\'s answer is taken as final');
  assert.ok(guess > guard, 'and the guess is only reached by a provider that does not name one');
});
