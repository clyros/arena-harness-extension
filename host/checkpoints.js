'use strict';

// What a write or an edit is about to replace, kept until the user asks for it back.
//
// Every write goes through `writeOut`, which renames a temporary file over the target: crash-safe, and with no way
// back. The copy here is taken before that rename, together with the hash of what replaced it — so an undo can tell
// "nothing has touched this file since that edit" from "something has", and refuse in the second case instead of
// quietly throwing away work it did not make.
//
// Layout, one directory per change, nothing shared between them:
//
//   ~/.dsx/checkpoints-v1/<workspace-hash>/<id>/meta.json
//   ~/.dsx/checkpoints-v1/<workspace-hash>/<id>/content      (absent when the write created the file)
//
// No index file, so two calls finishing at once cannot corrupt one, and a half-written record is simply ignored:
// `meta.json` is written last.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_RECORDS = 100;
const MAX_BYTES = 64 * 1024 * 1024;
// One folder per workspace ever edited in. A renamed project or a test run leaves one behind, so the root is capped
// too, least recently written first.
const MAX_WORKSPACES = 20;

const digest = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

function root() {
  return path.join(process.env.DSX_USER_DIR || path.join(os.homedir(), '.dsx'), 'checkpoints-v1');
}

// One folder per workspace, so `/undo` in one project never reaches into another.
function workspaceKey(workspace) {
  const resolved = path.resolve(String(workspace || os.homedir()));
  const name = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  return { key: digest(Buffer.from(name, 'utf8')).slice(0, 16), resolved };
}

function readMeta(dir) {
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
    if (!meta || meta.version !== 1 || typeof meta.path !== 'string' || typeof meta.at !== 'string') return null;
    return meta;
  } catch {
    return null;
  }
}

function markRestored(dir, meta) {
  try {
    const next = { ...meta, restoredAt: new Date().toISOString() };
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(next), { mode: 0o600 });
  } catch {
    // The record stays usable for a second attempt; only the "already undone" mark is lost.
  }
}

function sizeOfRecord(dir) {
  try {
    return fs.statSync(path.join(dir, 'content')).size;
  } catch {
    return 0;
  }
}

// The wall clock only resolves milliseconds. Break ties with the monotonic
// clock captured at save time, never the file system's directory order.
// Older v1 records have no tick and sort before new records on a tie.
function oldestFirst(a, b) {
  return a.at.localeCompare(b.at) || (a.tick || '').localeCompare(b.tick || '');
}

// Evict from the oldest end. An exact tie should favor the snapshot just saved.
function prune(dir, latest) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  const records = names
    .map((name) => ({ name, meta: readMeta(path.join(dir, name)) }))
    .filter((entry) => entry.meta)
    .sort((a, b) => oldestFirst(a.meta, b.meta) || Number(a.name === latest) - Number(b.name === latest));
  let bytes = records.reduce((total, entry) => total + sizeOfRecord(path.join(dir, entry.name)), 0);
  let count = records.length;
  for (const entry of records) {
    if (count <= MAX_RECORDS && bytes <= MAX_BYTES) break;
    const size = sizeOfRecord(path.join(dir, entry.name));
    try {
      fs.rmSync(path.join(dir, entry.name), { recursive: true, force: true });
      bytes -= size;
      count--;
    } catch {
      // A record that cannot be removed costs disk, not correctness.
    }
  }
}

function readBytes(file) {
  try {
    return fs.readFileSync(file);
  } catch {
    return null;
  }
}

// The same replacement `writeOut` does, for the undo path: a restore that dies half way through would leave a file
// that is neither the old one nor the new one.
function writeInPlace(file, buffer) {
  let mode;
  try {
    mode = fs.statSync(file).mode & 0o777;
  } catch {
    mode = undefined;
  }
  const temp = `${file}.dsx-undo-${process.pid}-${Date.now()}.tmp`;
  fs.writeFileSync(temp, buffer, mode === undefined ? undefined : { mode });
  fs.renameSync(temp, file);
}

