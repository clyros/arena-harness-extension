'use strict';

// `/retry`: the user's way out of a call the journal blocked. The command finds the newest call that was started and
// never answered, asks the host to forget it, and dispatches it again through the normal gates.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'content.js'), 'utf8');
const START = SOURCE.indexOf('  async function retryCall(tool) {');
const END = SOURCE.indexOf('\n  // The menu: three groups', START);
assert.ok(START > 0 && END > START, 'the retry helpers remain extractable');
const BODY = SOURCE.slice(START, END);

function harness(tools, { answer = { type: 'journal-released', released: {callId:'retry-attempt'} } } = {}) {
  const state = { asked: [], started: [], stragglerWoke: true, tools: tools.map((tool) => ({ ...tool })) };
  const context = {
    hostInfo: { features: ['reliableRunsV1','retryAttemptsV1'] },
    ownsResult: () => true, settings:{cwd:'C:/work'},
    QUEUED: 'queued',
    chatSessionId: () => 'chat-1',
    store: {
      linkRetry: () => {},
      list: () => state.tools,
      get: (id) => state.tools.find((tool) => tool.id === id),
      set: (id, fields) => {
        let tool = state.tools.find((entry) => entry.id === id);
        if (!tool) { tool = {id}; state.tools.push(tool); }
        Object.assign(tool, fields);
        return tool;
      },
    },
    askHost: async (type, fields) => {
      state.asked.push({ type, fields });
      return answer;
    },
    decide: (id) => state.started.push(id),
    stragglerWoke: true,
  };
  vm.createContext(context);
  vm.runInContext(`${BODY}\n;this.retry = retryBlockedCall;`, context);
  return { context, state, retry: context.retry };
}

const blocked = (id, at = 0) => ({
  id,
  kind: 'shell',
  command: `dotnet build ${id}`,
  sessionId: 'chat-1',
  status: 'interrupted',
  executionIdentity: { version: 1, scope: { provider:'arena', workspace: 'C:/work', conversationId: 'chat-1', runId: 'r' }, callId: id },
  at,
});

test('a blocked call is released and dispatched again', async () => {
  const { context, state, retry } = harness([blocked('call-1')]);
  const result = await retry();
  assert.equal(state.asked.length, 1);
  assert.equal(state.asked[0].type, 'journal-release');
  assert.equal(state.asked[0].fields.callId, 'call-1');
  assert.equal(state.asked[0].fields.scope.conversationId, 'chat-1');
  assert.deepEqual(state.started, ['retry-attempt'], 'approval uses a new unspent id');
  assert.equal(state.tools[1].status, 'awaiting');
  assert.equal(state.tools[1].logicalCallId, 'call-1');
  assert.equal(context.stragglerWoke, false, 'the retry is a new job, so its result may go out on its own');
  assert.match(result.lines[0], /approval/i);
});

test('the newest blocked call is the one retried', async () => {
  const { state, retry } = harness([blocked('call-1'), blocked('call-2')]);
  await retry();
  assert.equal(state.asked[0].fields.callId,'call-2');
  assert.deepEqual(state.started, ['retry-attempt']);
});

test('with nothing blocked the command says so and asks the host nothing', async () => {
  const { state, retry } = harness([{ id: 'a', kind: 'read', status: 'ok', sessionId: 'chat-1' }]);
  const result = await retry();
  assert.equal(state.asked.length, 0);
  assert.equal(result.error, true);
  assert.match(result.lines[0], /No call is blocked/);
});

test('a call from another chat is not retried here', async () => {
  const { state, retry } = harness([{ ...blocked('call-9'), sessionId: 'other-chat' }]);
  const result = await retry();
  assert.equal(state.asked.length, 0);
  assert.equal(result.error, true);
});

test('a refusal from the host is shown and the call is left as it was', async () => {
  const { state, retry } = harness([blocked('call-1')], { answer: { type: 'journal-released', error: 'That call already has a result; there is nothing to release.' } });
  const result = await retry();
  assert.equal(result.error, true);
  assert.match(result.lines[0], /already has a result/);
  assert.deepEqual(state.started, [], 'nothing runs on a refused release');
  assert.equal(state.tools[0].status, 'interrupted');
});
