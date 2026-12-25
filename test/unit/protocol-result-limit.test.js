'use strict';

// A result goes back to the site as a message, and some sites cap how long one message may be: Google AI Mode's
// composer is `maxLength="8192"`, and a longer one comes back as "That message is too long. Try shortening it." in
// place of the answer. The provider declares the ceiling, the page hook takes the prompt wrapper off it, and the block
// keeps its head and its tail.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const Protocol = require(path.join(__dirname, '..', '..', 'extension', 'lib', 'protocol.js'));

function result(output) {
  return { id: 'chat-1-1', status: 'ok', code: 0, durationMs: 12, output, tool: 'shell', command: 'ls' };
}

test('a result is cut to the limit the site gave', () => {
  const block = Protocol.buildResultMessage(result('x'.repeat(50000)), 4000);
  assert.ok(block.length < 4600, `block is ${block.length} chars`);
  assert.match(block, /characters omitted/, 'and it says so');
  assert.match(block, /truncated="true"/, 'the attribute marks it too');
});

test('the head and the tail both survive', () => {
  const output = `FIRST-LINE\n${'x'.repeat(50000)}\nLAST-LINE`;
  const block = Protocol.buildResultMessage(result(output), 4000);
  assert.ok(block.includes('FIRST-LINE'), 'the first line is there');
  assert.ok(block.includes('LAST-LINE'), 'and the last');
});

test('a result inside the limit is untouched', () => {
  const output = 'a\nb\nc';
  const block = Protocol.buildResultMessage(result(output), 4000);
  assert.ok(block.includes('a\nb\nc'));
  assert.ok(!block.includes('omitted'));
  assert.ok(!block.includes('truncated="true"'));
});

test('with no limit given the protocol default applies', () => {
  const block = Protocol.buildResultMessage(result('y'.repeat(50000)));
  assert.ok(block.length < 21000, `block is ${block.length} chars`);
  assert.match(block, /characters omitted/);
});
