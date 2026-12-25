'use strict';

// Every tool call costs a fresh run of the site's model, and Arena's time-to-first-token averaged 8.8 seconds in one
// measured chat: 63 steps came to 12 minutes 40 seconds, most of it waiting for runs to start. Four turns of one
// second's thinking each spent 26 seconds to run one script twice and repeat a command that had already answered.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const PROTOCOL = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'lib', 'protocol.js'), 'utf8');

test('the reminder asks for one reply per step, not one per call', () => {
  assert.match(PROTOCOL, /Put the calls of one step in the same reply/, 'batching is stated, not implied');
  assert.match(PROTOCOL, /three reads written together cost one wait, three replies cost three/, 'with the reason attached');
});

test('and says a call that already answered is not worth repeating', () => {
  assert.match(PROTOCOL, /A call that already answered is not worth repeating/, 'the repeat is named');
  assert.match(PROTOCOL, /if it did not tell you what you needed, change it instead/, 'and what to do instead');
});

test('the reminder says a call described but not written runs nothing', () => {
  // Seen live: "the snapshot is still in flight — waiting on it", with no snapshot card and nothing running. The model
  // had described the call, believed it, and stopped.
  assert.match(PROTOCOL, /Nothing runs unless it is written as a tag there/);
  assert.match(PROTOCOL, /wait for the pending result rather than submitting a duplicate request/);
});
