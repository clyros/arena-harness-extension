#!/usr/bin/env node
// Checks every script the extension ships before Chrome is asked to load it.
//
//   npm run check
//
// Chrome reads `extension/` straight from this tree, so a page loaded while a file is half-written takes that broken
// copy for the life of the document: the script fails to parse, the rest of the extension still loads, and nothing
// rewrites the site's replies — the model's tags then appear in the chat as plain text and no call runs. Nothing in
// the extension can report that, because the reporting file is the one that broke. This check is the guard: it costs
// a fraction of a second and fails loudly instead of costing a chat.
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const EXTENSION = path.join(ROOT, 'extension');

// Every file under `dir`, with forward slashes, in a fixed order so the report is stable.
function listScripts(dir = EXTENSION, prefix = '') {
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
  return entries.flatMap((entry) => {
    const name = prefix + entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return listScripts(full, `${name}/`);
    return /\.js$/.test(entry.name) ? [name] : [];
  });
}

// The line a syntax error is on, read from the stack the parser builds. Node prints `<file>:<line>` first.
function lineOf(error) {
  const match = /:(\d+)\n/.exec(String(error && error.stack));
  return match ? Number(match[1]) : null;
}

function checkScripts(dir = EXTENSION) {
  const failures = [];
  const scripts = listScripts(dir);
  for (const name of scripts) {
    const source = fs.readFileSync(path.join(dir, name), 'utf8');
    try {
      // Compiling is enough: running a page script needs a window, and this only asks whether it parses.
      new vm.Script(source, { filename: name });
    } catch (error) {
      failures.push({ name, line: lineOf(error), message: String((error && error.message) || error) });
    }
  }
  return { checked: scripts.length, failures };
}

// The manifest is loaded by the same tree, so a half-written one has to fail here too rather than in the browser.
function checkManifest() {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(EXTENSION, 'manifest.json'), 'utf8'));
    if (typeof manifest.version !== 'string') return [{ name: 'manifest.json', line: null, message: 'no version' }];
    return [];
  } catch (error) {
    return [{ name: 'manifest.json', line: null, message: String((error && error.message) || error) }];
  }
}

function main() {
  const { checked, failures } = checkScripts();
  const manifestFailures = checkManifest();
  const all = [...failures, ...manifestFailures];
  if (!all.length) {
    console.log(`${checked} scripts and the manifest parse.`);
    return 0;
  }
  console.error('Chrome would load this tree and fail:');
  for (const failure of all) {
    const where = failure.line ? `${failure.name}:${failure.line}` : failure.name;
    console.error(`  ${where}  ${failure.message}`);
  }
  console.error('Fix these before reloading the extension, or the page will run without its hook.');
  return 1;
}

if (require.main === module) process.exit(main());

module.exports = { checkScripts, checkManifest, listScripts };
