#!/usr/bin/env node
// Packs the extension for Chromium browsers into dist/<version>/arena-harness-<version>-chromium.zip.
//
//   node installer/build-chromium.js
//
// Keeps the manifest's "key" so the unpacked/store extension id stays pinned to this build, and ships only the
// files the manifest and runtime fetches reference.
'use strict';

const fs = require('fs');
const path = require('path');
const { zip } = require('./build-firefox.js');
const { packageFiles } = require('./package-files.js');

const ROOT = path.join(__dirname, '..');
const EXTENSION_DIR = path.join(ROOT, 'extension');

function buildChromium({ outDir } = {}) {
  const manifestText = fs.readFileSync(path.join(EXTENSION_DIR, 'manifest.json'), 'utf8');
  const manifest = JSON.parse(manifestText);
  const { version } = manifest;
  const names = packageFiles(manifest, { extensionDir: EXTENSION_DIR });
  const files = names.map((name) => ({ name, data: fs.readFileSync(path.join(EXTENSION_DIR, name)) }));
  const target = path.join(outDir || path.join(ROOT, 'dist', version), `arena-harness-${version}-chromium.zip`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, zip(files));
  return { path: target, version, files: names };
}

if (require.main === module) {
  const built = buildChromium();
  console.log(`Built ${path.relative(ROOT, built.path)} (${built.files.length} files, ${(fs.statSync(built.path).size / 1024).toFixed(0)} KB)`);
} else {
  module.exports = { buildChromium };
}
