'use strict';

// A live stream is not proof that the marker just typed was taken. Arena keeps its events
// subscription open across turns, so the old `accepted = streamsLive()` reported a send as
// delivered while the marker was still in the composer; the page submitted it later and the model
// got the same result twice. Acceptance now needs a stream that started after the press.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const HOOK = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'page-hook.js'), 'utf8');

test('a stream epoch counts starts, not liveness', () => {
  assert.match(HOOK, /let streamEpoch = 0;/);
  assert.match(HOOK, /activeStreams \+= 1;\n\s*streamEpoch \+= 1;/);
});

test('stream starts alone cannot prove result delivery',()=>{assert.ok(!HOOK.includes('accepted = !pendingResults.has(entry.key) || streamEpoch > pressEpoch;'));assert.ok(HOOK.includes('delivered:consumedKeys.has(entry.key)'));});

test('a preferred click ends the submission attempt', () => {
  const start = HOOK.indexOf('async function submitComposer(');
  const body = HOOK.slice(start, HOOK.indexOf('// How long after a message', start));
  assert.ok(body.includes('clickSendButton(area)) return;'));
  assert.ok(!body.includes('pressButton('));
  assert.ok(body.includes('pressEnter(area)'));
});

test('a deferred result stops the queue instead of letting the next marker overwrite it', () => {
  const start = HOOK.indexOf('if (delivery.deferred) {');
  const body = HOOK.slice(start, start + 900);
  const deferredAt = body.indexOf('deferResult(entry);');
  assert.notEqual(deferredAt, -1);
  const after = body.slice(deferredAt);
  assert.match(after.slice(0, 300), /break;/, 'the queue stops here');
  assert.ok(after.indexOf('break;') < after.indexOf('continue;') || after.indexOf('continue;') === -1, 'it does not move on to the next result');
});
