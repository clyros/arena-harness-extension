'use strict';

// The Windows setup used to copy a hand-kept list of host files, and the list fell behind host.js: the installed host
// died on its first `require` and the pill said "Not connected" forever. The payload is now computed from what
// host.js loads, and these tests hold it to that by starting a host from nothing but the payload.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const { hostFiles } = require('../../installer/host-files.js');

test('the payload holds every module host.js loads', () => {
  const files = hostFiles();
  for (const name of ['host.js', 'inline-script.js', 'checkpoints.js', 'run-journal.js', 'reliable-execution.js',
    'mcp-image.js', 'tools.js', 'mcp.js', 'mcp-config.js', 'toml.js', 'instructions.js', 'pick-folder.ps1']) {
    assert.ok(files.includes(name), `${name} is missing from ${files.join(', ')}`);
  }
  assert.deepEqual(files, [...files].sort());
});

test('test-only modules are not shipped', () => {
  const files = hostFiles();
  for (const name of ['audit.js', 'dashboard.js', 'install.js']) assert.ok(!files.includes(name), `${name} is shipped`);
});

test('a host copied from the payload answers hello', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsx-payload-'));
  const hostDir = path.join(temp, 'host');
  fs.mkdirSync(hostDir);
  for (const name of hostFiles()) fs.copyFileSync(path.join(ROOT, 'host', name), path.join(hostDir, name));
  // The setup lays the extension next to the host, which is where the host reads its version from.
  fs.mkdirSync(path.join(temp, 'extension'));
  fs.copyFileSync(path.join(ROOT, 'extension', 'manifest.json'), path.join(temp, 'extension', 'manifest.json'));
  const env = {
    ...process.env,
    DSX_RUN_JOURNAL_DIR: path.join(temp, 'runs'),
    DSX_USER_DIR: path.join(temp, 'user'),
  };
  const run = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'smoke-host.js'), '--host', path.join(hostDir, 'host.js')],
    { env, encoding: 'utf8', timeout: 20000 });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  assert.match(run.stdout, /ok {2}host /);
  // Without this a smoke test that ignored --host would start the repository's host and pass for the wrong reason.
  assert.ok(run.stdout.includes(hostDir), `the smoke test did not start the copied host:\n${run.stdout}`);
});
