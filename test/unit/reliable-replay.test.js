'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createReliableExecution } = require('../../host/reliable-execution.js');

function fixture() {
  const records = new Map();
  const journal = {
    claim(call) {
      const key = call.scope.runId + ':' + call.callId;
      const record = records.get(key);
      if (record) return { kind: 'existing', record };
      const created = { fingerprint: 'same', results: [] };
      records.set(key, created);
      return { kind: 'new', ownerToken: 'owner', record: created };
    },
    finish(call, ownerToken, outcome, kind) {
      const record = records.get(call.scope.runId + ':' + call.callId);
      record.results.push({ resultId: 'result', kind, outcome });
      return record;
    },
  };
  const sent = [];
  const service = createReliableExecution({ journal, normalize: (request) => request, send: (message) => sent.push(message) });
  const request = { id: 'call', reliability: { version: 1, scope: { runId: 'run' }, callId: 'call' } };
  return { service, request, sent };
}

for (const running of [true, false]) {
  test(`poll replay retains job identity and running=${running}`, () => {
    const { service, request, sent } = fixture();
    service.prepare(request);
    service.capture({ type: 'exit', id: 'call', job: 'job-2', running, status: running ? 'running' : 'ok', output: 'tick' });
    service.prepare({ ...request, id: 'retry' });
    assert.equal(sent.at(-1).job, 'job-2');
    assert.equal(sent.at(-1).running, running);
  });
}

test('replay returns MCP image bytes with the original result', () => {
  const { service, request, sent } = fixture();
  service.prepare(request);
  service.attachment('call', { name: 'mcp-image.png', mime: 'image/png', size: 5, data: 'aGVsbG8=' });
  service.capture({ type: 'exit', id: 'call', status: 'ok', code: 0 });

  service.prepare({ ...request, id: 'retry' });

  assert.deepEqual(sent.filter((message) => message.type === 'attachment').map((message) => message.data), ['aGVsbG8=']);
  assert.equal(sent.at(-1).type, 'exit');
  assert.equal(sent.at(-1).replayed, true);
});

test('replay refuses an attachment when its bytes were not retained', () => {
  const { service, request, sent } = fixture();
  service.prepare(request);
  service.attachment('call', { name: 'file.pdf', mime: 'application/pdf', size: 4, path: 'temporary.pdf' });
  service.capture({ type: 'exit', id: 'call', status: 'ok', code: 0 });

  service.prepare({ ...request, id: 'retry' });

  assert.equal(sent.at(-1).status, 'interrupted');
  assert.match(sent.at(-1).error, /Attachment requires explicit recovery/);
});

test('replay preserves checkpoint metadata for write results', () => {
  const { service, request, sent } = fixture();
  service.prepare(request);
  service.capture({ type: 'exit', id: 'call', status: 'ok', code: 0, checkpoint: 'checkpoint-1' });

  service.prepare({ ...request, id: 'retry' });

  assert.equal(sent.at(-1).type, 'exit');
  assert.equal(sent.at(-1).checkpoint, 'checkpoint-1');
});
