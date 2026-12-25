'use strict';

// A call that was claimed and never answered blocks every retry of the same payload — "Outcome unresolved; rerun
// blocked". That is the right default, and until now it was permanent: a crash during a three-second build poisoned
// that call for the life of the page. Releasing the record is the way out, and only a record that was never
// answered may go, so the escape hatch cannot run a call twice.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createRunJournal } = require('../../host/run-journal.js');

function journal() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsx-journal-release-'));
  return createRunJournal({ root });
}

const SCOPE = { provider:'arena', workspace: 'C:/work', conversationId: 'chat-1', runId: 'run-1' };
const CALL = { scope: SCOPE, callId: 'call-1' };
const PAYLOAD = { tool: 'shell', body: 'dotnet build' };

test('explicit retry authorizes one new attempt without erasing the old claim', () => {
  const log = journal();
  log.claim({...CALL,payload:PAYLOAD});
  const next = log.authorizeRetry(SCOPE, CALL.callId);
  assert.notEqual(next.callId, CALL.callId);
  assert.equal(log.authorizeRetry(SCOPE,CALL.callId).callId,next.callId);
  assert.equal(log.claim({...CALL,payload:PAYLOAD}).kind,'existing');
  const call = {scope:SCOPE,callId:next.callId,payload:PAYLOAD};
  const fresh = log.claim(call);
  assert.equal(fresh.kind,'new');
  log.finish(call,fresh.ownerToken,{status:'ok',output:'rerun'},'foreground-result');
  assert.throws(()=>log.authorizeRetry(SCOPE,next.callId),/already has a result/);
});

test('a claimed call can be released, and the same payload then runs again', () => {
  const log = journal();
  const first = log.claim({ ...CALL, payload: PAYLOAD });
  assert.equal(first.kind, 'new');
  // Every retry of the same payload answers "existing" with no result — the block.
  const blocked = log.claim({ ...CALL, payload: PAYLOAD });
  assert.equal(blocked.kind, 'existing');
  assert.equal(blocked.record.results.length, 0);

  log.release(SCOPE, 'call-1');

  const again = log.claim({ ...CALL, payload: PAYLOAD });
  assert.equal(again.kind, 'new', 'the call may run again');
  assert.notEqual(again.ownerToken, first.ownerToken);
});

test('a call that already has a result cannot be released', () => {
  const log = journal();
  const claimed = log.claim({ ...CALL, payload: PAYLOAD });
  log.finish({ ...CALL, payload: PAYLOAD }, claimed.ownerToken, { status: 'ok', code: 0, output: 'done' }, 'foreground-result');
  assert.throws(() => log.release(SCOPE, 'call-1'), /already has a result/);
  const after = log.claim({ ...CALL, payload: PAYLOAD });
  assert.equal(after.kind, 'existing');
  assert.equal(after.record.results.length, 1, 'and the stored outcome is still there to replay');
});

test('releasing a call that was never claimed says so instead of throwing something else', () => {
  const log = journal();
  assert.throws(() => log.release(SCOPE, 'never-ran'), /Nothing is blocked/);
});

test('releasing one call leaves the others alone', () => {
  const log = journal();
  log.claim({ ...CALL, payload: PAYLOAD });
  log.claim({ scope: SCOPE, callId: 'call-2', payload: { tool: 'read', body: 'a.txt' } });
  log.release(SCOPE, 'call-1');
  const other = log.claim({ scope: SCOPE, callId: 'call-2', payload: { tool: 'read', body: 'a.txt' } });
  assert.equal(other.kind, 'existing', 'the other call is still blocked');
});

// A background launch is a receipt, not an answer: the call is answered by the job's exit. Measured 2026-12-01, a
// job launched at 20:43 and the host was restarted before it ended, so the record kept its launch result and stayed
// `claimed` — every retry answered "rerun blocked" and the release refused it, poisoning the call for the chat.
test('a background launch whose exit never came can be released', () => {
  const log = journal();
  const bg = { scope: SCOPE, callId: 'call-bg' };
  const claimed = log.claim({ ...bg, payload: PAYLOAD });
  log.finish({ ...bg, payload: PAYLOAD }, claimed.ownerToken, { status: 'ok', code: 0, output: '', jobId: 'job-2' }, 'background-launch');
  const blocked = log.claim({ ...bg, payload: PAYLOAD });
  assert.equal(blocked.kind, 'existing');
  assert.equal(blocked.record.state, 'claimed', 'the exit never came, so the call is unresolved');
  assert.equal(blocked.record.results.length, 1, 'but a launch receipt is on it, which used to refuse the release');

  log.release(SCOPE, 'call-bg');
  assert.equal(log.claim({ ...bg, payload: PAYLOAD }).kind, 'new', 'the call may run again');
});

test('a background job that did finish cannot be released', () => {
  const log = journal();
  const bg = { scope: SCOPE, callId: 'call-bg2' };
  const claimed = log.claim({ ...bg, payload: PAYLOAD });
  log.finish({ ...bg, payload: PAYLOAD }, claimed.ownerToken, { status: 'ok', code: 0, output: '', jobId: 'job-3' }, 'background-launch');
  log.finish({ ...bg, payload: PAYLOAD }, claimed.ownerToken, { status: 'ok', code: 0, output: 'done', jobId: 'job-3' }, 'background-exit');
  assert.throws(() => log.release(SCOPE, 'call-bg2'), /already has a result/);
  assert.equal(log.claim({ ...bg, payload: PAYLOAD }).kind, 'existing', 'the finished outcome is still there to replay');
});
