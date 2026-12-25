'use strict';

// glob and grep walk synchronously inside a worker. Bounding the walk by visited files and elapsed wall time keeps
// a deep tree or slow network share from stalling a call for ten minutes, and tells the model when a search stopped
// early even if nothing matched before the cap hit.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Inject a small file cap before tools.js loads so the runTool partial-search tests do not need 50,000 files on disk.
process.env.DSX_MAX_WALK_FILES = '10';

const { walk, runTool, MAX_WALK_FILES, MAX_WALK_MS } = require('../../host/tools.js');

function makeTree() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsx-walk-'));
  for (let folder = 0; folder < 3; folder += 1) {
    const dir = path.join(root, `dir-${folder}`);
    fs.mkdirSync(dir);
    for (let file = 0; file < 10; file += 1) {
      fs.writeFileSync(path.join(dir, `f-${file}.txt`), `folder ${folder} file ${file}\n`, 'utf8');
    }
  }
  return root;
}

test('walk stops after maxFiles', () => {
  const root = makeTree();
  let seen = 0;
  const result = walk(root, () => {
    seen += 1;
    return true;
  }, { maxFiles: 10 });
  assert.equal(seen, 10);
  assert.deepEqual(result, { truncated: 'files' });
});

test('walk stops when time runs out', () => {
  const root = makeTree();
  let clock = 0;
  const result = walk(root, () => true, {
    maxFiles: 500,
    maxMs: 3000,
    now: () => {
      clock += 1000;
      return clock;
    },
  });
  assert.deepEqual(result, { truncated: 'time' });
});

test('an untruncated walk says so', () => {
  const root = makeTree();
  let seen = 0;
  const result = walk(root, () => {
    seen += 1;
    return true;
  }, { maxFiles: 100, maxMs: 60000 });
  assert.equal(seen, 30);
  assert.deepEqual(result, { truncated: false });
});

test('a partial glob says it was partial even with no matches', () => {
  const root = makeTree();
  assert.equal(MAX_WALK_FILES, 10);
  assert.ok(MAX_WALK_MS > 0);
  const reply = runTool({ tool: 'glob', cwd: root, body: '**/*.never-matches' });
  assert.equal(reply.status, 'ok');
  assert.match(reply.output, /No files match/);
  assert.match(reply.output, /Stopped after visiting 10 files/);
});

test('a partial grep says it was partial even with no matches', () => {
  const root = makeTree();
  const reply = runTool({ tool: 'grep', cwd: root, body: 'NEVER_FOUND_NEEDLE' });
  assert.equal(reply.status, 'ok');
  assert.match(reply.output, /No matches/);
  assert.match(reply.output, /Stopped after visiting 10 files/);
});
