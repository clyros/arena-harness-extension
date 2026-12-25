'use strict';

// The delivery watch was armed inside armTurnWatchdog's own timer, where neither `tool` nor `result` exists. It threw
// every twelve seconds — "Uncaught ReferenceError: tool is not defined" in the page console — and the throw came before
// `turn.closed = true`, so the watchdog it was meant to sit beside never closed anything.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const CONTENT = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'content.js'), 'utf8');

function bodyOf(name, next) {
  const start = CONTENT.indexOf(`function ${name}(`);
  const end = CONTENT.indexOf(`function ${next}(`, start);
  assert.ok(start >= 0 && end > start, `${name} is extractable`);
  return CONTENT.slice(start, end);
}

test('the delivery watch is armed where the result goes out', () => {
  const send = bodyOf('sendResult', 'refuseCommand');
  // Order, not distance: the straggler guard sits between the two and grows as that rule is refined.
  assert.ok(send.indexOf('armTurnWatchdog();') > 0, 'the turn watchdog is armed in sendResult');
  assert.ok(
    send.indexOf('armTurnWatchdog();') < send.indexOf('watchDelivery(tool, result);'),
    'after the turn watchdog, in sendResult',
  );
});

test('and not inside the turn watchdog, where it had no tool to watch', () => {
  const watchdog = bodyOf('armTurnWatchdog', 'watchDelivery');
  assert.doesNotMatch(watchdog, /watchDelivery\(/, 'no call with variables that do not exist there');
  assert.match(watchdog, /turn\.closed = true;/, 'and the closing still runs');
});
