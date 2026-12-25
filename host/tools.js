// File tools for the model: read, write, edit, glob and grep.
// The host runs each call in a worker thread, so it can stop one that takes too long, such as a
// regular expression that never finishes.
'use strict';

const { isMainThread, parentPort, workerData } = require('worker_threads');
const fs = require('fs');
const os = require('os');
const path = require('path');
const checkpoints = require('./checkpoints.js');

const MAX_OUTPUT_CHARS = 18000;
const MAX_LINE_CHARS = 2000;
const DEFAULT_READ_LINES = 2000;
const MAX_READ_BYTES = 16 * 1024 * 1024; // a whole-file read stops here: the limit guards the host's memory
const MAX_WRITE_BYTES = 12 * 1024 * 1024; // writing is capped too, so one bad call cannot fill the disk
const MAX_SEARCH_FILE_BYTES = 2 * 1024 * 1024;
const MAX_GLOB_RESULTS = 500;
const MAX_GREP_MATCHES = 250;
// A deep tree or network share can stall a synchronous walk for minutes even when nothing matches. Bounding
// visited files and wall time guarantees every glob/grep finishes promptly and reports when a search was partial.
const MAX_WALK_FILES = Number(process.env.DSX_MAX_WALK_FILES) || 50000;
const MAX_WALK_MS = Number(process.env.DSX_MAX_WALK_MS) || 20000;
const BINARY_PROBE_BYTES = 8192;
const SKIPPED_FOLDERS = new Set(['.git', 'node_modules', '.hg', '.svn', '__pycache__', '.venv', 'venv', 'dist', 'build', '.next', '.cache']);
// Searches never open these. Reading one by its exact path goes through approval instead.
const SENSITIVE_FILE = /(^|[\\/])(\.env(\.[^\\/]*)?|\.netrc|\.npmrc|\.pypirc|id_(rsa|dsa|ecdsa|ed25519)|credentials(\.[^\\/]*)?|[^\\/]*\.(pem|key|pfx|p12))$|(^|[\\/])(\.ssh|\.aws|\.gnupg)([\\/]|$)/i;

// Files the model cannot read as text but the chat can: DeepSeek's own upload turns a PDF or an Office document
// into text, and reads the text in an image. `read` does not print these, it attaches them to the next message.
const ATTACHMENT_TYPES = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jfif: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  avif: 'image/avif',
  apng: 'image/apng',
  ico: 'image/x-icon',
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  epub: 'application/epub+zip',
};
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

class ToolError extends Error {}

