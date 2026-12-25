'use strict';

// Coverage for the review fixes in host/tools.js: what a read past the end answers, how far the binary
// check looks, and that a write leaves nothing lying beside the file it replaced.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
// The file tools keep a copy of what they replace under DSX_USER_DIR, which defaults to the real ~/.dsx. A test
// run must not leave its temp-workspace checkpoints in the user's home.
process.env.DSX_USER_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dsx-tools-home-'));
const { runTool } = require('../../host/tools.js');

const run = (tool, fields) => runTool({ tool, ...fields });

function workspace() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'dsx-review-'));
  fs.writeFileSync(path.join(cwd, 'notes.txt'), 'one\ntwo\nthree\n');
  return cwd;
}

// A refused call puts its sentence in one of these, depending on where it was caught.
function words(reply) {
  return [reply.output, reply.error].filter((value) => typeof value === 'string').join(' ');
}

test('an offset past the end of a file is answered rather than refused', () => {
  const cwd = workspace();
  const reply = run('read', { cwd, path: 'notes.txt', offset: 40, limit: 5 });
  assert.equal(reply.status, 'ok');
  assert.match(reply.output, /has 3 lines/);
  assert.match(reply.output, /past the end/);
});

test('a NUL late in a file makes it binary, not only one in the first kilobytes', () => {
  const cwd = workspace();
  const NUL = String.fromCharCode(0);
  const LF = String.fromCharCode(10);
  fs.writeFileSync(path.join(cwd, 'late.txt'), 'a'.repeat(9000) + NUL + 'tail' + LF);
  const reply = run('read', { cwd, path: 'late.txt' });
  assert.notEqual(reply.status, 'ok');
  assert.match(words(reply), /binary file/);
});

test('a write leaves no temporary file beside the file it replaced', () => {
  const cwd = workspace();
  const LF = String.fromCharCode(10);
  const reply = run('write', { cwd, path: 'notes.txt', body: 'one' + LF });
  assert.equal(reply.status, 'ok');
  const leftovers = fs.readdirSync(cwd).filter((name) => name.includes('.dsx-') || name.endsWith('.tmp'));
  assert.deepEqual(leftovers, []);
});
