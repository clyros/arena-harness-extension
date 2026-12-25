#!/usr/bin/env node
// Native messaging host: runs shell commands on behalf of the extension.
// Framing: each message is a UTF-8 JSON payload prefixed by a 32-bit little-endian length.
'use strict';

const { execFile, spawn, spawnSync } = require('child_process');
const { StringDecoder } = require('string_decoder');
const { Worker } = require('worker_threads');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { readInstructions } = require('./instructions.js');
const { rewriteInlineScript } = require('./inline-script.js');
const { readMcpConfig, configPaths, ensureOwnMcpFile } = require('./mcp-config.js');
const { createMcpManager } = require('./mcp.js');
const checkpoints = require('./checkpoints.js');
const { checkCommand } = require('./shell-guard.js');

const VERSION = installedVersion();
const DEFAULT_TIMEOUT_MS = 120_000;
// The floor matters as much as the ceiling: a negative wait would kill the command before it started.
const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 600_000;
const MAX_CHUNK_CHARS = 64 * 1024; // Chrome caps host-to-browser messages at 1 MB.
// The cap for one finished message, fields and all: the text is chunked, but what travels beside it is not.
const MAX_MESSAGE_BYTES = 768 * 1024;
const MAX_ATTACHMENT_PIECE_CHARS = 512 * 1024;
const MAX_STREAMED_CHARS = 5 * 1024 * 1024;
const FLUSH_INTERVAL_MS = 50;
// Output a background job keeps for the next poll, so a noisy server cannot grow without bound.
const MAX_JOB_BUFFER_CHARS = 512 * 1024;
const MAX_JOBS = 32;
const MAX_POLL_WAIT_MS = 60_000;
// The longest a bounded background start will hold its answer. A page's reply window is the usual reason to ask, and
// the widest of those is a few minutes; anything past this is a command that should be polled, not waited on.
const MAX_BOUNDED_WAIT_MS = 15 * 60_000;
// A finished job stays readable for a while, so a poll can still fetch its last output.
const JOB_RETENTION_MS = 60_000;
const ANSI_PATTERN = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g;

const IS_WINDOWS = process.platform === 'win32';
const running = new Map();
// Background jobs survive their starting call: they stay here, addressed by a short job id,
// until the model kills them or the browser goes away.
const jobsById = new Map();
let jobCounter = 0;
const {createRunJournal}=require('./run-journal.js');
const {createReliableExecution}=require('./reliable-execution.js');
const runJournal=createRunJournal({root:process.env.DSX_RUN_JOURNAL_DIR || path.join(os.homedir(),'.dsx','runs-v1')});
const reliableExecution=createReliableExecution({journal:runJournal,send:sendDirect,normalize(request){
 const {id,type,reliability,cwd,workspace,...payload}=request; return {...payload,tool:request.tool || 'shell',command:request.command || '',body:request.body || '',shell:request.shell || defaultShell(),cwd:IS_WINDOWS?path.resolve(resolveWorkdir(request.cwd,request.workspace)).toLowerCase():path.resolve(resolveWorkdir(request.cwd,request.workspace)),timeoutMs:timeoutFor(request.timeoutMs),background:Boolean(request.background),server:request.server || '',mcpTool:request.mcpTool || ''};
}});

function send(message) {
  sendDirect(reliableExecution.capture(message));
}

// Rejections and journal replays are not output from an executing process.
function sendDirect(message) {
  // Measure the encoded JSON, including escaping. Keep small buffered replies compatible with older clients.
  if (message.type === 'exit' && message.output && Buffer.byteLength(JSON.stringify(message)) > MAX_MESSAGE_BYTES) {
    const { output, ...exit } = message;
    for (let i = 0; i < output.length; i += MAX_CHUNK_CHARS) {
      sendDirect({ type: 'output', id: message.id, data: output.slice(i, i + MAX_CHUNK_CHARS) });
    }
    return sendDirect(exit);
  }
  const payload = Buffer.from(JSON.stringify(message), 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(payload.length, 0);
  process.stdout.write(Buffer.concat([header, payload]));
}

function isOnPath(binary) {
  const probe = IS_WINDOWS ? spawnSync('where', [binary], { windowsHide: true }) : spawnSync('which', [binary]);
  return probe.status === 0;
}

function availableShells() {
  const candidates = IS_WINDOWS ? ['powershell', 'pwsh', 'cmd', 'bash'] : ['bash', 'zsh', 'sh', 'pwsh'];
  return candidates.filter((shell) => (shell === 'cmd' ? IS_WINDOWS : isOnPath(shell)));
}

// The version of the tree this host was installed from, so `hello` reports something true instead of the
// constant the first release left behind. '0.0.0' means the manifests are not readable from here.
function installedVersion() {
  for (const file of [path.join(__dirname, '..', 'package.json'), path.join(__dirname, '..', 'extension', 'manifest.json')]) {
    try {
      const version = JSON.parse(fs.readFileSync(file, 'utf8')).version;
      if (typeof version === 'string' && version) return version;
    } catch {
      // A packaged install may carry host/ alone; the next candidate, or the placeholder, answers.
    }
  }
  return '0.0.0';
}

// One sane wait whatever the model asked for. A missing or unreadable value means the default, not a
// negative number, which setTimeout would honour by killing the command at once.
function timeoutFor(value) {
  const asked = Number(value);
  const wanted = Number.isFinite(asked) && asked > 0 ? asked : DEFAULT_TIMEOUT_MS;
  return Math.min(Math.max(wanted, MIN_TIMEOUT_MS), MAX_TIMEOUT_MS);
}

// The version of the extension files next to this host, which is not always the version the browser
// has loaded: right after an update the files are new and the browser still runs the old ones.
function extensionVersion() {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'extension', 'manifest.json'), 'utf8'));
    return typeof manifest.version === 'string' ? manifest.version : null;
  } catch {
    return null;
  }
}

