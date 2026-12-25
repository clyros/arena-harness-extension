// Arena's Agent Mode hands the model a tool list of its own. A model that wants the extension's tools sometimes
// calls them through that list instead of writing a tag: it names `dsx_shell`, sends `{}`, and Arena answers
// "The tool failed." The turn then repeats the same call, because nothing tells it why. These tests replay that
// turn and pin what the rewriter has to report, so the content script can correct it once.
const { test } = require('node:test');
const assert = require('node:assert');
const Arena = require('../../extension/providers/arena/stream.js');

const NL = String.fromCharCode(10);

// One `event: batch` frame carrying AI SDK events, the way the page receives them.
function sseFrame(events) {
  const payload = {
    records: events.map((event, index) => ({ seq_num: index, timestamp: 0, body: JSON.stringify({ data: event, id: 'x' }) })),
    tail: { seq_num: events.length, timestamp: 0 },
  };
  return 'event: batch' + NL + 'id: 0,1,0' + NL + 'data: ' + JSON.stringify(payload) + NL + NL;
}

function runEvents(chunks) {
  const events = [];
  const rewriter = Arena.createEventRewriter({
    sessionId: '01a1eb9b-f455-7682-8d70-9cc40f65d1e4',
    onEvent: (event) => events.push(event),
    onCall: () => {},
  });
  for (const chunk of chunks) rewriter.push(chunk);
  rewriter.flush();
  return events;
}

const misses = (events) => events.filter((e) => e.type === 'native-tool-miss');

// The turn in the report: bash ran in the sandbox, then the model tried the extension's shell as a page tool,
// Arena failed it, and the model tried again with the same empty input.
test('a tool call that names the extension\'s own tool is reported as a miss', () => {
  const events = runEvents([
    sseFrame([
      { type: 'start', messageId: 'msg-1' },
      { type: 'tool-input-start', toolCallId: 'tc_1', toolName: 'dsx_shell' },
      { type: 'tool-input-available', toolCallId: 'tc_1', toolName: 'dsx_shell', input: {} },
      { type: 'tool-output-available', toolCallId: 'tc_1', output: { error: 'The tool failed.' } },
      { type: 'finish' },
    ]),
  ]);
  assert.deepStrictEqual(misses(events).map((e) => e.name), ['dsx_shell'], 'the page failed a call to a tool it does not have');
});

test('the same call repeated in one turn is reported once, not once per attempt', () => {
  const events = runEvents([
    sseFrame([
      { type: 'start', messageId: 'msg-2' },
      { type: 'tool-input-available', toolCallId: 'tc_1', toolName: 'dsx:shell', input: {} },
      { type: 'tool-input-available', toolCallId: 'tc_2', toolName: 'dsx:shell', input: {} },
      { type: 'tool-input-available', toolCallId: 'tc_3', toolName: 'dsx:shell', input: {} },
      { type: 'finish' },
    ]),
  ]);
  assert.strictEqual(misses(events).length, 1, 'one correction is owed per turn, not one per retry');
});

test('a page tool that failed is reported even when its name is one the sandbox uses', () => {
  const events = runEvents([
    sseFrame([
      { type: 'start', messageId: 'msg-3' },
      { type: 'tool-input-available', toolCallId: 'tc_1', toolName: 'bash', input: {} },
      { type: 'tool-output-error', toolCallId: 'tc_1', errorText: 'The tool failed.' },
      { type: 'finish' },
    ]),
  ]);
  assert.deepStrictEqual(misses(events).map((e) => e.name), ['bash'], 'a failed bash reached nothing either');
});

test('a sandbox command that ran is still a sandbox miss, not a failed call', () => {
  const events = runEvents([
    sseFrame([
      { type: 'start', messageId: 'msg-4' },
      { type: 'tool-input-available', toolCallId: 'tc_1', toolName: 'bash', input: { command: 'ls' } },
      { type: 'tool-output-available', toolCallId: 'tc_1', output: { stdout: 'a.txt', status: 'ok' } },
      { type: 'finish' },
    ]),
  ]);
  assert.deepStrictEqual(events.filter((e) => e.type === 'foreign-tool').map((e) => e.name), ['bash']);
  assert.strictEqual(misses(events).length, 0, 'it ran; the sandbox correction is the one that is owed');
});

test('a search that worked is neither a miss nor a failure', () => {
  const events = runEvents([
    sseFrame([
      { type: 'start', messageId: 'msg-5' },
      { type: 'tool-input-available', toolCallId: 'tc_1', toolName: 'web_search', input: { query: 'x' } },
      { type: 'tool-output-available', toolCallId: 'tc_1', output: { results: [] } },
      { type: 'finish' },
    ]),
  ]);
  assert.strictEqual(misses(events).length, 0);
  assert.strictEqual(events.filter((e) => e.type === 'foreign-tool').length, 0);
});

test('a second turn gets its own report', () => {  const events = runEvents([
    sseFrame([
      { type: 'start', messageId: 'msg-6' },
      { type: 'tool-input-available', toolCallId: 'tc_1', toolName: 'dsx_shell', input: {} },
      { type: 'finish' },
    ]),
    sseFrame([
      { type: 'start', messageId: 'msg-7' },
      { type: 'tool-input-available', toolCallId: 'tc_2', toolName: 'dsx_read', input: {} },
      { type: 'finish' },
    ]),
  ]);
  assert.deepStrictEqual(misses(events).map((e) => e.name), ['dsx_shell', 'dsx_read'], 'the retry in the next turn is a new miss');
});

test('an output that only mentions an error is an answer, not a failure', () => {
  const events = runEvents([
    sseFrame([
      { type: 'start', messageId: 'msg-8' },
      { type: 'tool-input-available', toolCallId: 'tc_1', toolName: 'web_search', input: { query: 'error handling' } },
      { type: 'tool-output-available', toolCallId: 'tc_1', output: 'Articles about error handling in Rust, and why error types are hard.' },
      { type: 'finish' },
    ]),
  ]);
  assert.strictEqual(misses(events).length, 0, 'a result that talks about errors is still a result');
});

test('a page tool that came back with an error status is a miss', () => {
  const events = runEvents([
    sseFrame([
      { type: 'start', messageId: 'msg-9' },
      { type: 'tool-input-available', toolCallId: 'tc_1', toolName: 'read_file', input: { path: 'x' } },
      { type: 'tool-output-available', toolCallId: 'tc_1', output: { status: 'error', message: 'not found' } },
      { type: 'finish' },
    ]),
  ]);
  assert.deepStrictEqual(misses(events).map((e) => [e.name, e.reason]), [['read_file', 'failed']]);
});

test('an own-tool call with arguments includes the exact XML tag hint in native-tool-miss', () => {
  const events = runEvents([
    sseFrame([
      { type: 'start', messageId: 'msg-10' },
      { type: 'tool-input-available', toolCallId: 'tc_1', toolName: 'dsx_read', input: { path: 'README.md' } },
      { type: 'finish' },
    ]),
  ]);
  const miss = misses(events).at(0);
  assert.strictEqual(miss.name, 'dsx_read');
  assert.strictEqual(miss.reason, 'not-a-tool');
  assert.strictEqual(miss.tagHint, '<dsx:read>README.md</dsx:read>');
});
