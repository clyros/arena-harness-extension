#!/usr/bin/env node
// Packs the extension for Firefox into dist/<version>/dsx-<version>-firefox-unsigned.zip.
//
//   node installer/build-firefox.js
//
// The package is the extension folder with one change: the "key" of the manifest is left out, because
// it only pins the extension ID in Chromium and Firefox warns about it. Release Firefox only installs
// an extension that Mozilla has signed, so this file is what you hand to the signing service
// (see "Firefox" in the README). The signed file is then named dsx-<version>-firefox.xpi.
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { packageFiles } = require('./package-files.js');

const ROOT = path.join(__dirname, '..');
const EXTENSION_DIR = path.join(ROOT, 'extension');
const DOS_TIME = 0;
// 1 January 1980, the earliest date a zip can hold, so the same files always give the same package.
const DOS_DATE = (0 << 9) | (1 << 5) | 1;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let index = 0; index < buffer.length; index += 1) crc = CRC_TABLE[(crc ^ buffer[index]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

// A zip file with no extras: local headers, the data, then the central directory.
function zip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of files) {
    const nameBytes = Buffer.from(name, 'utf8');
    const packed = zlib.deflateRawSync(data, { level: 9 });
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // The name is UTF-8.
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    locals.push(local, nameBytes, packed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBytes);

    offset += local.length + nameBytes.length + packed.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

// The manifest as Firefox gets it.
function firefoxManifest(text) {
  const manifest = JSON.parse(text);
  delete manifest.key;
  // Firefox does not start a service worker from a manifest like this one, so the same files are listed the way it
  // starts a background page. Chrome warns about that key, which is why it is added here rather than kept in the
  // shared manifest.
  manifest.background = {
    scripts: ['lib/execution-identity.js', 'lib/delivery-outbox.js', 'lib/outbox-service.js', 'lib/update-check.js', 'providers/registry.js', 'background.js'],
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

function buildPackage({ outDir } = {}) {
  const manifestText = fs.readFileSync(path.join(EXTENSION_DIR, 'manifest.json'), 'utf8');
  const rewritten = firefoxManifest(manifestText);
  const manifest = JSON.parse(rewritten);
  const { version } = manifest;
  const names = packageFiles(manifest, { extensionDir: EXTENSION_DIR });
  const files = names.map((name) => (
    name === 'manifest.json'
      ? { name, data: Buffer.from(rewritten, 'utf8') }
      : { name, data: fs.readFileSync(path.join(EXTENSION_DIR, name)) }
  ));
  const target = path.join(outDir || path.join(ROOT, 'dist', version), `dsx-${version}-firefox-unsigned.zip`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, zip(files));
  return { path: target, version, files: names };
}

if (require.main === module) {
  const built = buildPackage();
  console.log(`Built ${path.relative(ROOT, built.path)} (${built.files.length} files, ${(fs.statSync(built.path).size / 1024).toFixed(0)} KB)`);
} else {
  module.exports = { buildPackage, firefoxManifest, zip, crc32 };
}