// The media type of a file `read` attaches instead of printing, or null for anything else.
function attachmentType(file) {
  const extension = path.extname(file).slice(1).toLowerCase();
  return Object.prototype.hasOwnProperty.call(ATTACHMENT_TYPES, extension) ? ATTACHMENT_TYPES[extension] : null;
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// Checks the file and describes it. The host sends the bytes itself once the call has finished.
function attach(file, mime) {
  let stats;
  try {
    stats = fs.statSync(file);
  } catch {
    throw new ToolError(`File not found: ${file}`);
  }
  if (stats.isDirectory()) throw new ToolError(`${file} is a folder. Use glob to list what is inside.`);
  if (stats.size === 0) throw new ToolError(`${file} is empty.`);
  if (stats.size > MAX_ATTACHMENT_BYTES) {
    throw new ToolError(`${file} is too large to attach (${formatSize(stats.size)}). The limit is ${formatSize(MAX_ATTACHMENT_BYTES)}.`);
  }
  const name = path.basename(file);
  return {
    text: `Attached ${name} (${formatSize(stats.size)}, ${mime}) to this message. The chat reads it for you: look at it in the message that carries this result.`,
    attachment: { path: file, name, mime, size: stats.size },
  };
}

function resolvePath(target, cwd) {
  const base = cwd || os.homedir();
  return target ? path.resolve(base, target) : base;
}

function looksBinary(buffer) {
  return buffer.subarray(0, BINARY_PROBE_BYTES).includes(0);
}

function readTextBytes(file) {
  let stats;
  try {
    stats = fs.statSync(file);
  } catch {
    throw new ToolError(`File not found: ${file}`);
  }
  if (stats.isDirectory()) throw new ToolError(`${file} is a folder. Use glob to list what is inside.`);
  if (stats.size > MAX_READ_BYTES) {
    throw new ToolError(`${file} is ${formatSize(stats.size)}; the limit for a whole file is ${formatSize(MAX_READ_BYTES)}. Read a range with offset and limit, or search it with grep.`);
  }
  const buffer = fs.readFileSync(file);
  // The first 8 KiB is all a NUL has to be seen in today, which lets a log with one late NUL through as text.
  if (looksBinary(buffer) || buffer.includes(0)) throw new ToolError(`${file} looks like a binary file.`);
  return buffer;
}

function readText(file) {
  return readTextBytes(file).toString('utf8');
}

function read({ path: target, cwd, offset, limit }) {
  if (!target) throw new ToolError('read needs a path.');
  const file = resolvePath(target, cwd);
  const mime = attachmentType(file);
  if (mime) return attach(file, mime);
  const text = readText(file);
  if (text === '') return `${file} is empty.`;

  const lines = text.split(/\r?\n/);
  if (lines[lines.length - 1] === '') lines.pop();
  const first = Math.max(Number(offset) || 1, 1);
  const count = Math.max(Number(limit) || DEFAULT_READ_LINES, 1);
  // Past the end is an answer, not a failure: a file can shrink between a read and the next one, and a
  // range that runs off the end is truncated rather than refused everywhere else.
  if (first > lines.length) return `${file} has ${lines.length} line${lines.length === 1 ? '' : 's'}: offset ${first} is past the end.`;

  const output = [];
  let chars = 0;
  let line = first;
  for (; line <= lines.length && line < first + count; line += 1) {
    const raw = lines[line - 1];
    const shown = raw.length > MAX_LINE_CHARS ? `${raw.slice(0, MAX_LINE_CHARS)} [line cut]` : raw;
    const row = `${line}\t${shown}`;
    if (chars + row.length > MAX_OUTPUT_CHARS && output.length) break;
    output.push(row);
    chars += row.length + 1;
  }
  const last = line - 1;
  if (first > 1 || last < lines.length) {
    output.push(`[Showing lines ${first}-${last} of ${lines.length}. Use offset to read more.]`);
  }
  return output.join('\n');
}

// The size of a file, or null when it cannot be seen: a file that has gone is not worth failing
// a whole search over.
function sizeOf(file) {
  try {
    return fs.statSync(file).size;
  } catch {
    return null;
  }
}

function readBytes(file) {
  try {
    return fs.readFileSync(file);
  } catch {
    return null;
  }
}

// Replaces the file in one step: the bytes go to a name next to it, which is then moved over the target.
// A crash or a full disk leaves the old file alone instead of half of a new one, and the mode is kept.
// An edit provides the exact bytes it used, including any non-UTF8 sequences.
let lastCheckpoint = null;

function writeOut(file, contents, options = {}) {
  const bytes = Buffer.byteLength(contents);
  if (bytes > MAX_WRITE_BYTES) {
    throw new ToolError(`The body is ${formatSize(bytes)}; the limit is ${formatSize(MAX_WRITE_BYTES)}.`);
  }
  const size = sizeOf(file);
  // What this call is about to replace, read before the rename. `edit` already has the file in hand from its own
  // read, so it passes it in rather than paying for a second one.
  const previous = options.previous !== undefined ? options.previous : size === null ? null : readBytes(file);
  // A file that is there but cannot be read is one this call cannot undo, and a checkpoint that records it as
  // "created" would delete it on undo. Refusing here costs one write; guessing costs the file.
  if (size !== null && previous === null) {
    throw new ToolError(`${file} could not be read before replacing it, so nothing was written.`);
  }
  const temp = `${file}.dsx-${process.pid}-${require('node:crypto').randomUUID()}.tmp`;
  let mode;
  try {
    mode = fs.statSync(file).mode & 0o777;
  } catch {
    mode = undefined;
  }
  try {
    fs.writeFileSync(temp, contents, mode === undefined ? 'utf8' : { encoding: 'utf8', mode });
    if (previous !== null && !readBytes(file)?.equals(previous)) {
      throw new ToolError(`${file} changed or disappeared while the change was prepared. Read it again.`);
    }
    if (previous === null && fs.existsSync(file)) {
      throw new ToolError(`${file} appeared while the write was prepared. Read it again.`);
    }
    fs.renameSync(temp, file);
  } catch (error) {
    try {
      fs.unlinkSync(temp);
    } catch {
      // The temporary file never landed, or something else took it.
    }
    if (error instanceof ToolError) throw error;
    throw new ToolError(`${file} could not be written: ${error.message}`);
  }
  // The write is done; the copy of what it replaced is what makes it undoable. A checkpoint that cannot be saved is
  // dropped silently — losing the undo must never cost the person the write they asked for.
  const record = checkpoints.snapshot({ file, previous, next: Buffer.from(contents, 'utf8'), workspace: options.workspace, reason: options.reason });
  // The card needs the id to offer "put this back". A call runs in its own worker, so one slot is enough.
  lastCheckpoint = record ? record.id : null;
  return bytes;
}

function write({ path: target, cwd, body, workspace }) {
  if (!target) throw new ToolError('write needs a path.');
  const file = resolvePath(target, cwd);
  const existed = fs.existsSync(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const bytes = writeOut(file, body || '', { workspace, reason: 'write' });
  return `${existed ? 'Replaced' : 'Created'} ${file} (${bytes} bytes).`;
}

function parseEdit(body) {
  const match = /<dsx:old\s*>([\s\S]*?)<\/dsx:old\s*>\s*<dsx:new\s*>([\s\S]*?)<\/dsx:new\s*>/.exec(body || '');
  if (!match) throw new ToolError('edit needs <dsx:old> and <dsx:new> blocks.');
  return { oldText: match[1], newText: match[2] };
}

// How many times a block appears, without splitting the whole file into an array just to count it.
function countOccurrences(text, needle) {
  let found = 0;
  let at = text.indexOf(needle);
  while (at !== -1) {
    found += 1;
    at = text.indexOf(needle, at + needle.length);
  }
  return found;
}

// What to say when the old text is not there. "Read the file and copy it exactly" left a model retrying the same
// guess five times in a row — measured 2026-11-27, five failed edits of the same file at 25 ms each. When the first
// line can be found, the lines that follow it are what actually differ, so they are handed over.
function missingTextHint(text, oldText, file) {
  const lines = String(text).split(/\r?\n/);
  const wanted = String(oldText).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const first = wanted[0] || '';
  const exact = first ? lines.findIndex((line) => line.trim() === first) : -1;
  const near = exact >= 0 || first.length < 8 ? -1 : lines.findIndex((line) => line.includes(first.slice(0, 12)));
  const at = exact >= 0 ? exact : near;
  if (at >= 0) {
    const take = Math.min(14, Math.max(6, wanted.length + 3));
    const window = lines.slice(at, at + take).join('\n');
    const where = exact >= 0 ? `its first line is at line ${at + 1}, but the lines after it differ` : `line ${at + 1} is close to its first line`;
    return `The old text was not found in ${file}: ${where}. This is what the file has there:\n${window}\n\nCopy that text exactly, or read the file again before editing.`;
  }
  return `The old text was not found in ${file} (${lines.length} lines). Read the file and copy the exact text.`;
}

function edit({ path: target, cwd, body, replace_all: replaceAll, workspace }) {
  if (!target) throw new ToolError('edit needs a path.');
  const file = resolvePath(target, cwd);
  const previous = readTextBytes(file);
  const text = previous.toString('utf8');
  let { oldText, newText } = parseEdit(body);
  if (oldText === '') throw new ToolError('The old text is empty.');
  if (oldText === newText) throw new ToolError('The old and new text are the same.');

  // Models write \n even when a file uses \r\n. The file's own ending wins, so a block that is already
  // there is not rewritten into a mix of both.
  const crlf = /\r\n/.test(text);
  const toCrlf = (value) => value.replace(/\r?\n/g, '\r\n');
  if (!text.includes(oldText) && crlf) {
    oldText = toCrlf(oldText);
    newText = toCrlf(newText);
  } else if (crlf && /\n/.test(newText) && !/\r\n/.test(newText)) {
    newText = toCrlf(newText);
  }
  const occurrences = countOccurrences(text, oldText);
  if (occurrences === 0) throw new ToolError(missingTextHint(text, oldText, file));
  const all = replaceAll === true || replaceAll === 'true';
  if (occurrences > 1 && !all) {
    throw new ToolError(`The old text appears ${occurrences} times in ${file}. Include more surrounding lines, or set replace_all="true".`);
  }
  writeOut(file, text.split(oldText).join(newText), { previous, workspace, reason: 'edit' });
  return `Edited ${file} (${all ? occurrences : 1} replacement${all && occurrences !== 1 ? 's' : ''}).`;
}

function globToRegExp(pattern) {
  let source = '';
  let braces = 0;
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === '*' && pattern[index + 1] === '*') {
      if (pattern[index + 2] === '/') {
        source += '(?:.*/)?';
        index += 2;
      } else {
        source += '.*';
        index += 1;
      }
    } else if (char === '*') source += '[^/]*';
    else if (char === '?') source += '[^/]';
    else if (char === '{') {
      source += '(?:';
      braces += 1;
    } else if (char === '}' && braces) {
      source += ')';
      braces -= 1;
    } else if (char === ',' && braces) source += '|';
    else source += char.replace(/[.+^$()|[\]\\{}]/g, '\\$&');
  }
  return new RegExp(`^${source}$`, process.platform === 'win32' ? 'i' : '');
}

