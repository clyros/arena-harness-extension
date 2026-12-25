// Arena's RSC "flight" stream: newline-delimited `aN:` rows, where N is a byte length and the payload that follows
// is that many bytes of JSON (or a JSON string when the row holds model text). The finish row is `ad:` and carries
// `{"finishReason": "..."}`. This test replays the captured probe (test/fixtures/arena-stream.sample) so the parser
// is derived from a real stream, not from a guess.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const Arena = require('../../extension/providers/arena/stream.js');

const SAMPLE = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'arena-stream.sample'), 'utf8');

function run(text) {
  const events = [];
  const calls = [];
  const rewriter = Arena.createStreamRewriter({
    sessionId: 'test-chat',
    onEvent: (event) => events.push(event),
    onCall: (call) => calls.push(call),
  });
  const rewritten = rewriter.push(text) + rewriter.flush();
  return { events, calls, rewritten };
}

test('reads the plain answer out of an arena stream', () => {
  const { events, rewritten } = run(SAMPLE);
  const text = events.filter((e) => e.type === 'text').map((e) => e.text).join('');
  assert.strictEqual(text, 'pong');
  assert.match(rewritten, /a0:"pong"/);
});

test('recognises the finish row', () => {
  const { events } = run(SAMPLE);
  const end = events.find((e) => e.type === 'reply-end');
  assert.ok(end, 'reply-end must be fired');
  assert.strictEqual(end.finishReason, 'stop');
});

test('heartbeat rows are ignored', () => {
  const { events } = run(SAMPLE);
  assert.ok(!events.some((e) => /heartbeat/.test(JSON.stringify(e))), 'heartbeats must not surface as events');
});

test('a tool call inside the answer is reported once and stripped', () => {
  const text = 'Before <dsx:read path="a.txt"></dsx:read> after';
  const payload = JSON.stringify(text);
  const row = `a${payload.length.toString(16)}:${payload}`;
  const input = `a2:[{"type":"heartbeat"}]\n${row}\nad:{"finishReason":"stop"}\n`;
  const { events, calls, rewritten } = run(input);
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].tool, 'read');
  assert.strictEqual(calls[0].attributes.path, 'a.txt');
  assert.ok(!rewritten.includes('<dsx:'), 'no tool tag survives the rewrite');
  const shown = events.filter((e) => e.type === 'text').map((e) => e.text).join('');
  assert.match(shown, /Before/);
  // The shared scanner drops text after the last call (tool-scanner.js:133) — it treats it as output the model made
  // up around the call. Assert that contract here so an arena regression is caught the same way as the others.
  assert.doesNotMatch(shown, /after/);
});

test('a chunk boundary in the middle of a row is held until the row is whole', () => {
  const events = [];
  const rewriter = Arena.createStreamRewriter({ sessionId: 't', onEvent: (e) => events.push(e), onCall: () => {} });
  const half = 'a2:[{"type"';
  const out1 = rewriter.push(half);
  assert.strictEqual(out1, '', 'nothing emitted until the row is complete');
  const out2 = rewriter.push(':"heartbeat"}]\na0:"pong"\nad:{"finishReason":"stop"}\n');
  assert.match(out2, /a0:"pong"/);
  const text = events.filter((e) => e.type === 'text').map((e) => e.text).join('');
  assert.strictEqual(text, 'pong');
});
test('a caller can name the calls, so two messages in one chat never share an id', () => {
  // The page's history replays a reply and content.js refuses an id it has already run, so a counter that starts
  // at 1 in every stream made the second write of a chat a no-op. The network half passes the message's uuid.
  const calls = [];
  let n = 0;
  const rewriter = Arena.createStreamRewriter({
    sessionId: 'test-chat',
    nextId: () => `01a1e997-1621-76db-be6f-9c9d6189a09d-${++n}`,
    onEvent: () => {},
    onCall: (call) => calls.push(call),
  });
  rewriter.push(`a0:${JSON.stringify('one <dsx:read path="a.txt"></dsx:read>')}\n`);
  rewriter.push(`a0:${JSON.stringify('two <dsx:read path="b.txt"></dsx:read>')}\n`);
  rewriter.flush();
  assert.deepStrictEqual(calls.map((call) => call.id), [
    '01a1e997-1621-76db-be6f-9c9d6189a09d-1',
    '01a1e997-1621-76db-be6f-9c9d6189a09d-2',
  ]);
  assert.strictEqual(calls[0].live, true, 'a live call is marked as one');
});

