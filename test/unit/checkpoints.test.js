'use strict';

// Every write and edit keeps the copy it replaced, so a bad one can be put back. The tests here go through the tools
// themselves rather than the checkpoint module alone: what matters is that a real `<dsx:write>` leaves something to
// undo, and that an undo never rolls over work it did not make.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const USER_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dsx-undo-home-'));
process.env.DSX_USER_DIR = USER_DIR;

const checkpoints = require('../../host/checkpoints.js');
const { runTool } = require('../../host/tools.js');

function workspace() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'dsx-undo-ws-'));
  return cwd;
}

const read = (file) => fs.readFileSync(file, 'utf8');
const write = (file, text) => fs.writeFileSync(file, text, 'utf8');

for (const change of ['same length', 'deleted']) {
  test(`edit refuses an intervening change (${change})`, t => {
    const cwd = workspace(), file = path.join(cwd, 'race.txt');
    write(file, 'one a');
    const readFile = fs.readFileSync;
    let changed = false;
    t.mock.method(fs, 'readFileSync', (name, ...args) => {
      const data = readFile(name, ...args);
      if (name === file && !changed) {
        changed = true;
        if (change === 'deleted') fs.unlinkSync(file);
        else write(file, 'one b');
      }
      return data;
    });
    const result = runTool({ tool: 'edit', cwd, workspace: cwd, path: file, body: '<dsx:old>one</dsx:old><dsx:new>two</dsx:new>' });
    assert.equal(result.status, 'failed');
    if (change === 'deleted') assert.equal(fs.existsSync(file), false);
    else assert.equal(read(file), 'one b');
  });
}

test('byte pressure keeps the latest undo and returns no ID for an oversized copy', t => {
  const cwd = workspace(), file = path.join(cwd, 'latest');
  const snapshot = previous => checkpoints.snapshot({ workspace: cwd, file, previous, next: 'after' });
  const old = snapshot('old');
  const record = path.join(checkpoints.root(), checkpoints.workspaceKey(cwd).key, old.id, 'content');
  fs.truncateSync(record, checkpoints.MAX_BYTES);
  t.mock.method(Date.prototype, 'toISOString', () => '2099-01-01T00:00:00.000Z');
  write(file, 'after');
  const current = snapshot('latest');
  assert.deepEqual(checkpoints.list(cwd).map(r => r.id), [current.id]);
  assert.equal(checkpoints.restoreOne(cwd, current.id).restored.length, 1);
  assert.equal(read(file), 'latest');
  assert.equal(snapshot(Buffer.alloc(checkpoints.MAX_BYTES + 1))?.id, undefined);
});

test('undo respects deletion after an edit', () => {
  const cwd = workspace(), file = path.join(cwd, 'deleted.txt');
  write(file, 'old');
  const result = runTool({ tool: 'write', path: file, workspace: cwd, body: 'new' });
  fs.unlinkSync(file);
  assert.equal(checkpoints.restoreOne(cwd, result.checkpoint).restored.length, 0);
  assert.equal(fs.existsSync(file), false);
});

test('default workspace can undo a write below a nested directory', () => {
  const file = path.join(workspace(), 'nested', 'file.txt');
  const result = runTool({ tool: 'write', path: file, body: 'new' });
  assert.equal(checkpoints.restoreOne(undefined, result.checkpoint).restored.length, 1);
  assert.equal(fs.existsSync(file), false);
});

test('a write keeps what it replaced, and undo puts it back', () => {
  const cwd = workspace();
  const file = path.join(cwd, 'app.cs');
  write(file, 'class App { }\n');
  const result = runTool({ tool: 'write', path: 'app.cs', cwd, workspace: cwd, body: 'class App { void Run() { } }\n' });
  assert.equal(result.status, 'ok');
  assert.equal(read(file), 'class App { void Run() { } }\n');
  assert.equal(checkpoints.list(cwd).length, 1, 'the write left one checkpoint');
  const undone = checkpoints.restore(cwd, 1);
  assert.equal(undone.restored.length, 1);
  assert.equal(read(file), 'class App { }\n');
  assert.equal(checkpoints.list(cwd).length, 0, 'an undone record is not offered twice');
});

test('edits undo in the order they were made', () => {
  const cwd = workspace();
  const file = path.join(cwd, 'a.txt');
  write(file, 'one\n');
  runTool({ tool: 'edit', path: 'a.txt', cwd, workspace: cwd, body: '<dsx:old >one</dsx:old><dsx:new >two</dsx:new>' });
  runTool({ tool: 'edit', path: 'a.txt', cwd, workspace: cwd, body: '<dsx:old >two</dsx:old><dsx:new >three</dsx:new>' });
  assert.equal(read(file), 'three\n');
  checkpoints.restore(cwd, 1);
  assert.equal(read(file), 'two\n', 'the last edit is undone first');
  checkpoints.restore(cwd, 1);
  assert.equal(read(file), 'one\n');
});