// The user's own folder, which holds their AGENTS.md and CLAUDE.md for every folder. DSX_USER_DIR moves it,
// for the tests.
const USER_DIR = process.env.DSX_USER_DIR || path.join(os.homedir(), '.dsx');

// The browser caps one message from the host at 1 MB, so a long text travels in pieces of MAX_CHUNK_CHARS,
// numbered, and the extension joins them again.
// Sends `text` as numbered pieces of `reply`, which the extension joins again. Pieces start at the character
// limit and are only cut smaller when the finished message would break the browser's cap: the fields travelling
// beside the text (a config file list, say) share that 1 MB and are not chunked.
function sendInPieces(reply, text) {
  const pieces = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + MAX_CHUNK_CHARS);
    while (end > start + 1 && pieceTooBig(reply, text.slice(start, end))) {
      end = start + 1 + Math.floor((end - start - 1) / 2);
    }
    pieces.push(text.slice(start, end));
    start = end;
  }
  if (!pieces.length) pieces.push('');
  const parts = pieces.length;
  pieces.forEach((piece, part) => send({ ...reply, text: piece, part, parts }));
}

function pieceTooBig(reply, text) {
  try {
    return Buffer.byteLength(JSON.stringify({ ...reply, text, part: 0, parts: 0 }), 'utf8') > MAX_MESSAGE_BYTES;
  } catch {
    return false;
  }
}

// AGENTS.md and CLAUDE.md for the working folder `cwd` (the home folder when there is none): the
// user's own, and those in the folder and above it. The answer says which files it used.
// A file the user attached in the chat never reaches this computer: the site keeps it. The page hands us the bytes,
// and they are written here so the tools have a real path to read. One folder, cleaned by the operating system.
function saveAttachment({ id, name, data }) {
  try {
    const folder = path.join(os.tmpdir(), 'dsx-attachments');
    fs.mkdirSync(folder, { recursive: true });
    // Only the last part of the name, so a crafted one cannot climb out of the folder.
    const safe = String(name || 'attachment').replace(/[\\/:*?"<>|]/g, '_').replace(/^\.+/, '') || 'attachment';
    let target = path.join(folder, safe);
    let counter = 1;
    while (fs.existsSync(target)) {
      const dot = safe.lastIndexOf('.');
      const stem = dot > 0 ? safe.slice(0, dot) : safe;
      const ext = dot > 0 ? safe.slice(dot) : '';
      target = path.join(folder, `${stem}-${counter}${ext}`);
      counter += 1;
    }
    fs.writeFileSync(target, Buffer.from(String(data || ''), 'base64'));
    send({ type: 'attachment-saved', id, name: safe, path: target, size: fs.statSync(target).size });
  } catch (error) {
    send({ type: 'attachment-saved', id, name: String(name || ''), path: null, error: error.message });
  }
}

function readInstructionFiles({ id, cwd }) {
  const folder = cwd && fs.existsSync(cwd) ? cwd : os.homedir();
  const found = readInstructions({ cwd: folder, userDir: USER_DIR });
  sendInPieces({ type: 'instructions', id, files: found.files, userDir: USER_DIR }, found.text);
}

function defaultShell() {
  if (IS_WINDOWS) return 'powershell';
  const fromEnv = (process.env.SHELL || '').split('/').pop();
  return ['bash', 'zsh', 'sh'].includes(fromEnv) ? fromEnv : 'sh';
}

// Returns the spawn arguments for a command in the requested shell, forcing UTF-8 output on Windows.
function buildInvocation(shell, command) {
  switch (shell) {
    case 'powershell':
    case 'pwsh': {
      const prelude =
        "$ProgressPreference='SilentlyContinue';" +
        // pwsh 7.3+ fixes the native-argument quoting itself once this is set; on Windows PowerShell 5.1 it is an
        // ordinary variable with no effect, and host/inline-script.js carries that case instead.
        "$PSNativeCommandArgumentPassing='Standard';" +
        '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);' +
        '$OutputEncoding=[Text.UTF8Encoding]::new($false);';
      // The encoded form avoids every quoting problem between Node and PowerShell.
      const encoded = Buffer.from(`${prelude}\n${command}`, 'utf16le').toString('base64');
      const policy = IS_WINDOWS ? ['-ExecutionPolicy', 'Bypass'] : [];
      return {
        file: shell === 'pwsh' ? 'pwsh' : 'powershell.exe',
        args: ['-NoLogo', '-NoProfile', '-NonInteractive', ...policy, '-EncodedCommand', encoded],
      };
    }
    case 'cmd':
      return {
        file: 'cmd.exe',
        args: ['/d', '/s', '/c', `"chcp 65001>nul & ${command}"`],
        windowsVerbatimArguments: true,
      };
    case 'bash':
    case 'zsh':
    case 'sh':
      return { file: shell, args: ['-c', command] };
    default:
      return null;
  }
}

function killTree(child, { sync = false } = {}) {
  if (!child || !child.pid) return;
  if (IS_WINDOWS) {
    if (sync) {
      // The host is leaving: the asynchronous form below would be cut short by process.exit, and the
      // process tree it was meant to end would outlive us.
      try {
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 5_000 });
      } catch {
        // Nothing to report from a kill on the way out.
      }
      return;
    }
    // Asynchronous on purpose. taskkill is the one call here that can take seconds — a process tree with many
    // children, or one that will not die — and running it synchronously froze the host: it stopped reading stdin
    // while it waited, so every command sent after it was never read, and its card hung with nothing running. The
    // host stays answerable now; the child's own `close` still reports the exit when it lands.
    execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
    return;
  }
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    child.kill('SIGKILL');
  }
}

