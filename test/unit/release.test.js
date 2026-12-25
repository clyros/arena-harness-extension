'use strict';

// Release builds have to be repeatable from one command: refuse an uncommitted tree by default, keep every manifest
// on the same version when bumping, and write a SHA256SUMS file for everything in dist/<version>.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const { bumpVersion, writeChecksums } = require('../../tools/release.js');

function tempRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsx-release-'));
  fs.mkdirSync(path.join(dir, 'extension'));
  fs.copyFileSync(path.join(ROOT, 'extension', 'manifest.json'), path.join(dir, 'extension', 'manifest.json'));
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(dir, 'package.json'));
  fs.copyFileSync(path.join(ROOT, 'package-lock.json'), path.join(dir, 'package-lock.json'));
  return dir;
}

test('bumpVersion writes the same version to all three files', () => {
  const dir = tempRepo();
  const changed = bumpVersion(dir, '1.4.0');
  assert.deepEqual(changed.sort(), ['extension/manifest.json', 'package-lock.json', 'package.json']);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'extension', 'manifest.json'), 'utf8')).version, '1.4.0');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version, '1.4.0');
  const lock = JSON.parse(fs.readFileSync(path.join(dir, 'package-lock.json'), 'utf8'));
  assert.equal(lock.version, '1.4.0');
  assert.equal(lock.packages[''].version, '1.4.0');
});

test('bumpVersion refuses a version that is not X.Y.Z', () => {
  const dir = tempRepo();
  for (const bad of ['1.4', 'v1.4.0', '1.4.0-beta', '']) {
    assert.throws(() => bumpVersion(dir, bad), /X\.Y\.Z/);
  }
});

test('writeChecksums lists every file with its sha256', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsx-sums-'));
  fs.writeFileSync(path.join(dir, 'b.zip'), 'beta');
  fs.writeFileSync(path.join(dir, 'a.zip'), 'alpha');
  const out = writeChecksums(dir);
  assert.equal(out, path.join(dir, 'SHA256SUMS'));
  const alphaHex = crypto.createHash('sha256').update('alpha').digest('hex');
  const betaHex = crypto.createHash('sha256').update('beta').digest('hex');
  assert.equal(fs.readFileSync(out, 'utf8'), `${alphaHex}  a.zip\n${betaHex}  b.zip\n`);
});

test('writeChecksums with an explicit list ignores stale files in the same folder', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsx-sums-scoped-'));
  fs.writeFileSync(path.join(dir, 'fresh.zip'), 'fresh');
  fs.writeFileSync(path.join(dir, 'stale.xpi'), 'old');
  const out = writeChecksums(dir, ['fresh.zip']);
  const freshHex = crypto.createHash('sha256').update('fresh').digest('hex');
  assert.equal(fs.readFileSync(out, 'utf8'), `${freshHex}  fresh.zip\n`);
});

test('a dirty tree is refused', () => {
  const run = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'release.js')], {
    cwd: ROOT,
    env: { ...process.env, RELEASE_FAKE_DIRTY: '1' },
    encoding: 'utf8',
    timeout: 15000,
  });
  assert.equal(run.status, 2, `${run.stdout}\n${run.stderr}`);
  assert.match(run.stderr, /dirty|uncommitted/i);
});