function pruneRoot() {
  try {
    const base = root();
    const dirs = fs
      .readdirSync(base)
      .map((name) => {
        try {
          return { dir: path.join(base, name), at: fs.statSync(path.join(base, name)).mtimeMs };
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => b.at - a.at);
    for (const entry of dirs.slice(MAX_WORKSPACES)) {
      fs.rmSync(entry.dir, { recursive: true, force: true });
    }
  } catch {
    // An unreadable root is not worth failing a write over.
  }
}

// Keeps what `file` holds now, before `next` replaces it. Returns the record, or null when nothing could be saved —
// a checkpoint that fails must never cost the user the write they asked for.
function snapshot({ file, previous, next, workspace, reason } = {}) {  try {
    if (!file) return null;
    const target = path.resolve(file);
    const created = previous === null || previous === undefined;
    const before = created ? null : Buffer.isBuffer(previous) ? previous : Buffer.from(String(previous), 'utf8');
    if (before && before.length > MAX_BYTES) return null;
    const after = Buffer.isBuffer(next) ? next : Buffer.from(String(next === undefined ? '' : next), 'utf8');
    const { key, resolved } = workspaceKey(workspace);
    const dir = path.join(root(), key);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const id = `${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const record = path.join(dir, id);
    fs.mkdirSync(record, { recursive: true, mode: 0o700 });
    if (!created) fs.writeFileSync(path.join(record, 'content'), before, { mode: 0o600 });
    const meta = {
      version: 1,
      id,
      path: target,
      at: new Date().toISOString(),
      // Fixed-width decimal preserves nanosecond precision through JSON and string sorting.
      tick: process.hrtime.bigint().toString().padStart(20, '0'),
      size: created ? 0 : before.length,
      created,
      after: digest(after),
      reason: reason || 'write',
      workspace: resolved,
      restoredAt: null,
    };
    fs.writeFileSync(path.join(record, 'meta.json'), JSON.stringify(meta), { mode: 0o600 });
    prune(dir, id);
    pruneRoot();
    return fs.existsSync(path.join(record, 'meta.json')) ? meta : null;
  } catch {
    return null;
  }
}

// The changes that can still be undone in this workspace, newest first.
function list(workspace) {
  try {
    const { key } = workspaceKey(workspace);
    const dir = path.join(root(), key);
    return fs
      .readdirSync(dir)
      .map((name) => readMeta(path.join(dir, name)))
      .filter((meta) => meta && !meta.restoredAt)
      .sort((a, b) => oldestFirst(b, a));
  } catch {
    return [];
  }
}

// Puts one record back. A file that changed after the edit it is being restored over is left alone: the person's
// own work since then is worth more than an exact rollback.
function restoreRecord(workspace, meta) {
  const dir = path.join(root(), workspaceKey(workspace).key, meta.id);
  try {
    let current;
    try { current = fs.readFileSync(meta.path); }
    catch (error) {
      return { path: meta.path, reason: error.code === 'ENOENT' ? 'it is already gone' : 'its current contents could not be verified' };
    }
    if (meta.created) {
      if (digest(current) !== meta.after) return { path: meta.path, reason: 'it changed after that write, so it was left alone' };
      fs.unlinkSync(meta.path);
      markRestored(dir, meta);
      return { path: meta.path, action: 'deleted' };
    }
    if (digest(current) !== meta.after) return { path: meta.path, reason: 'it changed after that edit, so it was left alone' };
    const before = readBytes(path.join(dir, 'content'));
    if (!before) return { path: meta.path, reason: 'the saved copy is missing' };
    writeInPlace(meta.path, before);
    markRestored(dir, meta);
    return { path: meta.path, action: 'restored' };
  } catch (error) {
    return { path: meta.path, reason: error.message };
  }
}

// Puts back the newest `count` changes.
function restore(workspace, count = 1) {
  const restored = [];
  const skipped = [];
  const wanted = Math.max(1, Math.min(Number(count) || 1, 50));
  for (const meta of list(workspace).slice(0, wanted)) {
    const outcome = restoreRecord(workspace, meta);
    if (outcome.action) restored.push({ path: outcome.path, action: outcome.action });
    else skipped.push({ path: outcome.path, reason: outcome.reason });
  }
  return { restored, skipped };
}

// Puts back one change by its id — what a card's own button asks for. The record has to belong to this workspace,
// so a button in one chat cannot reach into another folder.
function restoreOne(workspace, id) {
  const meta = list(workspace).find((entry) => entry.id === String(id || ''));
  if (!meta) return { restored: [], skipped: [{ path: '', reason: 'there is nothing to put back for that call' }] };
  const outcome = restoreRecord(workspace, meta);
  return outcome.action
    ? { restored: [{ path: outcome.path, action: outcome.action }], skipped: [] }
    : { restored: [], skipped: [{ path: outcome.path, reason: outcome.reason }] };
}

module.exports = { snapshot, list, restore, restoreOne, workspaceKey, root, MAX_RECORDS, MAX_BYTES };
