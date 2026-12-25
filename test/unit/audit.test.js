'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { AuditLog, redactSecrets } = require('../../host/audit.js');

test('redactSecrets masks token and api key assignments', () => {
  assert.equal(
    redactSecrets('GITHUB_TOKEN=ghp_123456 API_KEY=sk-secret --flag=ok'),
    'GITHUB_TOKEN=[REDACTED] API_KEY=[REDACTED] --flag=ok'
  );
});

test('AuditLog records entries, redacts secrets, filters, and rotates on maxBytes', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsx-audit-'));
  const filePath = path.join(tmpDir, 'audit.jsonl');
  const log = new AuditLog({ filePath, maxBytes: 400 });

  log.record({ id: '1', type: 'shell', cwd: 'F:\\repo-a', summary: 'npm test', exitCode: 0, output: 'SECRET_TOKEN=abc12345 passed' });
  log.record({ id: '2', type: 'mcp', cwd: 'F:\\repo-b', summary: 'fs/read_file', exitCode: 0, output: 'hello world' });

  const all = log.readRecent(10);
  assert.equal(all.length, 2);
  assert.equal(all[0].id, '2');
  assert.equal(all[1].outputPreview, 'SECRET_TOKEN=[REDACTED] passed');

  const onlyMcp = log.readRecent(10, { type: 'mcp' });
  assert.equal(onlyMcp.length, 1);
  assert.equal(onlyMcp[0].id, '2');

  log.record({ id: '3', type: 'shell', summary: 'x'.repeat(300), exitCode: 0 });
  assert.equal(fs.existsSync(filePath.replace(/\.jsonl$/, '.1.jsonl')), true);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});
