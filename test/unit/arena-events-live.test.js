// Agent Mode's events stream carries a stored chat's whole log, because the page reads a chat through the same
// subscription it is answered on. The last turn of that log is a record, not a reply: it is still rewritten, so the
// page shows no tags, but the harness must not treat it as an answer it owes a repair to — that is how opening a
// chat from the sidebar came to remind a task list nobody was working on. `isLiveTurn` is the page's answer to
// "did anyone ask?", and these tests hold the line between a read and a reply.
const { test } = require('node:test');
const assert = require('node:assert');

const Arena = require('../../extension/providers/arena/stream.js');

// One `event: batch` frame, holding the records the site sends. A record's `body` is a JSON string of its own.
function frame(records) {
  const payload = { records: records.map((data) => ({ body: JSON.stringify({ data }) })) };
  return `data: ${JSON.stringify(payload)}\n\n`;
}

function turn(messageId, text) {
  return frame([
    { type: 'start', messageId },
    { type: 'text-delta', delta: text },
    { type: 'finish' },
  ]);
}

function createRewriter({ isLiveTurn, events = [], calls = [] }) {
  const rewriter = Arena.createEventRewriter({
    sessionId: 'chat-1',
    onEvent: (event) => events.push(event),
    onCall: (call) => calls.push(call),
    ...(isLiveTurn ? { isLiveTurn } : {}),
  });
  const feed = (...chunks) => chunks.map((chunk) => rewriter.push(chunk)).join('');
  return { rewriter, events, calls, feed };
}

const endsOf = (events) => events.filter((event) => event.type === 'reply-end');

test('a turn read out of stored history is reported, not answered', () => {
  const { rewriter, events, feed } = createRewriter({ isLiveTurn: () => false });
  const rewritten = feed(turn('m1', 'The report is finished.')) + rewriter.flush();
  const [end] = endsOf(events);
  assert.ok(end, 'the reply still has to end, so the site closes its own generating state');
  assert.strictEqual(end.live, false);
  assert.strictEqual(end.messageId, 'm1');
  assert.match(rewritten, /The report is finished\./, 'the page keeps its text');
});

test('a turn this page asked for is still a live reply', () => {
  const { rewriter, events, feed } = createRewriter({ isLiveTurn: () => true });
  feed(turn('m1', 'Working on it.'));
  rewriter.flush();
  assert.strictEqual(endsOf(events)[0].live, true);
});

// The flip stands for the message going out on the input endpoint: it is seen between two turns of the same
// subscription, which is how Agent Mode keeps one subscription for a whole chat.
test('a question asked later makes the turn that follows it live', () => {
  let asked = false;
  const { rewriter, events, feed } = createRewriter({ isLiveTurn: () => asked });
  feed(turn('m1', 'An earlier job.'));
  asked = true;
  feed(turn('m2', 'Here is the answer.'));
  rewriter.flush();
  const ends = endsOf(events);
  assert.strictEqual(ends.length, 2, 'each turn ends once');
  assert.strictEqual(ends[0].live, false, 'the stored turn was over before anyone asked');
  assert.strictEqual(ends[1].live, true, 'the turn after the question is the reply to it');
});

test('a stored turn does not start counting a stream', () => {
  const read = createRewriter({ isLiveTurn: () => false });
  read.feed(turn('m1', 'One.'), turn('m2', 'Two.'));
  assert.ok(!read.events.some((event) => event.type === 'turn-start'), 'no stream is armed for a chat being read');

  const asked = createRewriter({ isLiveTurn: () => true });
  asked.feed(turn('m1', 'One.'), turn('m2', 'Two.'));
  const starts = asked.events.filter((event) => event.type === 'turn-start');
  assert.strictEqual(starts.length, 1, 'a turn after a finished one is a new reply');
  assert.strictEqual(starts[0].messageId, 'm2');
});

// A record body that claims to be JSON but is not means the frame shape moved and the parser has fallen behind: every
// record in that frame is skipped, so the reply inside it reaches the page as raw tags and no call is ever made. That
// used to happen in silence, which is why a whole chat could show tags with nothing to explain it.
test('a record body the parser cannot read is reported once per stream', () => {
  const { rewriter, events, feed } = createRewriter({ isLiveTurn: () => true });
  const truncated = `data: ${JSON.stringify({
    records: [{ body: '{"data":{"type":"text-delta","delta":"the tag <dsx:shell>"' }],
  })}\n\n`;
  feed(truncated, truncated);
  rewriter.flush();

  const reported = events.filter((event) => event.type === 'stream-unreadable');
  assert.strictEqual(reported.length, 1, 'one report for the stream, not one for every frame');
  assert.match(reported[0].sample, /^\{/, 'the first bytes are kept, so the shape can be read back');
});

test('a control record is not mistaken for a frame the parser cannot read', () => {
  const { rewriter, events, feed } = createRewriter({ isLiveTurn: () => true });
  // The site sends these beside the model's text; their body was never JSON.
  const control = `data: ${JSON.stringify({
    records: [{ seq_num: 7, timestamp: 0, headers: [['', 'trim']], body: '\u0000\u0000\u0000\u0000' }],
  })}\n\n`;
  feed(control);
  rewriter.flush();

  assert.strictEqual(events.filter((event) => event.type === 'stream-unreadable').length, 0);
});
