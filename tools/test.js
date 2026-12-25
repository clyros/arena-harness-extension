'use strict';

// Node 20 treats quoted globs as filenames. Use the same discovery as the release gate.
const { spawnSync } = require('node:child_process');
const { testFiles } = require('./release.js');
const root = require('node:path').join(__dirname, '..');
const result = spawnSync(process.execPath, ['--test', ...process.argv.slice(2), ...testFiles(root)], {
  cwd: root, stdio: 'inherit',
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