// Visits every file below root, without following links or entering skipped and sensitive folders.
// Stops when maxFiles have been visited or maxMs have elapsed, reporting why so callers can tell the model
// the search was partial.
function walk(root, visit, { maxFiles = MAX_WALK_FILES, maxMs = MAX_WALK_MS, now = Date.now } = {}) {
  const start = now();
  let visited = 0;
  const pending = [root];
  while (pending.length) {
    if (now() - start >= maxMs) return { truncated: 'time' };
    const folder = pending.pop();
    let entries;
    try {
      entries = fs.readdirSync(folder, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(folder, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!SKIPPED_FOLDERS.has(entry.name) && !SENSITIVE_FILE.test(full)) pending.push(full);
      } else if (entry.isFile()) {
        if (visited >= maxFiles) return { truncated: 'files' };
        if (now() - start >= maxMs) return { truncated: 'time' };
        visited += 1;
        if (visit(full) === false) return { truncated: false };
      }
    }
  }
  return { truncated: false };
}

function walkNotice(status) {
  if (!status || !status.truncated) return null;
  if (status.truncated === 'files') {
    return `[Stopped after visiting ${MAX_WALK_FILES} files. Use a narrower path or pattern.]`;
  }
  return `[Stopped after ${Math.round(MAX_WALK_MS / 1000)} s of searching. Use a narrower path or pattern.]`;
}

