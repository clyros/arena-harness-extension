'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { executionFixture } = require('./execution-regression-fixture.cjs');

function runFinishCommand(initialTool, message) {
  const h = executionFixture();
  h.card({ ...initialTool, id: message.id });
  h.b.finishCommand(message);
  return { tool: h.cards.get(message.id), result: h.sent[0] };
}

test('finishCommand forwards buffered poll output to the model and the card', () => {
  const output = 'README.md\npackage.json\nsrc/';
  const { tool, result } = runFinishCommand(
    { kind: 'poll', job: 'job-7', output: '' },
    { id: 'poll-1', status: 'running', running: true, output, job: 'job-7', code: null, durationMs: 12 },
  );

  assert.equal(result.output, output);
  assert.equal(tool.output, output);
  assert.equal(tool.status, 'ok', 'a poll that reports a running job is a completed tool call');
});

test('finishCommand prefers the final buffered snapshot over streamed chunks', () => {
  const { tool, result } = runFinishCommand(
    { kind: 'shell', command: 'echo complete', output: 'partial' },
    { id: 'shell-1', status: 'ok', output: 'complete\n', code: 0, durationMs: 3 },
  );

  assert.equal(result.output, 'complete\n', 'stream chunks are not duplicated into the model result');
  assert.equal(tool.output, 'partial', 'the already-rendered streaming card is left intact');
});

test('finishCommand keeps streamed output when an exit has no output snapshot', () => {
  const { result } = runFinishCommand(
    { kind: 'read', path: 'README.md', output: '# Project\n' },
    { id: 'read-1', status: 'ok', code: 0, durationMs: 3 },
  );

  assert.equal(result.output, '# Project\n');
});

test('an empty exit snapshot does not erase streamed output or its error text', () => {
  const { tool, result } = runFinishCommand(
    { kind: 'shell', command: 'echo partial', output: 'partial output' },
    { id: 'shell-2', status: 'failed', output: '', error: 'process failed', code: 1, durationMs: 3 },
  );

  assert.equal(result.output, 'partial output\nprocess failed');
  assert.equal(tool.output, 'partial output\nprocess failed');
});


test('a failed completion cannot answer a subsequent dispatch', () => {
  const h = executionFixture();
  h.run(); h.finish('boom', { status: 'failed', code: 1 });
  h.b.turn.id = 'turn-2'; h.run();
  assert.equal(h.posted.length, 2);
  assert.equal(h.sent.length, 1, 'the second command is still waiting for its own output');
});

test('a write invalidates a successful cached shell answer', () => {
  const h = executionFixture();
  h.run(); h.finish('before');
  h.run({ id: 'write', kind: 'write', path: 'app.js', command: 'after' });
  h.finish('', { id: 'write' });
  h.b.turn.id = 'turn-2'; h.run();
  assert.deepEqual(h.posted.map(m => m.tool), ['shell', 'write', 'shell']);
});
