'use strict';

// A result batch that answers many tool calls shares one message. The old per-result floor
// of 2,000 characters put a batch of sixteen or more results over a 30,000 character query
// limit — MiMo refuses the whole turn, and with no retry path the chat stops there. The
// batch now shrinks itself against a budget.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const Protocol = require(path.join(__dirname, '..', '..', 'extension', 'lib', 'protocol.js'));

function makeResults(count, outputSize) {
  return Array.from({ length: count }, (_, index) => ({
    id: `r${index + 1}`,
    status: 'ok',
    code: 0,
    durationMs: 12,
    output: 'x'.repeat(outputSize),
    tool: 'read',
    command: `read file${index}.txt`,
  }));
}

test('a two-result batch fits inside its default budget', () => {
  const batch = Protocol.buildResultBatch(makeResults(2, 50000));
  assert.ok(batch.length <= Protocol.MAX_MODEL_OUTPUT_CHARS * 1.5, 'batch stays near the budget');
  assert.ok(batch.includes('r1') && batch.includes('r2'), 'both results are present');
});

test('a batch of twenty results cannot exceed the budget', () => {
  const batch = Protocol.buildResultBatch(makeResults(20, 50000));
  assert.ok(batch.length <= Protocol.MAX_MODEL_OUTPUT_CHARS + 1000, `batch of 20 stays under budget, was ${batch.length}`);
  assert.ok(batch.includes('id="r1"') && batch.includes('id="r20"'), 'first and last are present');
});

test('a batch of a hundred results stays under MiMo\'s 28,000 ceiling', () => {
  // At a hundred blocks the attribute overhead per block (id, status, code, duration, tool,
  // command, tags) is about 250 characters, so 100 × 250 is the practical floor. What must
  // hold is that the batch stays below the site's real query ceiling of about 28,000 —
  // above that the whole turn is refused and the chat stops.
  const batch = Protocol.buildResultBatch(makeResults(100, 50000));
  assert.ok(batch.length <= 28000, `batch of 100 stays under 28k, was ${batch.length}`);
  assert.ok(batch.includes('id="r1"') && batch.includes('id="r100"'), 'first and last are present');
});

test('a small batch is not shrunk needlessly', () => {
  const batch = Protocol.buildResultBatch(makeResults(2, 3000));
  assert.ok(batch.includes('x'.repeat(2000)), 'small outputs survive whole');
});

test('the batch accepts an explicit budget', () => {
  const batch = Protocol.buildResultBatch(makeResults(10, 50000), 4000);
  assert.ok(batch.length <= 4000 + 800, `batch honours a 4,000 budget, was ${batch.length}`);
});
test('multi-line output truncates on line boundaries and fits 8192 ceiling', () => {
  const lines = Array.from({ length: 300 }, (_, i) => 'line-' + (i + 1) + ': ' + 'a'.repeat(40)).join('\n');
  const msg = Protocol.buildResultMessage({ id: 'r-8k', status: 'ok', code: 0, durationMs: 15, output: lines, tool: 'shell', command: 'node --test ' + 'x'.repeat(400) }, 7900);
  assert.ok(msg.length <= 7960, 'message fits inside 8192 ceiling, was ' + msg.length);
  assert.match(msg, /\[\.\.\. \d+ lines \(\d+ chars\) omitted \.\.\.\]/);
  assert.ok(msg.includes('line-1: ') && msg.includes('line-300: '));
});