function relativePosix(root, file) {
  return path.relative(root, file).split(path.sep).join('/');
}

function glob({ path: target, cwd, body, pattern: patternAttribute }) {
  // The prompt puts the expression in the body. A model that writes it as an attribute has still said what it wants,
  // and losing a whole turn to "grep needs a regular expression" teaches it nothing.
  const pattern = (body || patternAttribute || '').trim();
  if (!pattern) throw new ToolError('glob needs a pattern. Write the pattern in the tag body, as in <dsx:glob >**/*.cs</dsx:glob>.');
  const root = resolvePath(target, cwd);
  if (!fs.existsSync(root)) throw new ToolError(`Folder not found: ${root}`);
  const matcher = globToRegExp(pattern);
  const found = [];
  let more = false;
  const status = walk(root, (file) => {
    if (SENSITIVE_FILE.test(file) || !matcher.test(relativePosix(root, file))) return true;
    if (found.length >= MAX_GLOB_RESULTS) {
      more = true;
      return false;
    }
    found.push(file);
    return true;
  });
  const notice = walkNotice(status);
  if (!found.length) {
    const empty = `No files match ${pattern} in ${root}.`;
    return notice ? `${empty}\n${notice}` : empty;
  }
  const times = new Map(found.map((file) => [file, fs.statSync(file).mtimeMs]));
  found.sort((a, b) => times.get(b) - times.get(a));
  const lines = [`Files in ${root}, newest first:`, ...found.map((file) => relativePosix(root, file))];
  if (more) lines.push(`[Stopped at ${MAX_GLOB_RESULTS} files. Use a narrower pattern.]`);
  if (notice) lines.push(notice);
  return lines.join('\n');
}

