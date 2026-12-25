#!/usr/bin/env node
// Computes the exact set of files a browser package must ship from extension/, starting from the manifest and
// following importScripts(...) in the background worker plus chrome.runtime.getURL('<literal>') fetches in shipped
// scripts. Shipping only referenced files keeps test-only modules out of the zip while guaranteeing nothing loaded
// at runtime can be omitted.
'use strict';

const fs = require('fs');
const path = require('path');

const EXTENSION_DIR = path.join(__dirname, '..', 'extension');
const IMPORT_SCRIPTS = /importScripts\(([^)]*)\)/g;
const STRING_LITERAL = /(['"])([^'"]+)\1/g;
const RUNTIME_GET_URL = /chrome\.runtime\.getURL\(\s*(['"])([^'"]+)\1\s*\)/g;

function toPosix(file) {
  return String(file).replace(/\\/g, '/').replace(/^\/+/, '');
}

function packageFiles(manifest, { extensionDir = EXTENSION_DIR } = {}) {
  const files = new Set(['manifest.json']);
  const add = (entry) => {
    if (typeof entry !== 'string' || !entry || entry.includes('*')) return;
    files.add(toPosix(entry));
  };

  for (const icon of Object.values(manifest.icons || {})) add(icon);
  if (manifest.background) {
    if (manifest.background.service_worker) add(manifest.background.service_worker);
    for (const script of manifest.background.scripts || []) add(script);
  }
  for (const entry of manifest.content_scripts || []) {
    for (const file of entry.js || []) add(file);
    for (const file of entry.css || []) add(file);
  }
  for (const entry of manifest.web_accessible_resources || []) {
    for (const file of entry.resources || []) add(file);
  }
  // The options page and the local CSS/JS it names in its HTML are shipped with the extension too.
  const optionsPage = manifest.options_ui && manifest.options_ui.page;
  if (optionsPage) {
    add(optionsPage);
    const pagePath = path.join(extensionDir, optionsPage);
    if (fs.existsSync(pagePath)) {
      const html = fs.readFileSync(pagePath, 'utf8');
      for (const match of html.matchAll(/(?:src|href)\s*=\s*(['"])([^'"]+)\1/gi)) {
        if (/^[a-z][a-z0-9+.-]*:/i.test(match[2]) || match[2].startsWith('//')) continue;
        const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(toPosix(optionsPage)), match[2].split(/[?#]/)[0]));
        if (resolved.startsWith('..')) continue;
        add(resolved);
      }
    }
  }

  // Follow importScripts(...) inside the background worker so Chromium and Firefox packages agree on background code.
  const worker = manifest.background && manifest.background.service_worker;
  if (worker) {
    const workerPath = path.join(extensionDir, worker);
    if (fs.existsSync(workerPath)) {
      const source = fs.readFileSync(workerPath, 'utf8');
      for (const call of source.matchAll(IMPORT_SCRIPTS)) {
        for (const arg of call[1].matchAll(STRING_LITERAL)) add(arg[2]);
      }
    }
  }

  // Scan every referenced JS file for literal chrome.runtime.getURL('...') paths.
  const scanned = new Set();
  let grew = true;
  while (grew) {
    grew = false;
    for (const name of [...files]) {
      if (scanned.has(name) || !name.endsWith('.js')) continue;
      scanned.add(name);
      const full = path.join(extensionDir, name);
      if (!fs.existsSync(full)) continue;
      const source = fs.readFileSync(full, 'utf8');
      for (const match of source.matchAll(RUNTIME_GET_URL)) {
        const ref = toPosix(match[2]);
        if (!files.has(ref)) {
          files.add(ref);
          grew = true;
        }
      }
    }
  }

  const sorted = [...files].sort();
  for (const name of sorted) {
    const full = path.join(extensionDir, name);
    if (!fs.existsSync(full)) throw new Error(`Extension package references a missing file: ${name}`);
  }
  return sorted;
}

if (require.main === module) {
  const manifest = JSON.parse(fs.readFileSync(path.join(EXTENSION_DIR, 'manifest.json'), 'utf8'));
  process.stdout.write(`${packageFiles(manifest).join('\n')}\n`);
}

module.exports = { packageFiles };
