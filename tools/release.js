#!/usr/bin/env node
// One repeatable command to gate and build every release artifact into dist/<version>/ with SHA256SUMS.
//
//   npm run release -- [--version X.Y.Z] [--setup] [--allow-dirty]
//
// Refuses a dirty working tree unless --allow-dirty is passed, so a release artifact never silently ships
// uncommitted edits.
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { buildPackage: buildFirefox } = require('../installer/build-firefox.js');
const { buildChromium } = require('../installer/build-chromium.js');

const ROOT = path.join(__dirname, '..');
const SEMVER = /^\d+\.\d+\.\d+$/;

function bumpVersion(root, version) {
  if (typeof version !== 'string' || !SEMVER.test(version)) {
    throw new Error(`Invalid version "${version}": expected X.Y.Z.`);
  }
  const files = ['extension/manifest.json', 'package.json', 'package-lock.json'];
  for (const rel of files) {
    const full = path.join(root, rel);
    const data = JSON.parse(fs.readFileSync(full, 'utf8'));
    data.version = version;
    if (rel === 'package-lock.json' && data.packages && data.packages['']) {
      data.packages[''].version = version;
    }
    fs.writeFileSync(full, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  }
  return files;
}

function writeChecksums(dir, files = null) {
  const names = (Array.isArray(files)
    ? files.map((file) => path.basename(file)).filter((name) => name && name !== 'SHA256SUMS')
    : fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name !== 'SHA256SUMS')
        .map((entry) => entry.name)
  ).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const lines = names.map((name) => {
    const hash = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, name))).digest('hex');
    return `${hash}  ${name}`;
  });
  const target = path.join(dir, 'SHA256SUMS');
  fs.writeFileSync(target, lines.length ? `${lines.join('\n')}\n` : '', 'utf8');
  return target;
}

function dirtyPaths(root) {
  if (process.env.RELEASE_FAKE_DIRTY === '1') return ['M fake-dirty-file'];
  const check = spawnSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' });
  if (check.status !== 0) throw new Error(check.stderr || 'git status failed');
  return check.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

function testFiles(root) {
  const collect = (relDir, suffix) => {
    const full = path.join(root, relDir);
    if (!fs.existsSync(full)) return [];
    return fs
      .readdirSync(full, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(suffix))
      .map((entry) => path.join(relDir, entry.name))
      .sort();
  };
  return [...collect(path.join('test', 'unit'), '.test.js'), ...collect('desktop-prototype', '.test.cjs')];
}

function runStep(label, command, args) {
  console.log(`\n==> ${label}`);
  const result = spawnSync(command, args, { cwd: ROOT, stdio: 'inherit' });
  if (result.status !== 0) {
    console.error(`Release stopped at "${label}" (exit ${result.status ?? 'signal'}).`);
    process.exit(result.status || 1);
  }
}

function parseArgs(argv) {
  const opts = { version: null, setup: false, allowDirty: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--setup') opts.setup = true;
    else if (arg === '--allow-dirty') opts.allowDirty = true;
    else if (arg === '--version') {
      opts.version = argv[i + 1] || '';
      i += 1;
    } else if (arg.startsWith('--version=')) {
      opts.version = arg.slice('--version='.length);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  if (!opts.allowDirty) {
    const dirty = dirtyPaths(ROOT);
    if (dirty.length) {
      const sample = dirty.slice(0, 5).map((entry) => `  ${entry}`).join('\n');
      console.error(`Refusing to release from a dirty tree (${dirty.length} uncommitted path(s)):\n${sample}`);
      console.error('Commit your changes first, or pass --allow-dirty for a local test build.');
      process.exit(2);
    }
  }

  if (opts.version !== null) {
    const changed = bumpVersion(ROOT, opts.version);
    console.log(`Bumped version to ${opts.version} in ${changed.join(', ')}`);
  }

  runStep('Parse scripts and manifest', process.execPath, ['installer/check-extension.js']);
  runStep('Structural checks', process.execPath, ['tools/verify.js']);
  runStep('Unit suite', process.execPath, ['--test', ...testFiles(ROOT)]);
  runStep('Host smoke test', process.execPath, ['tools/smoke-host.js']);

  const chromium = buildChromium();
  console.log(`Built ${path.relative(ROOT, chromium.path)} (${chromium.files.length} files)`);
  const firefox = buildFirefox();
  console.log(`Built ${path.relative(ROOT, firefox.path)} (${firefox.files.length} files)`);
  const builtArtifacts = [path.basename(chromium.path), path.basename(firefox.path)];

  const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'extension', 'manifest.json'), 'utf8'));
  if (opts.setup) {
    if (process.platform === 'win32') {
      runStep('Windows setup', 'powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'installer/build.ps1']);
      builtArtifacts.push(`dsx-${version}-setup.exe`);
    } else {
      console.warn('Warning: --setup is only supported on Windows; skipped.');
    }
  }

  const sums = writeChecksums(path.join(ROOT, 'dist', version), builtArtifacts);
  console.log(`Wrote ${path.relative(ROOT, sums)}`);
}

if (require.main === module) main();

module.exports = { bumpVersion, writeChecksums, dirtyPaths, parseArgs, testFiles };