function grep({ path: target, cwd, body, pattern: patternAttribute, glob: fileFilter, ignore_case: ignoreCase, context }) {
  // The prompt puts the expression in the body. A model that writes it as an attribute has still said what it
  // wants, and losing a whole turn to "grep needs a regular expression" teaches it nothing.
  const pattern = (body || patternAttribute || '').trim();
  if (!pattern) throw new ToolError('grep needs a regular expression.');
  let matcher;
  try {
    matcher = new RegExp(pattern, ignoreCase === true || ignoreCase === 'true' ? 'i' : '');
  } catch (error) {
    throw new ToolError(`Invalid regular expression: ${error.message}`);
  }
  const root = resolvePath(target, cwd);
  if (!fs.existsSync(root)) throw new ToolError(`Path not found: ${root}`);
  const nameMatcher = fileFilter ? globToRegExp(fileFilter.includes('/') ? fileFilter : `**/${fileFilter}`) : null;
  const around = Math.min(Math.max(Number(context) || 0, 0), 10);
  const output = [];
  let matches = 0;
  let chars = 0;
  let cut = false;

  const searchFile = (file, label) => {
    const stats = fs.statSync(file);
    if (stats.size > MAX_SEARCH_FILE_BYTES) return true;
    const buffer = fs.readFileSync(file);
    if (looksBinary(buffer)) return true;
    const lines = buffer.toString('utf8').split(/\r?\n/);
    let printedUpTo = -1;
    for (let index = 0; index < lines.length; index += 1) {
      if (!matcher.test(lines[index])) continue;
      matches += 1;
      for (let row = Math.max(index - around, printedUpTo + 1); row <= Math.min(index + around, lines.length - 1); row += 1) {
        const text = `${label}:${row + 1}:${lines[row].slice(0, MAX_LINE_CHARS)}`;
        output.push(text);
        chars += text.length + 1;
        printedUpTo = row;
      }
      if (matches >= MAX_GREP_MATCHES || chars >= MAX_OUTPUT_CHARS) {
        cut = true;
        return false;
      }
    }
    return true;
  };

  let status = { truncated: false };
  if (fs.statSync(root).isFile()) {
    searchFile(root, path.basename(root));
  } else {
    status = walk(root, (file) => {
      if (SENSITIVE_FILE.test(file)) return true;
      const relative = relativePosix(root, file);
      if (nameMatcher && !nameMatcher.test(relative)) return true;
      return searchFile(file, relative);
    });
  }
  const notice = walkNotice(status);
  if (!matches) {
    const empty = `No matches for ${pattern} in ${root}.`;
    return notice ? `${empty}\n${notice}` : empty;
  }
  if (cut) output.push('[Stopped early. Use a narrower search.]');
  if (notice) output.push(notice);
  return output.join('\n');
}

const TOOLS = { read, write, edit, glob, grep };

// What each tool needs, and the tag to write when it is not there. One table instead of a `throw` per tool: a call
// that left a field out is guessing at the syntax, so the answer names the field and shows the shape. `glob` used to
// reach an identifier that was never destructured and answer `patternAttribute is not defined` — a machine fault
// the model could do nothing with, for a pattern it had simply left out.
const SPECS = {
  read: {
    required: ['path'],
    text: ['path', 'cwd'],
    counts: ['offset', 'limit'],
    shape: '<dsx:read path="src/app.cs" offset="1" limit="200" ></dsx:read>',
  },
  write: {
    required: ['path'],
    text: ['path', 'cwd'],
    shape: '<dsx:write path="src/new.cs" >…the whole file…</dsx:write>',
  },
  edit: {
    required: ['path'],
    text: ['path', 'cwd'],
    flags: ['replace_all'],
    shape: '<dsx:edit path="src/app.cs" ><dsx:old >…</dsx:old><dsx:new >…</dsx:new></dsx:edit>',
  },
  glob: {
    required: ['pattern'],
    text: ['pattern', 'path', 'cwd'],
    shape: '<dsx:glob >**/*.cs</dsx:glob>',
  },
  grep: {
    required: ['pattern'],
    text: ['pattern', 'path', 'cwd', 'glob'],
    flags: ['ignore_case'],
    counts: ['context'],
    shape: '<dsx:grep >FindDuplicateGroups</dsx:grep>',
  },
};