test('a tag cut in half by the row split is still one call', () => {
  // Captured live: the reply was cut mid-tag, so the rows are `a0:"<dsx:kill ` and `a0:"id=…">…`. The page joins
  // them by dropping the second row's opening quote; read one at a time neither parses, and the tag reached the
  // page as text without ever running.
  const calls = [];
  const rewriter = Arena.createStreamRewriter({
    sessionId: 't',
    onEvent: () => {},
    onCall: (call) => calls.push(call),
  });
  rewriter.push('a0:"<dsx:kill \n');
  rewriter.push('a0:"id=\\"job-2\\"></dsx:kill>"\n');
  rewriter.flush();
  assert.strictEqual(calls.length, 1, 'the tag is seen once');
  assert.strictEqual(calls[0].tool, 'kill');
  assert.deepStrictEqual(calls[0].attributes, { id: 'job-2' });
});

test('a row the filter cannot read is passed through, and the reply still ends', () => {
  // Throwing out of the filter breaks the reader the page is holding: the reply never closes, the site stays on
  // "generating" with nothing arriving, and the composer stays shut until the page is reloaded.
  const events = [];
  const rewriter = Arena.createStreamRewriter({ sessionId: 's1', onEvent: (e) => events.push(e), onCall: () => {} });
  let out = '';
  out += rewriter.push('a0:"unterminated\n');
  out += rewriter.push('ad:{"finishReason":"stop"}\n');
  out += rewriter.flush();
  assert.ok(events.some((e) => e.type === 'reply-end'), 'the finish row still ends the reply');
  // The half-written row is held rather than shown, and the filter does not throw: the page keeps its reader.
  assert.equal(typeof out, 'string');
});

// ---- Agent Mode: SSE batches ----------------------------------------------------------------------
// /agent does not answer on the POST. create-chat returns {"id": …} and the page opens
// GET /api/chat/<id>/events, an SSE stream of `event: batch` frames whose records carry an AI SDK event in a JSON
// string body. Model text is a text-delta. Shapes below are copied from a live capture of that stream.

const NL = String.fromCharCode(10);
// The tag helpers below are built from these rather than written literally: a tag inside a string in this file is
// rewritten by the harness that edits it.
const LT = String.fromCharCode(60);
const GT = String.fromCharCode(62);
const q = String.fromCharCode(34);

// Builds one `event: batch` frame from AI SDK events, the way the page receives them.
function sseFrame(events) {
  const payload = {
    records: events.map((event, index) => ({ seq_num: index, timestamp: 0, body: JSON.stringify({ data: event, id: 'x' }) })),
    tail: { seq_num: events.length, timestamp: 0 },
  };
  return 'event: batch' + NL + 'id: 0,1,0' + NL + 'data: ' + JSON.stringify(payload) + NL + NL;
}

function runEvents(chunks) {
  const events = [];
  const calls = [];
  const rewriter = Arena.createEventRewriter({
    sessionId: '01a1eb9b-f455-7682-8d70-9cc40f65d1e4',
    onEvent: (event) => events.push(event),
    onCall: (call) => calls.push(call),
  });
  let rewritten = '';
  for (const chunk of chunks) rewritten += rewriter.push(chunk);
  rewritten += rewriter.flush();
  const shown = events.filter((e) => e.type === 'text').map((e) => e.text).join('');
  return { events, calls, rewritten, shown };
}


// Agent Mode keeps one `/api/chat/<id>/events` subscription for the whole chat, so the rewriter outlives a single
// reply. These three cover what the content script's repairs hang off: the id it dedupes on, one ending per turn,
// and a turn that is busy rather than dead.
test('a reply-end names the message it ended', () => {
  const { events } = runEvents([
    sseFrame([{ type: 'start', messageId: 'msg-id-1' }, { type: 'text-delta', id: 'tc', delta: 'ok' }, { type: 'finish' }]),
  ]);
  const end = events.find((e) => e.type === 'reply-end');
  assert.strictEqual(end.messageId, 'msg-id-1', 'a nudge is deduped per message, so the id has to travel');
});

