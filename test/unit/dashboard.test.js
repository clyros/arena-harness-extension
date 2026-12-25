'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { AuditLog } = require('../../host/audit.js');
const { DashboardServer } = require('../../host/dashboard.js');

test('DashboardServer enforces auth, serves state, and kills background jobs', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsx-dash-'));
  const auditLog = new AuditLog({ filePath: path.join(tmpDir, 'audit.jsonl') });
  auditLog.record({ id: 't1', type: 'shell', summary: 'git status', exitCode: 0 });

  let killedId = null;
  const dash = new DashboardServer({
    auditLog,
    getBgJobs: () => [{ id: 'job-1', pid: 4242, command: 'npm run dev', cwd: 'F:\\app', running: true }],
    killBgJob: async (id) => { killedId = id; return { ok: true }; },
    getMcpServers: () => [{ name: 'filesystem', status: 'ready', connected: true, toolCount: 11, tools: ['read_file', 'write_file'], error: null }],
  });

  const info = await dash.ensureStarted();
  const baseUrl = 'http://127.0.0.1:' + info.port;

  const unauth = await fetch(baseUrl + '/api/state');
  assert.equal(unauth.status, 401);

  const auth = await fetch(baseUrl + '/api/state', {
    headers: { Authorization: 'Bearer ' + info.token },
  });
  assert.equal(auth.status, 200);
  const state = await auth.json();
  assert.equal(state.bgJobs.length, 1);
  assert.equal(state.bgJobs.at(0).id, 'job-1');
  assert.equal(state.mcpServers.at(0).name, 'filesystem');
  assert.equal(state.mcpServers.at(0).toolCount, 11);
  assert.equal(state.mcpServers.at(0).status, 'ready');
  assert.equal(state.mcpServers.at(0).toolCount, 11);
  assert.equal(state.mcpServers.at(0).status, 'ready');
  assert.equal(state.recentAudit.at(0).summary, 'git status');

  const killRes = await fetch(baseUrl + '/api/jobs/job-1/kill', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + info.token },
  });
  assert.equal(killRes.status, 200);
  assert.equal(killedId, 'job-1');

  await dash.stop();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

