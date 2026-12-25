'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'content.js'), 'utf8');
const start = source.indexOf('  function isTestCommand(command) {');
const end = source.indexOf('\n  function runCommand(id,', start);
assert.ok(start >= 0 && end > start, 'test-command policy stays extractable for focused tests');
const policySource = `${source.slice(start, end)}\n({ isTestCommand, shouldRunInBackground });`;
const policy = vm.runInNewContext(policySource, {});

test('a requested background npm test stays foreground until its result is known', () => {
  const tool = {
    kind: 'shell',
    command: 'npm test 2>&1 | Select-Object -Last 20',
    attributes: { background: 'true' },
  };

  assert.equal(policy.isTestCommand(tool.command), true);
  assert.equal(policy.shouldRunInBackground(tool), false);
});

test('ordinary background commands and post-completion test reruns remain allowed', () => {
  assert.equal(policy.shouldRunInBackground({
    kind: 'shell',
    command: 'npm run dev',
    attributes: { background: 'true' },
  }), true);
  assert.equal(policy.shouldRunInBackground({
    kind: 'shell',
    command: 'npm test',
    attributes: {},
  }), false);
});

test('watch-mode test commands can remain in the background', () => {
  const tool = {
    kind: 'shell',
    command: 'npm test -- --watch',
    attributes: { background: 'true' },
  };

  assert.equal(policy.isTestCommand(tool.command), false);
  assert.equal(policy.shouldRunInBackground(tool), true);
});

test('runCommand passes the guarded background flag to the host', () => {
  const start = source.indexOf('  function runCommand(id,');
  const end = source.indexOf('\n  function runApprovedCommands()', start);
  assert.ok(start >= 0 && end > start);
  assert.match(source.slice(start, end), /background: shouldRunInBackground\(tool\)/);
});
