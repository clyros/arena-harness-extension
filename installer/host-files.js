#!/usr/bin/env node
// What the Windows setup ships of host/: host.js and everything it loads, found by following its `require('./…')`
// calls and direct `path.join(__dirname, '<file>')` references (for workers like tools.js and spawned scripts like
// pick-folder.ps1). A hand-kept list fell behind host.js once and the installed host died on its first require;
// a list read from the code cannot.
//
//   node installer/host-files.js      one file name per line, relative to host/
'use strict';

const fs = require('fs');
const path = require('path');

const HOST_DIR = path.join(__dirname, '..', 'host');
const LOCAL_REQUIRE = /require\(\s*(['"])\.\/([^'"]+)\1\s*\)/g;
const DIRNAME_FILE = /path\.join\(\s*__dirname\s*,\s*(['"])([^'"\\/]+)\1\s*\)/g;

function hostFiles(entry = 'host.js', dir = HOST_DIR) {
  const found = new Set();
  const pending = [entry];
  while (pending.length) {
    const name = pending.shift();
    if (found.has(name)) continue;
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) throw new Error(`host/${name} is required but not on disk`);
    found.add(name);
    if (!name.endsWith('.js') && !name.endsWith('.cjs') && !name.endsWith('.mjs')) continue;
    const source = fs.readFileSync(file, 'utf8');
    for (const match of source.matchAll(LOCAL_REQUIRE)) {
      const required = match[2].endsWith('.js') ? match[2] : `${match[2]}.js`;
      if (!found.has(required)) pending.push(required);
    }
    for (const match of source.matchAll(DIRNAME_FILE)) {
      const sibling = match[2];
      if (!found.has(sibling)) pending.push(sibling);
    }
  }
  return [...found].sort();
}

if (require.main === module) process.stdout.write(`${hostFiles().join('\n')}\n`);

module.exports = { hostFiles };
