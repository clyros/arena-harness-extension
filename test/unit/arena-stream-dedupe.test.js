'use strict';

// The fork's uncommitted Arena work had the same statement pasted 14-16 times inside
// createEventRewriter (pageTools.clear, flushTools, the tool-input and tool-output blocks).
// They were idempotent, so behaviour did not change, but every frame paid for them. This build
// keeps one of each and the tests below hold the line.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'providers', 'arena', 'stream.js'), 'utf8');
const Arena = require('../../extension/providers/arena/stream.js');

function count(pattern) {
  return (SOURCE.match(pattern) || []).length;
}

test('each turn-end helper is called exactly once', () => {
  assert.equal(count(/^\s*flushTools\(\);$/gm), 1);
  assert.equal(count(/pageTools\.clear\(\);/g), 2, 'once at the start of a turn and once in flushTools');
  assert.equal(count(/reportedMisses\.clear\(\);/g), 1);
});

test('the two tool-record branches appear once each', () => {
  const start = SOURCE.indexOf('function createEventRewriter(');
  const body = SOURCE.slice(start);
  assert.equal((body.match(/data\.type === 'tool-input-start' \|\| data\.type === 'tool-input-available'/g) || []).length, 1);
  assert.equal((body.match(/data\.type === 'tool-output-available' \|\| data\.type === 'tool-output-error'/g) || []).length, 1);
});

test('a native tool miss is still reported once, with the tag the model should have written', () => {
  const events = [];
  const frame = 'event: batch\ndata: ' + JSON.stringify({
    records: [
      { body: JSON.stringify({ data: { type: 'start', messageId: 'm1' } }) },
      { body: JSON.stringify({ data: { type: 'tool-input-available', toolCallId: 't1', toolName: 'dsx_glob', input: { path: '.' } } }) },
      { body: JSON.stringify({ data: { type: 'finish' } }) },
    ],
  }) + '\n\n';
  const rewriter = Arena.createEventRewriter({ sessionId: 's1', onEvent: (event) => events.push(event) });
  rewriter.push(frame);
  rewriter.flush();
  const misses = events.filter((event) => event.type === 'native-tool-miss');
  assert.equal(misses.length, 1);
  assert.equal(misses[0].name, 'dsx_glob');
  assert.equal(misses[0].reason, 'not-a-tool');
  assert.match(misses[0].tagHint, /<dsx:glob>/);
});
