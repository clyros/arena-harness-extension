'use strict';

// The reminder a model gets when it quotes the long one back instead of acting on it. Google AI Mode did exactly
// that: it reproduced the tag list and the closing </dsx:system> in its answer, and ran nothing. The terse reminder
// says the same thing in one sentence and names only the tags a first request needs.

const test = require('node:test');
const assert = require('node:assert/strict');
const Protocol = require('../../extension/lib/protocol.js');

const ENV = { assistant: 'Google AI Mode', cwd: 'F:\\work' };

test('the terse reminder is short, and still names a tag the model can write', () => {
  const text = Protocol.buildTerseReminder(ENV);
  assert.ok(text.startsWith('<dsx:system>'), 'it is still a system block');
  assert.ok(text.endsWith('</dsx:system>'), 'and it is closed');
  assert.match(text, /You are Google AI Mode/);
  assert.match(text, /dsx:read tag/, 'it names the tag the model has to write');
  assert.match(text, /dsx:shell tag/, 'and the other one it needs first');
  // The bound moved from 400 to 560 over three fixes; this form is shorter than the ones with examples in it.
  assert.ok(text.length < 560, `it has to be short to be read as an instruction, not quoted back (was ${text.length})`);
});

test('the terse reminder forbids discussing the tag syntax', () => {
  const text = Protocol.buildTerseReminder(ENV);
  assert.match(text, /Use tags only for requests, not examples/, 'a mention is a call, so a mention has to be forbidden');
});

// Three example tags, three failures: `path="file"` wrote a file called `file`, `path="README.md"` read README.md when
// the user had asked for package.json, and `path="[file]"` read a file literally called `[file]`. Whatever an example
// holds, the model copies it, so there is no example tag at all.
test('the terse reminder carries no example tag to copy', () => {
  const text = Protocol.buildTerseReminder(ENV);
  assert.ok(!/<dsx:read/.test(text), 'no read tag to copy');
  assert.ok(!/<dsx:shell/.test(text), 'no shell tag to copy');
  assert.ok(!text.includes('path="file"'), 'no path that reads as a literal file name');
  assert.ok(!text.includes('path="README.md"'), 'and no real file that could be read by accident');
  assert.ok(!text.includes('[file]'), 'no bracketed placeholder either — that was copied too');
  assert.match(text, /Report specific client failures/, 'a failure is not a reason to give up');
});

test('a terse message carries the terse reminder, not the long one', () => {
  const terse = Protocol.injectPrompt('read the manifest', ENV, { full: true, compact: true, terse: true });
  assert.ok(terse.startsWith('read the manifest'), 'the user text still comes first');
  assert.ok(terse.includes(Protocol.buildTerseReminder(ENV)), 'and the terse reminder follows it');
  assert.ok(!terse.includes('Reminder:'), 'not the long one');

  const long = Protocol.injectPrompt('read the manifest', ENV, { full: true, compact: true });
  assert.ok(long.length > terse.length * 4, 'the long reminder is the one that was being quoted back');
});

test('a message without the flag is unchanged', () => {
  // Every other site asks for the long reminder, and this option must not reach them.
  const plain = Protocol.injectPrompt('hi', ENV, { full: false });
  assert.ok(plain.includes('Reminder:'), 'the ordinary reminder is still the default');
  assert.ok(!plain.includes('only the tag runs'), 'and the terse one is not slipped in');
});

// The hook sends results by itself, through the same builder. Those messages have to carry the provider's shape too:
// on aimode they went out with the long reminder, which names twelve tools the terse one never mentions, and the model
// answered by calling seven of them at once.
test('a result message carries the provider options, not the default reminder', () => {
  const body = Protocol.buildResultMessage({ id: 'chat-x-1', status: 'ok', code: 0, durationMs: 5, tool: 'shell', command: 'ls', output: 'a.txt\nb.txt' });
  const out = Protocol.injectPrompt(body, ENV, { full: false, terse: true, mcp: null, extraBudget: 0 });
  assert.ok(out.includes(Protocol.buildTerseReminder(ENV)), 'the terse reminder is the one attached');
  assert.ok(!out.includes('Reminder:'), 'the twelve-tool list never reaches this surface');
  assert.ok(out.length < 1200, `a result stays small (was ${out.length})`);
});
