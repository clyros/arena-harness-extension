'use strict';

// The history payload is what the page draws a finished chat from, and a reply that carried tool calls keeps
// them as plain text there. rewriteHistory has to take those tags out, or the page shows them.

const test = require('node:test');
const assert = require('node:assert');

const stream = require('../../extension/providers/arena/stream.js');

function payloadWith(text, extra = {}) {
  return {
    evaluation: { id: 'chat-1' },
    messages: [
      { id: 'm1', role: 'user', content: 'hey' },
      { id: 'm2', role: 'assistant', content: text },
    ],
    ...extra,
  };
}

test('a tool tag in history is stripped and reported as a call', () => {
  const text = 'Working on it.\n\n<dsx:todo>[~] now\n[ ] later</dsx:todo>\n\nDone.';
  const result = stream.rewriteHistory(payloadWith(text));

  assert.strictEqual(result.changed, true, 'a payload with a tag must report a change');
  assert.ok(!JSON.stringify(result.payload).includes('<dsx:todo'), 'the tag must not survive');
  assert.ok(!JSON.stringify(result.payload).includes('</dsx:todo'), 'the closing tag must not survive');
  assert.strictEqual(result.tools.length, 1, 'one call is found');
  assert.strictEqual(result.tools[0].tool, 'todo');
  assert.ok(result.tools[0].command.includes('[~] now'), 'the command is kept');
});

test('a shell tag in history is stripped and never executed', () => {
  const text = '<dsx:shell timeout="60">Get-ChildItem</dsx:shell>';
  const result = stream.rewriteHistory(payloadWith(text));

  assert.strictEqual(result.changed, true);
  assert.ok(!JSON.stringify(result.payload).includes('<dsx:shell'), 'the tag must not survive');
  assert.strictEqual(result.tools.length, 1);
  assert.strictEqual(result.tools[0].tool, 'shell');
  assert.strictEqual(result.tools[0].command, 'Get-ChildItem');
});

test('a payload with no tags is reported unchanged and left alone', () => {
  const payload = payloadWith('Just an ordinary reply, no markup at all.');
  const result = stream.rewriteHistory(payload);

  assert.strictEqual(result.changed, false, 'nothing to rewrite');
  assert.deepStrictEqual(result.tools, []);
  // The caller hands back the original response when nothing changed, so the payload must be untouched.
  assert.strictEqual(result.payload.messages[1].content, 'Just an ordinary reply, no markup at all.');
});

test('the session id survives, and a payload without one does not throw', () => {
  assert.strictEqual(stream.rewriteHistory(payloadWith('plain')).sessionId, 'chat-1');
  assert.doesNotThrow(() => stream.rewriteHistory({}));
  assert.doesNotThrow(() => stream.rewriteHistory(null));
});

test('nested and serialised content is scrubbed too', () => {
  const inner = JSON.stringify({ parts: [{ text: '<dsx:read path="a.txt"></dsx:read>' }] });
  const result = stream.rewriteHistory({
    evaluation: { id: 'chat-2' },
    messages: [{ id: 'm1', role: 'assistant', content: inner }],
  });

  assert.strictEqual(result.changed, true);
  assert.ok(!JSON.stringify(result.payload).includes('<dsx:read'), 'a tag inside serialised JSON must not survive');
  assert.strictEqual(result.tools.length, 1);
  assert.strictEqual(result.tools[0].tool, 'read');
});

test('several calls in one reply are all found, in order', () => {
  const text = '<dsx:todo>[~] a</dsx:todo>\n<dsx:read path="f.txt"></dsx:read>\n<dsx:shell>x</dsx:shell>';
  const result = stream.rewriteHistory(payloadWith(text));

  assert.deepStrictEqual(result.tools.map((call) => call.tool), ['todo', 'read', 'shell']);
  assert.ok(!/<dsx:/.test(JSON.stringify(result.payload)), 'no tag of any kind survives');
});