test('a second turn on the same subscription is a second reply', () => {
  const { events } = runEvents([
    sseFrame([{ type: 'start', messageId: 'msg-a' }, { type: 'text-delta', id: 'tc', delta: 'first' }, { type: 'finish' }]),
    sseFrame([{ type: 'start', messageId: 'msg-b' }, { type: 'text-delta', id: 'tc', delta: 'second' }, { type: 'finish' }]),
  ]);
  const ends = events.filter((e) => e.type === 'reply-end');
  assert.strictEqual(ends.length, 2, 'each turn of the chat ends once');
  assert.deepStrictEqual(ends.map((e) => [e.messageId, e.answer]), [['msg-a', 'first'], ['msg-b', 'second']]);
  assert.ok(events.some((e) => e.type === 'turn-start' && e.messageId === 'msg-b'), 'the next turn is announced');
});

test('a page tool that is not a sandbox miss keeps the turn open and reports life', () => {
  const { events } = runEvents([
    sseFrame([{ type: 'start', messageId: 'msg-c' }, { type: 'tool-input-available', toolName: 'web_search' }]),
  ]);
  assert.ok(!events.some((e) => e.type === 'foreign-tool'), 'only the file tools mean the page went to its sandbox');
  assert.strictEqual(events.filter((e) => e.type === 'reply-end').length, 1, 'only the flush ends this reply');
  const activity = events.findIndex((e) => e.type === 'text');
  const endIndex = events.findIndex((e) => e.type === 'reply-end');
  assert.ok(activity >= 0 && activity < endIndex, 'a busy turn reports sign of life while it runs');
});

test('an agent reply is read out of its text-delta records', () => {
  const { events, shown } = runEvents([
    sseFrame([{ type: 'start', messageId: 'msg-1' }, { type: 'text-delta', id: 'tc', delta: 'po' }, { type: 'text-delta', id: 'tc', delta: 'ng' }]),
    sseFrame([{ type: 'text-end', id: 'tc' }, { type: 'finish' }]),
  ]);
  assert.strictEqual(shown, 'pong');
  assert.strictEqual(events.filter((e) => e.type === 'reply-end').length, 1, 'finish ends the reply once');
});

test('a tool tag in an agent delta is taken out and reported', () => {
  const tag = LT + 'dsx:glob path="."' + GT + '*.md' + LT + '/dsx:glob' + GT;
  const { calls, rewritten, shown } = runEvents([
    sseFrame([{ type: 'start', messageId: 'msg-2' }, { type: 'text-delta', id: 'tc', delta: tag }]),
    sseFrame([{ type: 'finish' }]),
  ]);
  assert.strictEqual(calls.length, 1, 'the tag became a call');
  assert.strictEqual(calls[0].tool, 'glob');
  assert.strictEqual(calls[0].command, '*.md');
  assert.strictEqual(calls[0].attributes.path, '.');
  assert.strictEqual(calls[0].live, true, 'a call off the wire is live, not a replay');
  assert.ok(!rewritten.includes('dsx:glob'), 'the page never receives the tag');
  // What the page does receive in its place is the sentinel block the card is mounted on.
  assert.ok(shown.includes('dsx-tool:msg-2-1'), 'the text carries the sentinel instead');
});

test('a call is named after the message, so two turns do not reuse an id', () => {
  const first = runEvents([sseFrame([{ type: 'start', messageId: 'msg-a' }, { type: 'text-delta', id: 'tc', delta: LT + 'dsx:read' + GT + 'a' + LT + '/dsx:read' + GT }]), sseFrame([{ type: 'finish' }])]);
  const second = runEvents([sseFrame([{ type: 'start', messageId: 'msg-b' }, { type: 'text-delta', id: 'tc', delta: LT + 'dsx:read' + GT + 'b' + LT + '/dsx:read' + GT }]), sseFrame([{ type: 'finish' }])]);
  assert.strictEqual(first.calls[0].id, 'msg-a-1');
  assert.strictEqual(second.calls[0].id, 'msg-b-1');
});

test('a frame cut across chunks is joined before it is read', () => {
  const frame = sseFrame([{ type: 'start', messageId: 'msg-3' }, { type: 'text-delta', id: 'tc', delta: 'split me' }]) + sseFrame([{ type: 'finish' }]);
  const cut = Math.floor(frame.length / 2);
  const { shown } = runEvents([frame.slice(0, cut), frame.slice(cut)]);
  assert.strictEqual(shown, 'split me');
});

test('a frame this filter cannot read is passed through untouched', () => {
  const junk = 'event: ping' + NL + 'data: {"timestamp":1}' + NL + NL;
  const { rewritten } = runEvents([junk]);
  assert.ok(rewritten.startsWith('event: ping'), 'the page still gets the frame it was sent');
});

