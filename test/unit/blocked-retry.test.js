'use strict';

// Arena ends a task with "Was this task successful?" and leaves the composer inert behind it. The first send attempt
// therefore fails, and the queue used to wait BLOCKED_RETRY_MS — four seconds — before trying again, even though the
// card had just been answered and the composer unlocks on the next tick. A read that took 30 ms was delivered 9.4
// seconds after it started, and this wait was most of it.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const HOOK = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'page-hook.js'), 'utf8');

test('a card that was answered is retried at once, not in four seconds', () => {
  assert.match(HOOK, /const BLOCKED_OPENED_RETRY_MS = 250;/);
  // The card is answered at the start of the attempt, so by the time the retry runs it is gone and asking again finds
  // nothing. The fact is remembered on the entry instead.
  assert.match(HOOK, /entry\.cardAnswered = true;/);
  const start = HOOK.indexOf('const freed = entry.cardAnswered === true || openBlockedComposer();');
  assert.notEqual(start, -1, 'the blocked branch knows a card was answered earlier in the attempt');
  const after = HOOK.slice(start, start + 160);
  assert.match(after, /await delay\(freed \? BLOCKED_OPENED_RETRY_MS : BLOCKED_RETRY_MS\);/);
});

test('a page that is merely busy keeps the long retry', () => {
  // The slow path is still the right one when nothing was answered: a person typing, or a captcha not yet drawn.
  assert.match(HOOK, /const BLOCKED_RETRY_MS = 4000;/);
  assert.match(HOOK, /} else if \(typing\) \{[\s\S]{0,220}await delay\(BLOCKED_RETRY_MS\);/);
});
