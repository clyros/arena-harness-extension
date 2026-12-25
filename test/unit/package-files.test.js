'use strict';

// The browser packages used to sweep every file in extension/, shipping test-only modules alongside the live code.
// Computing the file list from the manifest and runtime fetches keeps dead modules out while guaranteeing nothing
// loaded at runtime can be left behind.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const ROOT = path.join(__dirname, '..', '..');
const EXTENSION_DIR = path.join(ROOT, 'extension');
const { packageFiles } = require('../../installer/package-files.js');
const { buildChromium } = require('../../installer/build-chromium.js');
const { buildPackage: buildFirefox } = require('../../installer/build-firefox.js');
const providers = require('../../extension/providers/registry.js');

// Reads one deflate-stored entry from a zip produced by installer/build-firefox.js's zip().
function readZipEntry(zipPath, targetName) {
  const buf = fs.readFileSync(zipPath);
  let offset = 0;
  while (offset + 30 <= buf.length && buf.readUInt32LE(offset) === 0x04034b50) {
    const method = buf.readUInt16LE(offset + 8);
    const packedLen = buf.readUInt32LE(offset + 18);
    const nameLen = buf.readUInt16LE(offset + 26);
    const extraLen = buf.readUInt16LE(offset + 28);
    const name = buf.subarray(offset + 30, offset + 30 + nameLen).toString('utf8');
    const dataStart = offset + 30 + nameLen + extraLen;
    const dataEnd = dataStart + packedLen;
    if (name === targetName) {
      const slice = buf.subarray(dataStart, dataEnd);
      return method === 8 ? zlib.inflateRawSync(slice).toString('utf8') : slice.toString('utf8');
    }
    offset = dataEnd;
  }
  throw new Error(`${targetName} not found in ${zipPath}`);
}

const manifest = JSON.parse(fs.readFileSync(path.join(EXTENSION_DIR, 'manifest.json'), 'utf8'));

test('every file the manifest loads is packaged', () => {
  const files = packageFiles(manifest, { extensionDir: EXTENSION_DIR });
  const expected = new Set([
    'manifest.json',
    ...Object.values(manifest.icons),
    manifest.background.service_worker,
    'lib/execution-identity.js',
    'lib/delivery-outbox.js',
    'lib/outbox-service.js',
    'lib/update-check.js',
    'providers/registry.js',
    ...manifest.content_scripts.flatMap((entry) => [...entry.js, ...(entry.css || [])]),
  ]);
  for (const name of expected) {
    assert.ok(files.includes(name), `${name} is missing from packaged files`);
  }
});

test('runtime-fetched files are packaged', () => {
  const files = packageFiles(manifest, { extensionDir: EXTENSION_DIR });
  assert.ok(files.includes('FEEDBACK.md'), 'FEEDBACK.md is missing');
  for (const site of Object.values(providers.SITES)) {
    for (const file of site.files) {
      assert.ok(files.includes(file), `${site.id} file ${file} is missing`);
    }
  }
});

test('unreferenced modules are not packaged', () => {
  const files = packageFiles(manifest, { extensionDir: EXTENSION_DIR });
  for (const dead of ['lib/run-state.js', 'lib/run-store.js', 'lib/delivery-state.js']) {
    assert.ok(!files.includes(dead), `${dead} should not be packaged`);
  }
});

test('every packaged file exists', () => {
  const files = packageFiles(manifest, { extensionDir: EXTENSION_DIR });
  for (const name of files) {
    assert.ok(fs.existsSync(path.join(EXTENSION_DIR, name)), `${name} does not exist on disk`);
  }
});

test('the Chromium zip keeps the key and the Firefox zip drops it', () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsx-pkg-'));
  const chrome = buildChromium({ outDir });
  const firefox = buildFirefox({ outDir });

  assert.ok(fs.existsSync(chrome.path));
  assert.ok(fs.existsSync(firefox.path));
  assert.deepEqual(chrome.files, firefox.files);

  const chromeManifest = JSON.parse(readZipEntry(chrome.path, 'manifest.json'));
  const firefoxManifest = JSON.parse(readZipEntry(firefox.path, 'manifest.json'));
  assert.equal(chromeManifest.key, manifest.key);
  assert.equal(firefoxManifest.key, undefined);
  assert.ok(Array.isArray(firefoxManifest.background.scripts));
});