// `sink` receives the text: a foreground call streams it to the tab, a background job keeps it.
function createOutputPump(id, sink = (data) => send({ type: 'output', id, data })) {
  const decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') };
  let pending = '';
  let total = 0;
  let truncated = false;
  let timer = null;

  function flush() {
    timer = null;
    while (pending) {
      sink(pending.slice(0, MAX_CHUNK_CHARS));
      pending = pending.slice(MAX_CHUNK_CHARS);
    }
  }

  function push(stream, chunk) {
    const text = decoders[stream].write(chunk).replace(ANSI_PATTERN, '').replace(/\r\n/g, '\n');
    if (!text) return;
    if (total >= MAX_STREAMED_CHARS) {
      truncated = true;
      return;
    }
    total += text.length;
    pending += text;
    if (!timer) timer = setTimeout(flush, FLUSH_INTERVAL_MS);
  }

  return {
    push,
    finish() {
      if (timer) clearTimeout(timer);
      flush();
      return truncated;
    },
  };
}

// Spawns the command into `job` and calls `onExit` exactly once, whatever happens to it.
// The caller sets job.stopReason to end it early, and may rely on job.child once onStarted runs.
function spawnCommand({ job, command, shell, cwd, onOutput, onStarted, onExit }) {
  const shellName = shell || defaultShell();
  // Windows PowerShell 5.1 destroys the quotes in an argument it hands to a native program, so an inline script
  // (`python -c '…'`) arrives with every `"` missing. The code moves to a temp file instead; the payload itself is
  // untouched. See host/inline-script.js for the measurements. `null` means "run it exactly as written".
  const inline = rewriteInlineScript(shellName, command);
  const invocation = buildInvocation(shellName, inline ? inline.command : command);
  const workdir = cwd || os.homedir();

  if (!invocation) {
    if (inline) inline.cleanup();
    onExit({ status: 'spawn_error', code: null, error: `Unsupported shell: ${shellName}` });
    return null;
  }
  if (!fs.existsSync(workdir)) {
    if (inline) inline.cleanup();
    onExit({ status: 'spawn_error', code: null, error: `Working directory not found: ${workdir}` });
    return null;
  }

  const child = spawn(invocation.file, invocation.args, {
    cwd: workdir,
    env: { ...process.env, NO_COLOR: '1', TERM: 'dumb' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    windowsVerbatimArguments: Boolean(invocation.windowsVerbatimArguments),
    detached: !IS_WINDOWS,
  });

  const pump = createOutputPump(null, onOutput);
  job.child = child;
  onStarted({ pid: child.pid, shell: shellName, cwd: workdir });
  child.stdout.on('data', (chunk) => pump.push('stdout', chunk));
  child.stderr.on('data', (chunk) => pump.push('stderr', chunk));

  let finished = false;
  const finish = (fields) => {
    if (finished) return;
    finished = true;
    // The script file lives only as long as the process that runs it. A background job keeps it until it exits.
    if (inline) inline.cleanup();
    onExit({ truncated: pump.finish(), ...fields });
  };
  child.on('error', (error) => finish({ status: 'spawn_error', code: null, error: error.message }));
  child.on('close', (code) => finish({ status: job.stopReason || (code === 0 ? 'ok' : 'failed'), code }));

  return true;
}

// A command runs in the folder the user chose, unless its tag names another one. A tag that names a relative folder
// means one inside the workspace — the model writes `cwd="yt-adblock"`, not `cwd="C:\..."`, and resolving that against
// whatever directory the host process was started in made it fail with "Working directory not found" or, worse, run
// somewhere unrelated. Measured 2026-11-26: `<dsx:shell cwd="F:\Project\extension\yt-adblock">` was the first form
// the model wrote on its own.
function resolveWorkdir(cwd, workspace) {
  const base = String(cwd || '').trim();
  if (!base) return workspace || os.homedir();
  if (path.isAbsolute(base)) return base;
  return path.resolve(workspace || os.homedir(), base);
}

function exec({ id, command, shell, cwd, workspace, timeoutMs, background, waitMs }) {
  if (typeof id !== 'string' || typeof command !== 'string' || !command.trim()) {
    send({ type: 'exit', id, status: 'spawn_error', code: null, durationMs: 0, error: 'Invalid exec request.' });
    return;
  }
  if (running.has(id)) return;
  if (process.env.DSX_SHELL_GUARD !== 'off') {
    const blocked = checkCommand(command);
    if (blocked) {
      send({
        type: 'exit',
        id,
        status: 'spawn_error',
        code: null,
        durationMs: 0,
        error: `Blocked by the harness safety guard (${blocked.rule}): ${blocked.reason} Run it yourself in a terminal if you really mean it.`,
      });
      return;
    }
  }
  const workdir = resolveWorkdir(cwd, workspace);
  if (background) return execBackground({ id, command, shell, cwd: workdir, waitMs });

  const startedAt = Date.now();
  const job = { child: null, stopReason: null };
  const limit = timeoutFor(timeoutMs);
  const timeout = setTimeout(() => {
    job.stopReason = 'timeout';
    if (job.child) killTree(job.child);
  }, limit);

  spawnCommand({
    job,
    command,
    shell,
    cwd: workdir,
    onOutput: (data) => send({ type: 'output', id, data }),
    onStarted: (started) => {
      send({ type: 'started', id, ...started });
      running.set(id, job);
    },
    onExit: ({ truncated, ...fields }) => {
      clearTimeout(timeout);
      running.delete(id);
      send({ type: 'exit', id, durationMs: Date.now() - startedAt, truncated, ...fields });
    },
  });
}

// A background job answers at once with its job id and keeps running: its output is buffered
// until the model polls for it. No timeout applies, so a dev server can stay up.
//
// `waitMs` is for the caller that cannot wait forever: a page whose reply window is shorter than the command it asked
// for. The job still starts as a background job, but the answer is held until it ends or the wait is up. Ending inside
// the wait answers like a foreground call, so a command that is merely slow looks like any other; ending after it
// answers with the job id, which is what tells the model to poll instead of running the same command again.
function execBackground({ id, command, shell, cwd, waitMs }) {
  const completed = [...jobsById.values()].filter(job => job.done);
  if (jobsById.size - completed.length >= MAX_JOBS) {
    send({ type: 'exit', id, status: 'spawn_error', code: null, durationMs: 0, error: `Too many background jobs (${MAX_JOBS}). Stop one with <dsx:kill> first.` });
    return;
  }

  // Keep a separate bounded history for polls after exit.
  for (const old of completed.slice(0, Math.max(0, completed.length - MAX_JOBS + 1))) jobsById.delete(old.id);
  jobCounter += 1;
  const jobId = `job-${jobCounter}`;
  const startedAt = Date.now();
  const job = { id: jobId, command, buffer: '', truncated: false, status: 'running', code: null, done: false, startedAt, child: null, waiters: [] };

  function notify() {
    const waiters = job.waiters;
    job.waiters = [];
    for (const waiter of waiters) waiter();
  }

  const wait = Math.min(Math.max(Number(waitMs) || 0, 0), MAX_BOUNDED_WAIT_MS);
  let launchReported = false;
  let timer;
  function reportLaunch() {
    launchReported = true;
    send({ type: 'exit', id, status: 'ok', code: 0, durationMs: Date.now() - startedAt, job: jobId, started: true, output: '' });
  }

  const spawned = spawnCommand({
    job,
    command,
    shell,
    cwd,
    onOutput: (data) => {
      job.buffer += data;
      reliableExecution.backgroundOutput(id,data);
      if (job.buffer.length > MAX_JOB_BUFFER_CHARS) {
        job.buffer = job.buffer.slice(-MAX_JOB_BUFFER_CHARS);
        job.truncated = true;
      }
      notify();
    },
    onStarted: ({ pid, shell: shellName, cwd }) => {
      job.pid = pid;
      job.cwd = cwd;
      job.shell = shellName;
      if (wait > 0) send({ type: 'started', id, pid, shell: shellName, cwd });
    },
    onExit: ({ truncated, ...fields }) => {
      // A job killed from a card has already been answered as stopped: the child's own late exit
      // must not rewrite that into a plain failure.
      if (!job.done) {
        job.status = fields.status;
        job.code = fields.code ?? null;
        job.error = fields.error;
        job.done = true;
        job.durationMs = Date.now() - startedAt;
      }
      job.truncated = job.truncated || Boolean(truncated);
      running.delete(id);
      // This also handles synchronous failures before spawnCommand returns.
      if (!launchReported) {
        clearTimeout(timer);
        jobsById.delete(jobId);
        send({ type: 'exit', id, status: job.status, code: job.code, durationMs: job.durationMs,
          truncated: job.truncated, ...(job.error ? { error: job.error } : {}), output: job.buffer });
        return;
      }
      reliableExecution.completeBackground(id,{...fields,status:job.status,code:job.code,truncated:job.truncated,jobId});
      // The job stays addressable for a while, so a poll can still read its last output.
      const cleanup = setTimeout(() => jobsById.delete(jobId), JOB_RETENTION_MS);
      cleanup.unref();
      notify();
    },
  });

  if (!spawned) return; // spawnCommand already reported the error
  running.set(id, job);
  jobsById.set(jobId, job);

  if (wait > 0) timer = setTimeout(reportLaunch, wait).unref();
  else reportLaunch();
}

// Reports what a background job printed since the last poll. When it has printed nothing yet and
// is still running, waits up to waitMs so the model can follow a server as it starts. A poll that
// gives back output also ends that job's turn, and the next poll starts from there.
function poll({ id, job: jobId, waitMs }) {
  const job = jobsById.get(jobId);
  if (!job) {
    send({ type: 'exit', id, status: 'spawn_error', code: null, durationMs: 0, job: jobId, error: `No background job ${jobId}. It may have ended already.` });
    return;
  }

  const wait = Math.min(Math.max(Number(waitMs) || 0, 0), MAX_POLL_WAIT_MS);
  const reply = () => {
    const output = job.buffer;
    job.buffer = '';
    const running = !job.done;
    send({
      type: 'exit',
      id,
      status: running ? 'running' : job.status,
      code: job.code,
      durationMs: running ? Date.now() - job.startedAt : job.durationMs,
      job: job.id,
      running,
      truncated: job.truncated,
      output,
    });
    };

  if (job.buffer || job.done || wait === 0) {
    reply();
    return;
  }
  const timer = setTimeout(() => {
    job.waiters = job.waiters.filter((waiter) => waiter !== check);
    reply();
  }, wait);
  function check() {
    clearTimeout(timer);
    reply();
  }
  job.waiters.push(check);
}

function killJob({ id, job: jobId }) {
  const job = jobsById.get(jobId);
  if (!job) {
    if (id) send({ type: 'exit', id, status: 'spawn_error', code: null, durationMs: 0, job: jobId, error: `No background job ${jobId}.` });
    return;
  }
  if (job.child) killTree(job.child);
  const output = job.buffer;
  job.buffer = '';
  // The job is over even though the child has not reported its own exit: say so now, and wake a
  // poll that is already waiting, rather than leaving it to time out and call the job running.
  job.done = true;
  job.status = 'stopped';
  if (job.durationMs === undefined) job.durationMs = Date.now() - job.startedAt;
  const waiters = job.waiters;
  job.waiters = [];
  jobsById.delete(job.id);
  for (const waiter of waiters) waiter();
  // Stopped from a card, there is no call waiting for its result.
  if (id) send({ type: 'exit', id, status: 'stopped', code: job.code, durationMs: Date.now() - job.startedAt, job: job.id, output });
}

// The command that shows this platform's native folder dialog and prints the chosen path.
function folderDialogCommand(start) {
  const title = 'Choose working directory';
  if (IS_WINDOWS) {
    const script = path.join(__dirname, 'pick-folder.ps1');
    return {
      file: 'powershell.exe',
      args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File', script, '-Start', start, '-Title', title],
    };
  }
  if (process.platform === 'darwin') {
    return { file: 'osascript', args: ['-e', `POSIX path of (choose folder with prompt "${title}")`] };
  }
  return { file: 'zenity', args: ['--file-selection', '--directory', `--title=${title}`, `--filename=${start}/`] };
}

function pickFolder({ id, start }) {
  if (running.has(id)) return;
  const { file, args } = folderDialogCommand(start && fs.existsSync(start) ? start : os.homedir());
  const child = spawn(file, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  running.set(id, { child, stopReason: null });

  let output = '';
  let errors = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { errors += chunk; });

  let finished = false;
  const finish = (fields) => {
    if (finished) return;
    finished = true;
    running.delete(id);
    send({ type: 'folder-picked', id, path: null, error: null, ...fields });
  };
  child.on('error', (error) => finish({ error: error.message }));
  child.on('close', (code) => {
    const picked = output.trim();
    if (picked) finish({ path: picked });
    // Cancelling exits non-zero on macOS and Linux and prints nothing useful, so only Windows reports errors here.
    else finish({ error: IS_WINDOWS && code !== 0 ? errors.trim() || `The folder dialog exited with code ${code}.` : null });
  });
}

// Sends a file the model asked to read as numbered pieces of base64, which the extension joins again. A piece
// stays under the 1 MB the browser allows for one message, with room for the rest of the message.
async function sendAttachment(id, { path: file, name, mime, size }) {
  const data = (await fs.promises.readFile(file)).toString('base64');
  const parts = Math.max(1, Math.ceil(data.length / MAX_ATTACHMENT_PIECE_CHARS));
  for (let part = 0; part < parts; part += 1) {
    send({ type: 'attachment', id, name, mime, size, part, parts, data: data.slice(part * MAX_ATTACHMENT_PIECE_CHARS, (part + 1) * MAX_ATTACHMENT_PIECE_CHARS) });
    // Lets the pipe drain, so a large file does not sit in memory twice.
    if (part % 8 === 7) await new Promise((resolve) => setImmediate(resolve));
  }
}

// Only one worker may replace a particular file at once. Release on worker exit, including termination.
const fileWriters = new Set();
function runFileTool(request) {
  const { id, timeoutMs } = request;
  if (running.has(id)) return;
  const writing = (request.tool === 'write' || request.tool === 'edit') && typeof request.path === 'string';
  const target = writing && path.resolve(request.cwd, request.path);
  const key = target && (IS_WINDOWS ? target.toLowerCase() : target);
  if (key && fileWriters.has(key)) {
    send({ type: 'exit', id, status: 'failed', code: 1, durationMs: 0, error: 'Another write is in progress. Read the file again.' });
    return;
  }
  const startedAt = Date.now();
  const worker = new Worker(path.join(__dirname, 'tools.js'), { workerData: request });
  if (key) fileWriters.add(key);
  const job = { worker, stopReason: null };
  running.set(id, job);
  send({ type: 'started', id, cwd: request.cwd || os.homedir() });

  const timeout = setTimeout(() => {
    job.stopReason = 'timeout';
    worker.terminate();
  }, timeoutFor(timeoutMs));

  let finished = false;
  const finish = (fields) => {
    if (finished) return;
    finished = true;
    if (key) fileWriters.delete(key);
    clearTimeout(timeout);
    running.delete(id);
    send({ type: 'exit', id, durationMs: Date.now() - startedAt, ...fields });
  };
  worker.on('message', (reply) => {
    // A reply that is not the shape this code expects must fail its own call rather than the host.
    const status = reply && typeof reply.status === 'string' ? reply.status : 'spawn_error';
    const code = reply && reply.code !== undefined ? reply.code : null;
    const output = reply && typeof reply.output === 'string' ? reply.output : '';
    const attachment = reply ? reply.attachment : null;
    // The id of the copy this write kept of what it replaced, so the card can offer to put it back.
    const checkpoint = reply && typeof reply.checkpoint === 'string' ? reply.checkpoint : undefined;
    reliableExecution.attachment(id, attachment);
    for (let index = 0; index < output.length; index += MAX_CHUNK_CHARS) {
      send({ type: 'output', id, data: output.slice(index, index + MAX_CHUNK_CHARS) });
    }
    if (status !== 'ok' || !attachment) {
      finish({ status, code, ...(checkpoint ? { checkpoint } : {}) });
      return;
    }
    // The file travels before the call is reported as finished, so the extension has it when it answers. The
    // worker ends on its own meanwhile, which must not count as the call ending.
    clearTimeout(timeout);
    job.sending = true;
    sendAttachment(id, attachment).then(
      () => finish({ status, code, ...(checkpoint ? { checkpoint } : {}) }),
      (error) => {
        send({ type: 'output', id, data: `\nThe file could not be read: ${error.message}` });
        finish({ status: 'failed', code: 1 });
      },
    );
  });
  worker.on('error', (error) => finish({ status: 'spawn_error', code: null, error: error.message }));
  worker.on('exit', () => {
    if (job.sending && !job.stopReason) return;
    finish({ status: job.stopReason || 'spawn_error', code: null, error: job.stopReason ? undefined : 'The tool stopped unexpectedly.' });
  });
}

// Tabs can use different workspaces at the same time, including identically named servers.
const mcpWorkspaces = new Map();
function mcpKey(folder) {
  const absolute = path.resolve(folder || os.homedir());
  return IS_WINDOWS ? absolute.toLowerCase() : absolute;
}

function sendMcpSnapshot(state) {
  const { manager, pending } = state;
  if (!pending.size) return;
  const done = manager.isSettled();
  const text = JSON.stringify(manager.snapshot());
  for (const [id, { files, errors }] of pending) {
    sendInPieces({ type: 'mcp-servers', id, done, files, errors }, text);
  }
  if (done) pending.clear();
}

// Reads the config for the working folder and starts what is not running yet. The answer is not one
// message: a server that takes long to start must not hold back the ones that are ready.
function listMcpServers({ id, cwd }) {
  const folder = path.resolve(cwd || os.homedir());
  if (!fs.existsSync(folder)) {
    sendInPieces({ type: 'mcp-servers', id, done: true, files: [], errors: [{ path: folder, message: 'Workspace not found' }] }, '[]');
    return;
  }
  ensureOwnMcpFile(configPaths({ userDir: USER_DIR }));
  const config = readMcpConfig({ cwd: folder, userDir: USER_DIR });
  const key = mcpKey(folder);
  let state = mcpWorkspaces.get(key);
  if (!state) {
    state = { pending: new Map(), manager: createMcpManager({ onChange: () => sendMcpSnapshot(state) }) };
    mcpWorkspaces.set(key, state);
  }
  state.pending.set(id, config);
  const servers = config.servers.slice();
  if (IS_WINDOWS && process.env.DSX_DESKTOP_WINDOW_INVENTORY === '1' && !servers.some(server => server.name === 'windows-desktop')) {
    servers.push({name:'windows-desktop',source:'desktop-prototype',transport:'stdio',command:process.execPath,args:[path.join(__dirname,'..','desktop-prototype','windows-mcp.cjs')],enabledTools:['list_windows','fixture_start','fixture_read','fixture_continue','fixture_stop','fixture_release','fixture_verify_window','notepad_start','notepad_read','notepad_continue','notepad_stop','notepad_release'],disabledTools:[],startupTimeoutMs:10000,toolTimeoutMs:65000});
  }
  state.manager.configure({ servers, cwd: folder }).then(() => sendMcpSnapshot(state));
}

// Parses the arguments the model wrote between the tags. Nothing at all means no arguments.
function parseMcpArguments(body) {
  const text = String(body || '').trim().replace(/^```(?:json)?\s*\n?/i, '').replace(/\n?```$/, '').trim();
  if (!text) return {};
  const value = JSON.parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('The arguments must be a JSON object.');
  return value;
}

// Calls a tool of an MCP server and reports it exactly like a shell command.
function runMcpTool({ id, server, mcpTool, body, timeoutMs, workspace, cwd }) {
  if (running.has(id)) return;
  const startedAt = Date.now();
  const controller = new AbortController();
  const job = { stopReason: null, abort: () => controller.abort() };
  running.set(id, job);
  const mcp = mcpWorkspaces.get(mcpKey(workspace || cwd))?.manager;
  const limit = Number(timeoutMs) > 0 ? Math.min(Number(timeoutMs), MAX_TIMEOUT_MS) : undefined;
  send({ type: 'started', id, timeoutMs: mcp?.timeoutFor(server, limit) });

  const finish = (fields) => {
    if (!running.has(id)) return;
    running.delete(id);
    const output = fields.output || '';
    for (let index = 0; index < output.length; index += MAX_CHUNK_CHARS) {
      send({ type: 'output', id, data: output.slice(index, index + MAX_CHUNK_CHARS) });
    }
    send({ type: 'exit', id, durationMs: Date.now() - startedAt, status: fields.status, code: fields.code });
  };

  let args;
  try {
    args = parseMcpArguments(body);
  } catch (error) {
    finish({ status: 'failed', code: 1, output: `The arguments are not valid JSON: ${error.message}` });
    return;
  }
  if (!mcp) {
    finish({ status: 'failed', code: 1, output: 'MCP servers have not loaded for this workspace.' });
    return;
  }
  mcp.call({
    server,
    tool: mcpTool,
    args,
    timeoutMs: limit,
    signal: controller.signal,
  }).then(
    ({ text, isError, attachment }) => { reliableExecution.attachment(id, attachment); require("./mcp-image.js").sendImage(send,id,attachment); return finish({ status: isError ? 'failed' : 'ok', code: isError ? 1 : 0, output: text || (isError ? 'The tool reported an error.' : 'The tool returned nothing.') }); },
    (error) => finish({ status: job.stopReason || (error.code === 'timeout' ? 'timeout' : 'failed'), code: 1, output: error.message }),
  );
}

function stopJob(job) {
  if (job.abort) job.abort();
  else if (job.worker) job.worker.terminate();
  else killTree(job.child);
}

function handleJournal(message){
 try{
  if(message.type==='journal-query' && message.review==='list')send({type:'journal-page',id:message.id,...runJournal.recoveryPage(message.scope,message.cursor)});
  else if(message.type==='journal-query' && message.review==='outcome')send({type:'journal-outcome',id:message.id,...runJournal.recoveryOutcome(message.scope,message.callId,message.resultId)});
  else if(message.type==='journal-query' && message.review==='received')send({type:'journal-manual',id:message.id,ok:runJournal.receivedManually(message.scope,message.callId,message.resultId)});
  else if(message.type==='journal-query')send({type:'journal-snapshot',id:message.id,...runJournal.snapshot(message.scope,{conversationOnly:message.conversationOnly===true})});
  else if(message.type==='journal-submit'){runJournal.submit(message.scope,message.resultIds,message.submission,message.callId);send({type:'journal-submitted',id:message.id});}
  else {runJournal.acknowledge(message.scope,message.resultId,message.receipt,message.callId);send({type:'journal-acked',id:message.id});}
 }catch(error){send({type:'journal-error',id:message.id,error:error.message});}
}

function handle(message) {
  if (['journal-query','journal-submit','journal-ack'].includes(message.type)) return handleJournal(message);
  switch (message.type) {
    // The way out of a call a crash left claimed: the record goes, and the same payload may run again. Only a record
    // with no result can be released, so this can never run a call twice.
    case 'journal-release':
      try {
        const released = message.newAttempt === true
          ? runJournal.authorizeRetry(message.scope, message.callId)
          : runJournal.release(message.scope, message.callId);
        send({ type: 'journal-released', id: message.id, released });
      } catch (error) {
        send({ type: 'journal-released', id: message.id, error: error.message });
      }
      break;
    case 'save-attachment':
      saveAttachment(message);
      break;
    case 'read-instructions':
      readInstructionFiles(message);
      break;
    case 'mcp-list':
      listMcpServers(message);
      break;
    case 'pick-folder':
      try {
        pickFolder(message);
      } catch (error) {
        send({ type: 'folder-picked', id: message.id, path: null, error: error.message });
      }
      break;
    // What a write or an edit replaced, and putting it back. The records are written by the tool worker, so this is
    // only a reader: no state to keep in step between the two.
    case 'checkpoint-list':
      send({ type: 'checkpoint-list', id: message.id, records: checkpoints.list(message.workspace) });
      break;
    case 'undo':
      try {
        send({ type: 'undo-result', id: message.id, ...checkpoints.restore(message.workspace, Number(message.count) || 1) });
      } catch (error) {
        send({ type: 'undo-result', id: message.id, restored: [], skipped: [], error: error.message });
      }
      break;
    // One change, named by the card that made it.
    case 'checkpoint-restore':
      try {
        send({ type: 'undo-result', id: message.id, ...checkpoints.restoreOne(message.workspace, message.checkpoint) });
      } catch (error) {
        send({ type: 'undo-result', id: message.id, restored: [], skipped: [], error: error.message });
      }
      break;
    case 'hello':
      send({
        type: 'hello',
        version: VERSION,
        // What this host can do beyond running commands, so an extension newer than the host can say so
        // instead of waiting for an answer that never comes.
        features: ['read-instructions', 'mcp', 'attachments', 'reliableRunsV1', 'checkpoints', 'retryAttemptsV1', 'journalReviewV1', 'shellGuardV1'],
        extensionVersion: extensionVersion(),
        platform: process.platform,
        defaultShell: defaultShell(),
        shells: availableShells(),
        home: os.homedir(),
        // Where the config files are, so the model can be told and edit them when the user asks.
        config: configPaths({ userDir: USER_DIR }),
      });
      break;
    case 'exec':
      message.cwd = resolveWorkdir(message.cwd, message.workspace);
      if (!reliableExecution.prepare(message)) break;
      if (message.tool === 'poll') poll(message);
      else if (message.tool === 'kill') killJob(message);
      else if (message.tool === 'mcp') runMcpTool(message);
      else if (message.tool && message.tool !== 'shell') runFileTool(message);
      else exec(message);
      break;
    case 'kill': {
      const job = running.get(message.id);
      if (job) {
        job.stopReason = 'stopped';
        stopJob(job);
      }
      break;
    }
    case 'killJob':
      killJob({ job: message.job });
      break;
    default:
      break;
  }
}

// A throw inside an event handler would end the process and leave every card in the browser waiting on
// nothing, so one malformed reply costs that call rather than the whole host.
process.on('uncaughtException', (error) => reportCrash(error));
process.on('unhandledRejection', (reason) => reportCrash(reason));

function reportCrash(error) {
  const message = (error && error.message) || 'The host failed while answering.';
  try {
    process.stderr.write('[dsx-host] ' + message + String.fromCharCode(10));
  } catch {
    // The log is a courtesy; the reply is the point.
  }
  try {
    send({ type: 'protocol_error', message });
  } catch {
    // The pipe may be the thing that broke.
  }
}

let buffer = Buffer.alloc(0);
process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  while (buffer.length >= 4) {
    const size = buffer.readUInt32LE(0);
    if (buffer.length < 4 + size) break;
    const payload = buffer.subarray(4, 4 + size).toString('utf8');
    buffer = buffer.subarray(4 + size);
    try {
      handle(JSON.parse(payload));
    } catch (error) {
      send({ type: 'protocol_error', message: error.message });
    }
  }
});

// The browser closes stdin when the extension disconnects: never leave orphan commands behind.
process.stdin.on('end', () => {
  for (const job of running.values()) stopJob(job);
  for (const state of mcpWorkspaces.values()) state.manager.closeAll();
  process.exit(0);
});