const TRUE_WORDS = new Set(['true', '1', 'yes', 'on']);
const FALSE_WORDS = new Set(['false', '0', 'no', 'off']);

function present(value) {
  return !(value === undefined || value === null || (typeof value === 'string' && value.trim() === ''));
}

// The body is where the model writes the expression for glob and grep, and the only place it can put a read target
// if it forgot the attribute. Both are unambiguous, so they are filled in before the shape is checked.
function normalizeRequest(request) {
  const value = { ...(request || {}) };
  const body = typeof value.body === 'string' ? value.body.trim() : '';
  if (!body) return value;
  if ((value.tool === 'glob' || value.tool === 'grep') && !present(value.pattern)) value.pattern = body;
  if (value.tool === 'read' && !present(value.path)) value.path = body;
  return value;
}

// The reason a call may not run, in words the model can act on, or null when it may.
function requestProblem(request) {
  const spec = SPECS[request && request.tool];
  if (!spec) return null;
  const tool = request.tool;
  const missing = spec.required.filter((key) => !present(request[key]));
  if (missing.length) {
    const fields = missing.map((key) => `\`${key}\``).join(' and ');
    return `${tool} needs ${fields}. Write it as ${spec.shape}`;
  }
  for (const key of spec.counts || []) {
    if (!present(request[key])) continue;
    const number = Number(request[key]);
    if (!Number.isFinite(number) || number < 0) {
      return `${tool} got ${key}="${request[key]}"; ${key} must be a whole number, 0 or more.`;
    }
  }
  for (const key of spec.flags || []) {
    if (!present(request[key])) continue;
    const word = String(request[key]).trim().toLowerCase();
    if (!TRUE_WORDS.has(word) && !FALSE_WORDS.has(word)) {
      return `${tool} got ${key}="${request[key]}"; write ${key}="true" or leave it out.`;
    }
  }
  return null;
}

function runTool(request) {
  const tool = TOOLS[request && request.tool];
  const normalized = normalizeRequest(request);
  const problem = requestProblem(normalized);
  // A call that does not have the shape is answered, not thrown: the worker must stay alive so the next call in the
  // same batch still runs, and the model must be told what to write instead.
  if (problem) return { status: 'failed', code: 1, output: problem };
  try {
    if (!tool) throw new ToolError(`Unknown tool: ${request && request.tool}`);
    lastCheckpoint = null;
    const value = tool(normalized);
    const checkpoint = lastCheckpoint || undefined;
    // `read` answers with an object when the file is attached rather than printed.
    if (typeof value === 'string') return { status: 'ok', code: 0, output: value, ...(checkpoint ? { checkpoint } : {}) };
    return { status: 'ok', code: 0, output: value.text, attachment: value.attachment, ...(checkpoint ? { checkpoint } : {}) };
  } catch (error) {
    if (error instanceof ToolError || error.code) return { status: 'failed', code: 1, output: error.message };
    // Anything else is a fault in this client, not in the call. Letting it escape killed the worker, and the call
    // came back as a spawn failure carrying an internal message — which reads to the model as its own mistake.
    return {
      status: 'failed',
      code: 1,
      output: `${normalized.tool} could not run: ${error && error.message ? error.message : 'unknown error'}. That is a fault in the client, not in the call; the same call may work again.`,
    };
  }
}

if (!isMainThread) parentPort.postMessage(runTool(workerData));

module.exports = { runTool, globToRegExp, walk, MAX_WALK_FILES, MAX_WALK_MS, SENSITIVE_FILE, attachmentType, MAX_ATTACHMENT_BYTES };