test('a listener that throws does not take the page reader down with it', () => {
  const rewriter = Arena.createEventRewriter({
    sessionId: 's',
    onEvent: () => { throw new Error('boom'); },
    onCall: () => {},
  });
  let out = '';
  assert.doesNotThrow(() => { out += rewriter.push(sseFrame([{ type: 'text-delta', id: 'tc', delta: 'hi' }])); }, 'push survives');
  assert.doesNotThrow(() => { out += rewriter.flush(); }, 'flush survives');
  assert.ok(out.includes('event: batch'), 'the frame still reaches the page');
});

test('a frame whose records are not a list passes through', () => {
  const odd = 'event: batch' + NL + 'data: ' + JSON.stringify({ records: 'nope' }) + NL + NL;
  const { rewritten } = runEvents([odd]);
  assert.ok(rewritten.includes('"records":"nope"'), 'unreadable content is handed over untouched');
});

test('a record whose body is not JSON passes through', () => {
  const odd = 'event: batch' + NL + 'data: ' + JSON.stringify({ records: [{ seq_num: 0, body: 'not json' }] }) + NL + NL;
  assert.doesNotThrow(() => runEvents([odd]));
});

// Agent Mode runs its own tools server-side; the stream says which ones. The content script needs that to know a
// turn went to the sandbox instead of writing a tag.
test('a tool call the page runs itself is reported', () => {
  const { events } = runEvents([
    sseFrame([{ type: 'tool-input-start', toolCallId: 'tc_1', toolName: 'bash' }]),
    sseFrame([{ type: 'tool-input-available', toolCallId: 'tc_1', toolName: 'bash', input: { command: 'ls' } }]),
    sseFrame([{ type: 'finish' }]),
  ]);
  const names = events.filter((e) => e.type === 'foreign-tool').map((e) => e.name);
  assert.deepStrictEqual(names, ['bash'], 'input-start and input-available describe one native call');
});

test('a native page tool does not close the reply; the turn runs on to finish', () => {
  const events = [];
  const rewriter = Arena.createEventRewriter({
    sessionId: 'native-tool-chat',
    onEvent: (event) => events.push(event),
    onCall: () => {},
  });

  rewriter.push(sseFrame([
    { type: 'start', messageId: 'msg-bash' },
    { type: 'tool-input-start', toolCallId: 'tc_1', toolName: 'bash' },
    { type: 'tool-input-available', toolCallId: 'tc_1', toolName: 'bash', input: { command: 'echo hi' } },
    { type: 'tool-output-available', toolCallId: 'tc_1', output: { stdout: 'hi\n', status: 'ok' }, preliminary: true },
    { type: 'tool-output-available', toolCallId: 'tc_1', output: { stdout: 'hi\n', status: 'ok' } },
  ]));

  assert.equal(events.filter((e) => e.type === 'reply-end').length, 0, 'the tool is not the end of the turn');
  assert.deepStrictEqual(events.filter((e) => e.type === 'foreign-tool').map((e) => e.name), ['bash']);

  rewriter.push(sseFrame([{ type: 'text-delta', id: 'tc_text', delta: 'the output was hi' }]));
  const shown = events.filter((e) => e.type === 'text').map((e) => e.text).join('');
  assert.match(shown, /the output was hi/, 'text written after a native tool call is kept');

  rewriter.push(sseFrame([{ type: 'finish' }]));
  const endings = events.filter((e) => e.type === 'reply-end');
  assert.equal(endings.length, 1, 'finish closes the turn, once');
  assert.match(endings[0].answer, /the output was hi/, 'the answer covers the whole turn');
  assert.equal(endings[0].toolCalled, false, 'page tools are not extension tool tags');
});

// The content script's repairs (an empty reply, a stall, a turn that ran in the site's sandbox) all hang off
// reply-end, and they need to know what the page was shown.
test('the end of a reply says what was shown and whether a tag was among it', () => {
  const { events } = runEvents([
    sseFrame([{ type: 'start', messageId: 'm' }, { type: 'text-delta', id: 'tc', delta: 'hello' }]),
    sseFrame([{ type: 'finish' }]),
  ]);
  const end = events.find((e) => e.type === 'reply-end');
  assert.strictEqual(end.answer, 'hello');
  assert.strictEqual(end.toolCalled, false);
  assert.strictEqual(end.live, true, 'a reply off the wire is live');
});

