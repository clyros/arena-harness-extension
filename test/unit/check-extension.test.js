'use strict';

// The guard that keeps a half-written file out of the browser: Chrome reads `extension/` straight from this tree, and a
// script that fails to parse takes a whole page's rewriting with it while the rest of the extension loads and looks
// healthy. These tests hold the check to what it claims: quiet on the real tree, exact on a broken one.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { checkScripts, checkManifest, listScripts } = require('../../installer/check-extension.js');

test('the tree as it stands parses', () => {
  const { checked, failures } = checkScripts();
  assert.deepEqual(failures, [], 'no script may fail to parse, or Chrome loads a page without its hook');
  // This build ships one provider, so its script count is smaller than the multi-site fork's.
  assert.ok(checked > 25, `expected the whole extension, got ${checked} files`);
  assert.deepEqual(checkManifest(), [], 'the manifest parses and names a version');
});

test('a broken script is named with its line', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsx-check-'));
  try {
    fs.writeFileSync(path.join(dir, 'fine.js'), 'const a = 1;\n');
    fs.writeFileSync(path.join(dir, 'broken.js'), 'const a = 1;\nthis is not javascript;\n');
    const { checked, failures } = checkScripts(dir);
    assert.equal(checked, 2);
    assert.equal(failures.length, 1);
    assert.equal(failures[0].name, 'broken.js');
    assert.equal(failures[0].line, 2);
    assert.match(failures[0].message, /Unexpected identifier/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('only scripts are checked, folders included', () => {
  const scripts = listScripts();
  assert.ok(scripts.includes('page-hook.js'));
  assert.ok(scripts.some((name) => name.startsWith('lib/')), 'nested folders are walked');
  assert.ok(!scripts.some((name) => name.endsWith('.css') || name.endsWith('.json')), 'styles and data are not scripts');
});
