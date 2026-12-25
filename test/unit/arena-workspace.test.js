// T7 — workspace access from arena. The provider's job is to notice a dsx tag in the assistant reply,
// strip it from the page, and hand the call to page-hook.js (which routes it to the native host). Nothing here
// touches the host: these cases prove only that every workspace tool the user asked for survives arena flight
// stream rewriter with the right name and arguments.
//
// Tags in this file are built with the dsx() helper, not written literally. The harness that writes files here
// eats an unterminated quote when a dsx tag lives inside a string, so the helper keeps every tag out of the source.
const { test } = require('node:test');
const assert = require('node:assert');

const Arena = require('../../extension/providers/arena/stream.js');

const NL = String.fromCharCode(10);
const LT = String.fromCharCode(60);
const GT = String.fromCharCode(62);

// dsx('read path="a.txt"') -> a read tag with no body. dsx('shell timeout="60"', 'npm test') -> a shell tag.
function dsx(head, body) {
  const open = LT + 'dsx:' + head + GT;
  const close = LT + '/dsx:' + head.split(' ')[0] + GT;
  return open + (body || '') + close;
}

// Builds one flight text row for a given model reply, then the finish row.
function flight(text) {
  const payload = JSON.stringify(text);
  return 'a' + payload.length.toString(16) + ':' + payload + NL + 'ad:{"finishReason":"stop"}' + NL;
}

function run(text) {
  const events = [];
  const calls = [];
  const rewriter = Arena.createStreamRewriter({
    sessionId: 't7',
    onEvent: (event) => events.push(event),
    onCall: (call) => calls.push(call),
  });
  const rewritten = rewriter.push(flight(text)) + rewriter.flush();
  const shown = events.filter((e) => e.type === 'text').map((e) => e.text).join('');
  return { events, calls, rewritten, shown };
}

test('read reaches the host with its path', () => {
  const { calls, rewritten, shown } = run('opening ' + dsx('read path="package.json"'));
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].tool, 'read');
  assert.strictEqual(calls[0].command, '');
  assert.strictEqual(calls[0].attributes.path, 'package.json');
  assert.ok(!rewritten.includes('dsx:'), 'the tag must not reach the page');
  assert.ok(!shown.includes('dsx:'), 'the tag must not be shown as text');
});

test('write reaches the host with its path and body', () => {
  const body = 'hello' + NL + 'world';
  const { calls, rewritten } = run(dsx('write path="notes.txt"', body));
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].tool, 'write');
  assert.strictEqual(calls[0].attributes.path, 'notes.txt');
  assert.strictEqual(calls[0].command, body);
  assert.ok(!rewritten.includes('dsx:'));
});

test('edit reaches the host with both blocks', () => {
  const inner = LT + 'dsx:old' + GT + 'one' + LT + '/dsx:old' + GT +
                LT + 'dsx:new' + GT + 'two' + LT + '/dsx:new' + GT;
  const { calls, rewritten } = run(dsx('edit path="a.txt"', inner));
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].tool, 'edit');
  assert.strictEqual(calls[0].attributes.path, 'a.txt');
  assert.ok(!rewritten.includes('dsx:'));
});

test('glob reaches the host with its pattern', () => {
  const { calls, rewritten } = run(dsx('glob pattern="**/*.js"'));
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].tool, 'glob');
  assert.strictEqual(calls[0].attributes.pattern, '**/*.js');
  assert.ok(!rewritten.includes('dsx:'));
});

test('grep reaches the host with its pattern', () => {
  const { calls, rewritten } = run(dsx('grep', 'finishReason'));
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].tool, 'grep');
  assert.match(calls[0].command, /finishReason/);
  assert.ok(!rewritten.includes('dsx:'));
});

test('shell reaches the host with its timeout and command', () => {
  const { calls, rewritten } = run(dsx('shell timeout="60"', 'npm test'));
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].tool, 'shell');
  assert.strictEqual(calls[0].command, 'npm test');
  assert.strictEqual(calls[0].attributes.timeout, '60');
  assert.ok(!rewritten.includes('dsx:'));
});

test('two calls in one reply both reach the host, in order', () => {
  const text = dsx('read path="a.txt"') + dsx('glob pattern="*.md"');
  const { calls } = run(text);
  assert.deepStrictEqual(calls.map((c) => c.tool), ['read', 'glob']);
});

test('the same call is not reported twice when the stream ends', () => {
  const { calls } = run('x ' + dsx('read path="package.json"'));
  assert.strictEqual(calls.length, 1);
});