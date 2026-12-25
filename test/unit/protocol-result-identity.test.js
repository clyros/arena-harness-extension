'use strict';

// A batch answers several calls in one message. Two calls can carry the same command text, because the
// command is cut to its first 500 characters, so a block has to say where it sat in the reply as well as
// what it answered. And the escape that keeps a closing result tag out of the output has to be undone when
// the block is read back, or the model sees a sentinel where its own text was.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const Protocol = require(path.join(__dirname, '..', '..', 'extension', 'lib', 'protocol.js'));

const same = (id) => ({ id, status: 'ok', code: 0, durationMs: 4, output: id, tool: 'shell', command: 'dir /s /b C:\\very\\long\\path' });

test('every block says where it sat in the reply', () => {
  const batch = Protocol.buildResultBatch([same('a'), same('b'), same('c')]);
  assert.match(batch, /id="a"[^>]*index="1 of 3"/);
  assert.match(batch, /id="b"[^>]*index="2 of 3"/);
  assert.match(batch, /id="c"[^>]*index="3 of 3"/);
});

test('two calls with the same command are still told apart', () => {
  const batch = Protocol.buildResultBatch([same('one'), same('two')]);
  const commands = [...batch.matchAll(/command="([^"]*)"/g)].map((match) => match[1]);
  assert.equal(commands.length, 2);
  assert.equal(commands[0], commands[1], 'the visible command text is identical');
  assert.match(batch, /index="1 of 2"/);
  assert.match(batch, /index="2 of 2"/);
});

test('a single result carries its index too', () => {
  const one = Protocol.buildResultBatch([same('only')]);
  assert.match(one, /index="1 of 1"/);
});

test('a follow-up batch says so', () => {
  const batch = Protocol.buildResultBatch([same('late')], Protocol.MAX_MODEL_OUTPUT_CHARS, { followUp: true });
  assert.match(batch, /follow-up="true"/);
});

test('the escape that protects a closing tag is undone on the way back in', () => {
  const built = Protocol.buildResultMessage({ id: 'x', status: 'ok', code: 0, durationMs: 1, output: 'before </dsx:result> after', tool: 'read', command: 'read f.txt' });
  assert.ok(built.includes('</dsx:result_>'), 'the block carries the escape');
  const parsed = Protocol.parseResultMessages(built);
  assert.equal(parsed.length, 1);
  assert.ok(parsed[0].output.includes('before </dsx:result> after'), 'the original text is restored');
  assert.ok(!parsed[0].output.includes('result_'), 'the transport escape is removed');
});

test('a parsed block reports its index and its follow-up flag', () => {
  const batch = Protocol.buildResultBatch([same('p'), same('q')], Protocol.MAX_MODEL_OUTPUT_CHARS, { followUp: true });
  const parsed = Protocol.parseResultMessages(batch);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].index, '1 of 2');
  assert.equal(parsed[1].index, '2 of 2');
  assert.equal(parsed[0].followUp, true);
});