test('edits in the same millisecond undo newest first regardless of directory order', t => {
  const cwd = workspace();
  const file = path.join(cwd, 'rapid.txt');
  const dir = path.join(checkpoints.root(), checkpoints.workspaceKey(cwd).key);
  write(file, 'one');
  t.mock.method(Date.prototype, 'toISOString', () => '2026-12-25T12:00:00.000Z');
  const ids = [];
  for (const body of ['two', 'three', 'four']) {
    const result = runTool({ tool: 'write', path: file, workspace: cwd, body });
    assert.ok(result.checkpoint);
    ids.push(result.checkpoint);
  }
  // Simulate an older host's first record alongside two newly timed records.
  const first = path.join(dir, ids[0], 'meta.json');
  const legacy = JSON.parse(read(first));
  delete legacy.tick;
  write(first, JSON.stringify(legacy));
  const readDir = fs.readdirSync;
  t.mock.method(fs, 'readdirSync', (folder, ...args) =>
    folder === dir ? ids.slice() : readDir(folder, ...args));
  assert.deepEqual(checkpoints.list(cwd).map(record => record.id), ids.slice().reverse());
  assert.equal(checkpoints.restore(cwd, 1).restored.length, 1);
  assert.equal(read(file), 'three');
  assert.equal(checkpoints.restore(cwd, 2).restored.length, 2);
  assert.equal(read(file), 'one');
});

test('undoing a write that created the file removes it again', () => {
  const cwd = workspace();
  const file = path.join(cwd, 'new.txt');
  const result = runTool({ tool: 'write', path: 'new.txt', cwd, workspace: cwd, body: 'fresh\n' });
  assert.equal(result.status, 'ok');
  assert.ok(fs.existsSync(file));
  const undone = checkpoints.restore(cwd, 1);
  assert.equal(undone.restored[0].action, 'deleted');
  assert.equal(fs.existsSync(file), false);
});

test('a file that changed after the edit is left alone', () => {
  const cwd = workspace();
  const file = path.join(cwd, 'b.txt');
  write(file, 'before\n');
  runTool({ tool: 'write', path: 'b.txt', cwd, workspace: cwd, body: 'written by the model\n' });
  write(file, 'the person edited this afterwards\n');
  const undone = checkpoints.restore(cwd, 1);
  assert.equal(undone.restored.length, 0, 'nothing was rolled back over newer work');
  assert.equal(undone.skipped.length, 1);
  assert.match(undone.skipped[0].reason, /changed after that edit/);
  assert.equal(read(file), 'the person edited this afterwards\n');
});

test('undo with nothing recorded says so instead of throwing', () => {
  const cwd = workspace();
  assert.deepEqual(checkpoints.restore(cwd, 1), { restored: [], skipped: [] });
  assert.deepEqual(checkpoints.list(cwd), []);
});

test('one workspace cannot undo another', () => {
  const first = workspace();
  const second = workspace();
  const file = path.join(first, 'c.txt');
  write(file, 'first\n');
  runTool({ tool: 'write', path: 'c.txt', cwd: first, workspace: first, body: 'changed\n' });
  assert.equal(checkpoints.list(second).length, 0, 'the other folder sees nothing');
  assert.equal(checkpoints.restore(second, 1).restored.length, 0);
  assert.equal(read(file), 'changed\n');
});

test('the oldest checkpoints are dropped even when timestamps tie', t => {
  const cwd = workspace();
  const file = path.join(cwd, 'many.txt');
  t.mock.method(Date.prototype, 'toISOString', () => '2026-12-25T12:00:00.000Z');
  const ids = [];
  write(file, '0');
  for (let index = 1; index <= checkpoints.MAX_RECORDS + 5; index += 1) {
    write(file, String(index));
    const record = checkpoints.snapshot({ file, previous: String(index - 1), next: String(index), workspace: cwd, reason: 'write' });
    ids.push(record.id);
  }
  assert.deepEqual(checkpoints.list(cwd).map(record => record.id), ids.slice(-checkpoints.MAX_RECORDS).reverse());
});

test('one change can be put back by its id, which is what a card asks for', () => {
  const cwd = workspace();
  const file = path.join(cwd, 'named.txt');
  write(file, 'first\n');
  const result = runTool({ tool: 'write', path: 'named.txt', cwd, workspace: cwd, body: 'second\n' });
  assert.ok(result.checkpoint, 'the write hands back the id of the copy it kept');
  write(file, 'a third version, by hand\n');
  // The named change is not the newest, and the file has moved on since: it must be refused, not forced.
  const refused = checkpoints.restoreOne(cwd, result.checkpoint);
  assert.equal(refused.restored.length, 0);
  assert.match(refused.skipped[0].reason, /changed after that edit/);
  assert.equal(read(file), 'a third version, by hand\n');
});

test('a card can put back the change it made, and not one it did not', () => {
  const cwd = workspace();
  const file = path.join(cwd, 'card.txt');
  write(file, 'before\n');
  const result = runTool({ tool: 'write', path: 'card.txt', cwd, workspace: cwd, body: 'after\n' });
  assert.equal(read(file), 'after\n');
  const undone = checkpoints.restoreOne(cwd, result.checkpoint);
  assert.equal(undone.restored[0].action, 'restored');
  assert.equal(read(file), 'before\n');
  // A second press has nothing to do: the record is marked restored.
  assert.equal(checkpoints.restoreOne(cwd, result.checkpoint).restored.length, 0);
});

test('a checkpoint id from another workspace cannot be restored here', () => {
  const first = workspace();
  const second = workspace();
  const file = path.join(first, 'x.txt');
  write(file, 'a\n');
  const result = runTool({ tool: 'write', path: 'x.txt', cwd: first, workspace: first, body: 'b\n' });
  const refused = checkpoints.restoreOne(second, result.checkpoint);
  assert.equal(refused.restored.length, 0);
  assert.match(refused.skipped[0].reason, /nothing to put back/);
  assert.equal(read(file), 'b\n');
});
