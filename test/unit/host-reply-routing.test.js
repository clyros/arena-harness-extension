'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { worker } = require('./execution-routing-fixture.cjs');

test('after worker restart only the original document receives a known reply; orphan exits are not broadcast', async () => {
  const first = worker(), original = first.tab(1, 'original');
  original.onMessage.fire({ type: 'exec', id: 'card' });
  const request = first.native.messages.find(m => m.type === 'exec');
  const second = worker(first.session);
  await new Promise(resolve => setImmediate(resolve)); // session storage has been read
  const different = second.tab(1, 'new-document'), owner = second.tab(1, 'original'), other = second.tab(2);
  owner.onMessage.fire({ type: 'connect-host' });
  for (const [id, output] of [[request.id, 'owned'], [request.id, 'late'], ['unknown', 'private']]) {
    second.native.onMessage.fire({ type: 'exit', id, output });
  }
  assert.deepEqual(owner.messages.filter(m => m.type === 'exit').map(m => [m.id, m.output]), [['card', 'owned']]);
  assert.equal(different.messages.length, 0); assert.equal(other.messages.length, 0);
});

test('MCP snapshots stay with the requesting tab until the final settled piece', () => {
  const w = worker(), a = w.tab(1), b = w.tab(2);
  for (const tab of [a, b]) tab.onMessage.fire({ type: 'mcp-list', id: 'list', cwd: tab === a ? 'A' : 'B' });
  const requests = w.native.messages.filter(m => m.type === 'mcp-list');
  for (const { id, cwd } of requests) {
    for (const [done, part] of [[false, 0], [false, 1], [true, 0], [true, 1], [true, 1]]) {
      w.native.onMessage.fire({ type: 'mcp-servers', id, done, part, parts: 2, text: cwd });
    }
  }
  for (const [tab, cwd] of [[a, 'A'], [b, 'B']]) {
    assert.deepEqual(tab.messages.map(m => m.id + m.text), Array(4).fill('list' + cwd));
  }
});

test('multi-piece instructions retain their requester until the last piece', () => {
  const w = worker(), a = w.tab(1), b = w.tab(2);
  a.onMessage.fire({ type: 'read-instructions', id: 'prompt' });
  const { id } = w.native.messages.find(m => m.type === 'read-instructions');
  for (const part of [0, 1, 1]) w.native.onMessage.fire({ type: 'instructions', id, parts: 2, part });
  assert.deepEqual(a.messages.map(m => [m.id, m.part]), [['prompt', 0], ['prompt', 1]]);
  assert.equal(b.messages.length, 0);
});

// Connect the real native-message reader/writer to the in-memory worker. The only
// command is our bounded local fixture, which waits for an explicit release file.
function connectNative(w, root) {
  const child = spawn(process.execPath, [require.resolve('../../host/host.js')], {
    cwd: root, stdio: ['pipe', 'pipe', 'inherit'],
    env: { ...process.env, DSX_USER_DIR: root, DSX_RUN_JOURNAL_DIR: path.join(root, 'journal') },
  });
  const closed = once(child, 'close');
  let pending = Buffer.alloc(0);
  child.stdout.on('data', bytes => {
    pending = Buffer.concat([pending, bytes]);
    while (pending.length >= 4) {
      const end = 4 + pending.readUInt32LE(0);
      if (end > pending.length) break;
      const m = JSON.parse(pending.subarray(4, end)); pending = pending.subarray(end);
      w.native.onMessage.fire(m);
    }
  });
  const record = w.native.postMessage;
  w.native.postMessage = m => {
    record(m);
    const bytes = Buffer.from(JSON.stringify(m)), header = Buffer.alloc(4);
    header.writeUInt32LE(bytes.length); child.stdin.write(Buffer.concat([header, bytes]));
  };
  return async () => { child.stdin.end(); await closed; };
}

test('matching and conflicting dispatches cannot take over an active call or its journal result', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsx-owner-'));
  const w = worker(), close = connectNative(w, root), a = w.tab(1), b = w.tab(2);
  t.after(async () => { await close(); fs.rmSync(root, { recursive: true, force: true }); });
  fs.writeFileSync(path.join(root, 'hold.cjs'), `
    const fs = require('node:fs');
    fs.appendFileSync('counter', '1');
    const timer = setInterval(() => { if (fs.existsSync('release')) { clearInterval(timer); console.log('owner output'); } }, 20);
    setTimeout(() => process.exit(2), 15000).unref();`);
  const scope = { provider: 'arena', workspace: root, conversationId: 'chat', runId: 'run' };
  const request = { type: 'exec', id: 'same-card', command: 'node hold.cjs', shell: process.platform === 'win32' ? 'cmd' : 'sh',
    cwd: root, workspace: root, reliability: { version: 1, scope, callId: 'stable-call' } };
  a.onMessage.fire(request);
  await a.waitFor(m => m.type === 'started');
  for (const [command, status] of [[request.command, 'interrupted'], ['echo unrelated', 'conflict']]) {
    b.onMessage.fire({ ...request, command });
    const rejection = await b.waitFor(m => m.type === 'exit' && m.status === status);
    assert.equal(rejection.id, 'same-card');
  }
  const dispatched = w.native.messages.filter(m => m.type === 'exec');
  assert.equal(new Set(dispatched.map(m => m.id)).size, 3);
  assert.deepEqual(dispatched.map(m => m.reliability.callId), ['stable-call', 'stable-call', 'stable-call']);
  b.onDisconnect.fire();
  assert.equal(a.messages.some(m => m.type === 'exit'), false, 'neither rejection finished the active card');
  fs.writeFileSync(path.join(root, 'release'), '');
  const done = await a.waitFor(m => m.type === 'exit');
  assert.equal(done.status, 'ok'); assert.equal(done.id, request.id); assert.ok(done.resultId);
  const output = p => p.messages.filter(m => m.type === 'output').map(m => m.data).join('').trim();
  assert.equal(output(a), 'owner output'); assert.equal(output(b), '');
  const retry = w.tab(3); retry.onMessage.fire({ ...request, id: 'replay-card' });
  const replay = await retry.waitFor(m => m.type === 'exit');
  assert.equal(replay.replayed, true); assert.equal(replay.id, 'replay-card');
  assert.equal(replay.resultId, done.resultId); assert.equal(output(retry), 'owner output');
  assert.equal(fs.readFileSync(path.join(root, 'counter'), 'utf8'), '1');
});
