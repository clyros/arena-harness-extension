'use strict';

// Arena ends a run without closing its stream, and a cancelled reader never reaches the transform's flush.
// The queue used to wait for that end while asking the page's Stop control whether a run was live — but Arena
// draws that control for the whole turn, tool wait included, so a finished result waited for a run that could
// not end without it. Seen live on 2026-11-24: a blank "Shell command" card, Stop still on screen, and a
// `stall-` nudge every 45 seconds. Bytes actually arriving are now the only signal.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const HOOK = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'page-hook.js'), 'utf8');
const NET = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'providers', 'arena', 'net.js'), 'utf8');
const CONTENT = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'content.js'), 'utf8');

function pumpBody() {
  const start = HOOK.indexOf('        if (activeStreams > 0) {');
  assert.notEqual(start, -1, 'the pump still gates on the stream counter');
  return HOOK.slice(start, start + 1200);
}

test('a stream quiet for ten seconds stops holding the queue', () => {
  assert.match(HOOK, /const RESULT_QUIET_MS = 10000;/);
  const body = pumpBody();
  assert.match(body, /const quiet = Date\.now\(\) - \(lastStreamAt \|\| 0\);/, 'the pump measures byte quiet');
  assert.match(body, /if \(quiet < RESULT_QUIET_MS\) \{/, 'a run that is still receiving bytes wins');
  assert.match(body, /scheduleStallCheck\(RESULT_QUIET_MS - quiet \+ 250\);/, 'and is re-checked shortly');
  assert.match(body, /activeStreams = 0;/, 'a pinned counter is cleared');
});

test('the Stop control no longer decides whether the page is writing', () => {
  const body = pumpBody();
  assert.doesNotMatch(body, /pageGenerating|generating/, 'the button is not consulted');
  assert.doesNotMatch(HOOK, /function pageGenerating\(\) \{/, 'and the hook no longer asks the site');
  assert.match(HOOK, /Bytes, not the Stop control/, 'the reason is recorded');
});

test('every chunk refreshes the quiet clock', () => {
  assert.match(HOOK, /function streamActivity\(\) \{\s*lastStreamAt = Date\.now\(\);\s*\}/);
  assert.match(HOOK, /streamStarted,\s*streamEnded,\s*streamActivity,/, 'the network half is given the hook');
  const stream = NET.slice(NET.indexOf('const transform = new TransformStream({'), NET.indexOf('const headers = new Headers(response.headers);'));
  assert.match(stream, /core\.streamActivity\(\{ sessionId: request\.sessionId \}\)/, 'heartbeats count as life');
});

test('a cancelled stream still closes its accounting', () => {
  assert.equal((NET.match(/cancel\(\) \{\s*(?:cancelToolSettle\(\);\s*)?finish\(\);/g) || []).length, 2,
    'both the comparison stream and the events subscription call finish on cancel');
  assert.match(NET, /Cancellation never reaches flush/, 'the reason is recorded');
});

test('the content script resets its own counter when the hook does', () => {
  const reset = CONTENT.slice(CONTENT.indexOf("      case 'stream-stall-reset':"), CONTENT.indexOf("      case 'stream-error':"));
  assert.match(reset, /streamsOpen = 0;/, 'both counters agree');
  assert.match(reset, /ui\.isGenerating\(\) still guards adoption/, 'a live reply is untouched');
  assert.match(HOOK, /post\(\{ type: 'stream-stall-reset', sessionId: currentSession, quiet \}\)/, 'the hook reports the quiet window');
});

test('an unfinished tool tag no longer blocks the stall recovery', () => {
  const recover = CONTENT.slice(CONTENT.indexOf('  function recoverStalledReply() {'), CONTENT.indexOf('  setInterval(recoverStalledReply'));
  assert.match(recover, /tool\.status !== 'writing' && PENDING\.has\(tool\.status\)/, 'writing cards are exempt');
  assert.match(recover, /store\.list\(\)\.some/, 'real host work still blocks');
});

test('the sender is still gated on the counter, not on a second stream wait', () => {
  const start = HOOK.indexOf('async function sendThroughComposer(entry) {');
  assert.notEqual(start, -1);
  const body = HOOK.slice(start, start + 2600);
  assert.match(body, /if \(!accepted && area && activeStreams === 0\) \{/);
  assert.doesNotMatch(body, /if \(streamsLive\(\)\)/);
  assert.match(HOOK, /if \(!accepted && area && activeStreams === 0\) \{/);
});