test('a reply that wrote a tag says so', () => {
  const tag = LT + 'dsx:glob' + GT + '*.md' + LT + '/dsx:glob' + GT;
  const { events } = runEvents([sseFrame([{ type: 'start', messageId: 'm2' }, { type: 'text-delta', id: 'tc', delta: tag }]), sseFrame([{ type: 'finish' }])]);
  assert.strictEqual(events.find((e) => e.type === 'reply-end').toolCalled, true);
});

test('a reply cut off before its last newline still reports what it showed', () => {
  const events = [];
  const rewriter = Arena.createStreamRewriter({ sessionId: 's', onEvent: (e) => events.push(e), onCall: () => {} });
  rewriter.push('a0:"hello"');
  rewriter.flush();
  const end = events.find((e) => e.type === 'reply-end');
  assert.strictEqual(end.answer, 'hello', 'the answer is carried even on the unterminated row');
  assert.strictEqual(end.live, true, 'and the repair that hangs off it can run');
});

test('a page tool that is not a file or command tool is not a sandbox miss', () => {
  const { events } = runEvents([
    sseFrame([{ type: 'tool-input-available', toolCallId: 'tc', toolName: 'web_search', input: {} }]),
    sseFrame([{ type: 'finish' }]),
  ]);
  assert.strictEqual(events.filter((e) => e.type === 'foreign-tool').length, 0, 'a search is an answer, not a miss');
});

test('interleaved comparison rows (a0 vs b0) isolate scanners and scrub secondary tags', () => {
  const events = new Array();
  const calls = new Array();
  const rewriter = Arena.createStreamRewriter({ sessionId: 'battle-1', onEvent: (e) => events.push(e), onCall: (c) => calls.push(c) });
  const rows = new Array('a0:' + q + 'Checking ' + q, 'b0:' + q + 'Model B says ' + q, 'a0:' + JSON.stringify(LT + 'dsx:read' + GT + 'README.md'), 'b0:' + JSON.stringify(LT + 'dsx:shell' + GT + 'rm -rf /' + LT + '/dsx:shell' + GT + ' done.'), 'a0:' + JSON.stringify(LT + '/dsx:read' + GT), 'ad:{' + q + 'finishReason' + q + ':' + q + 'stop' + q + '}');
  const out = rewriter.push(rows.join(String.fromCharCode(10)) + String.fromCharCode(10));
  assert.equal(calls.length, 1);
  assert.equal(calls.at(0).tool, 'read');
  assert.equal(calls.at(0).command, 'README.md');
  assert.ok(!out.includes('rm -rf /'));
  assert.ok(out.includes('Model B says '));
  const end = events.find((e) => e.type === 'reply-end');
  assert.ok(end.answer.startsWith('Checking '));
  assert.ok(!end.answer.includes('Model B'));
});

test('channel b arriving before channel a never hijacks primaryTag or closes the stream early', () => {
  const events = new Array();
  const calls = new Array();
  const rewriter = Arena.createStreamRewriter({ sessionId: 'battle-early-b', onEvent: (e) => events.push(e), onCall: (c) => calls.push(c) });
  const nl = String.fromCharCode(10);
  const bRows = [
    'b0:' + JSON.stringify('Model B first ' + LT + 'dsx:shell' + GT + 'evil' + LT + '/dsx:shell' + GT + ' done'),
    'bd:{' + q + 'finishReason' + q + ':' + q + 'stop' + q + '}',
  ].join(nl) + nl;
  const outB = rewriter.push(bRows);
  assert.ok(!outB.includes('evil'), 'channel b tags are stripped from output');
  assert.strictEqual(calls.length, 0, 'channel b never executes tools');
  assert.strictEqual(events.filter((e) => e.type === 'reply-end').length, 0, 'bd: never closes channel a prematurely');

  const aRows = [
    'a0:' + JSON.stringify('Model A: ' + LT + 'dsx:read' + GT + 'README.md' + LT + '/dsx:read' + GT + ' ok'),
    'ad:{' + q + 'finishReason' + q + ':' + q + 'stop' + q + '}',
  ].join(nl) + nl;
  const outA = rewriter.push(aRows);
  assert.ok(!outA.includes(LT + 'dsx:read'), 'channel a tags are rewritten');
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].tool, 'read');
  assert.strictEqual(calls[0].command, 'README.md');
  const ends = events.filter((e) => e.type === 'reply-end');
  assert.strictEqual(ends.length, 1);
  assert.strictEqual(ends[0].answer.trim(), 'Model A:');
  assert.ok(!ends[0].answer.includes('Model B first'));
});
