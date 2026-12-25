'use strict';

// A command the page never managed to post is not a command the person has to reload for. Measured 2026-12-03: a card
// sat at "Reload this page to run this command" while the host process was alive (pid 2368) and executing the model's
// next command — the port had hiccuped, the card had been marked `reload` with `pendingRun: false`, and nothing ever
// re-armed it. The model saw no result, retried the same edit, and the chat burned seventeen steps on one change.
//
// The distinction that makes an automatic retry safe: `notSent` means the command never left the page. The watchdog's
// other `reload` case — posted but never acknowledged — must not be retried, because it may have run.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const CONTENT = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'content.js'), 'utf8');
const HOST_PORT = fs.readFileSync(path.join(__dirname, '..', '..', 'desktop-prototype', 'host-port.cjs'), 'utf8');

test('a call that never left the page is marked as such', () => {
  assert.match(CONTENT, /hostProblem: 'reload', pendingRun: false, notSent: true/, 'the never-posted branch says so');
});

test('and is re-armed when the host answers again', () => {
  // Inside runApprovedCommands, which host-status already calls the moment the host is back.
  const at = CONTENT.indexOf('function runApprovedCommands()');
  assert.ok(at > 0);
  const body = CONTENT.slice(at, at + 900);
  assert.match(body, /tool\.notSent === true/, 'the re-arm is scoped to never-posted calls');
  assert.match(body, /pendingRun: true, notSent: false/, 'and it hands the call back to the normal path');
  // The other reload case — posted, never acknowledged — is left alone on purpose.
  assert.doesNotMatch(body, /pausedReason/, 'a possibly-run call is not retried here');
});

test('the disconnect log says what happened', () => {
  // It read `[object Object]` in every recorded row, which is why seven disconnects could not be told apart.
  assert.match(HOST_PORT, /JSON\.stringify\(error\|\|"closed"\)/);
});
