'use strict';

// A call that never comes back leaves the chat waiting on a result that does not exist. Seen live: three calls in one
// chat with no result at all, the model waiting on them, and no reminder sent because the turn had already closed.
// The turn watchdog covers a reply that never ends; this covers a call that never answers.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const CONTENT = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'content.js'), 'utf8');

test('MCP timeout and queued time cannot release a dependent call before the host finishes', () => {
  const rpc = { id: 'rpc', kind: 'mcp', timeoutSeconds: 300, status: 'running', startedAt: 1000 };
  const next = { id: 'next', kind: 'read', status: 'queued', queuedAt: 1000 };
  const calls = [rpc, next], finished = [], updates = [];
  let now = 137000;
  const ctx = { Date: { now: () => now }, QUEUED: 'queued', recoveryContext: 'current',
    store: { list: () => calls, set(id, patch) { updates.push(id); Object.assign(calls.find(c => c.id === id), patch); } },
    finishCommand: result => finished.push(result) };
  require('node:vm').runInNewContext(CONTENT.slice(CONTENT.indexOf('  const CALL_BUDGET_MS'), CONTENT.indexOf('  // Whether the reply is still growing')), ctx);
  ctx.sweepStaleCalls();
  assert.deepEqual(finished, []);
  assert.deepEqual(updates, []);
  now = 400000;
  ctx.sweepStaleCalls();
  assert.deepEqual(finished, []);
  assert.deepEqual(updates, ['rpc']);
  assert.equal(next.status, 'queued');
  assert.match(rpc.pausedReason, /host/i);
  assert.equal(rpc.status, 'running');
});

test('the sweep runs on its own', () => {
  assert.match(CONTENT, /const sweepTimer = setInterval\(sweepStaleCalls, 15000\);/);
});
