'use strict';

// Windows PowerShell 5.1 destroys the double quotes in an argument it hands to a native program. Measured
// 2026-12-02: `python -B -c 'print("hi")'` reaches Python as `print(hi)`, and `--%`, cmd.exe, `-File` and a
// variable all fail the same way. The host moves the code to a temp file instead (host/inline-script.js).
//
// The last test here is the one that matters: it runs the real spawn path both ways and asserts that the command
// as written loses its quotes while the rewritten one keeps them. It is skipped off Windows, where the shell never
// had the problem.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const { rewriteInlineScript } = require('../../host/inline-script.js');

const WINDOWS = process.platform === 'win32';
const HOST = path.join(__dirname, '..', '..', 'host', 'host.js');
// Every host this file starts, so a failed assertion cannot leave a child behind and hang the suite.
const hosts = new Set();

test('an inline script with double quotes is moved to a file, byte for byte', () => {
  const payload = 'import sys, json; print(json.dumps({"a": "b"}))';
  const out = rewriteInlineScript('powershell', `python -B -c '${payload}'`);
  assert.ok(out, 'the shape is recognised');
  assert.equal(fs.readFileSync(out.file, 'utf8'), payload, 'the payload is exactly what was written');
  assert.match(out.command, /^python -B ".*script\.py"$/);
  out.cleanup();
  assert.equal(fs.existsSync(out.file), false, 'the script is gone once the command has run');
});

test('node --eval is moved too', () => {
  const payload = 'console.log(JSON.stringify({"ok": true}))';
  const out = rewriteInlineScript('powershell', `node --eval '${payload}'`);
  assert.ok(out);
  assert.match(out.file, /script\.js$/);
  assert.equal(fs.readFileSync(out.file, 'utf8'), payload);
  out.cleanup();
});

test('a command is left alone when there is nothing to lose', () => {
  // No double quote in the payload: the command already works, and rewriting it would only surprise the person.
  assert.equal(rewriteInlineScript('powershell', `python -c 'print(1)'`), null);
  // pwsh 7.3+ passes native arguments correctly.
  assert.equal(rewriteInlineScript('pwsh', `python -c 'print("x")'`), null);
  // bash never had the problem, and rewriting there would only add a file.
  assert.equal(rewriteInlineScript('bash', `python -c 'print("x")'`), null);
});

test('a command with anything around the call is left alone', () => {
  const shapes = [
    `cd F:/Project; python -B -c 'print("x")'`,
    `python -B -c 'print("x")' | Out-File out.txt`,
    `python -B -c 'print("x")' && echo done`,
    `$c = 'print("x")'; python -B -c $c`,
    `Write-Output 'he said "hi"'`,
    `python -B -c "print('x')"`,
  ];
  for (const shape of shapes) {
    assert.equal(rewriteInlineScript('powershell', shape), null, shape);
  }
});

test('the payload keeps single quotes, newlines and backslashes exactly', () => {
  const payload = 'x = "a\\nb"\nprint(x, chr(39))';
  const out = rewriteInlineScript('powershell', `python -c '${payload}'`);
  assert.ok(out);
  assert.equal(fs.readFileSync(out.file, 'utf8'), payload);
  out.cleanup();
});

// Mirrors buildInvocation in host/host.js for the powershell case, so the test drives the same road the host does.
function runInPowerShell(command) {
  const prelude =
    "$ProgressPreference='SilentlyContinue';" +
    "$PSNativeCommandArgumentPassing='Standard';" +
    '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);' +
    '$OutputEncoding=[Text.UTF8Encoding]::new($false);';
  const encoded = Buffer.from(`${prelude}\n${command}`, 'utf16le').toString('base64');
  const out = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], { encoding: 'utf8' });
  return { code: out.status, stdout: (out.stdout || '').trim(), stderr: (out.stderr || '').trim() };
}

test('the command as written loses its quotes; the rewritten one keeps them', { skip: !WINDOWS && 'Windows PowerShell only' }, () => {
  const asWritten = `python -B -c 'print("quotes survived")'`;
  const broken = runInPowerShell(asWritten);
  assert.notEqual(broken.stdout, 'quotes survived', 'this is the bug: Python never sees the quotes');

  const rewritten = rewriteInlineScript('powershell', asWritten);
  assert.ok(rewritten, 'the shape is recognised');
  const fixed = runInPowerShell(rewritten.command);
  rewritten.cleanup();
  assert.equal(fixed.stdout, 'quotes survived', `the file keeps the quotes (stderr: ${fixed.stderr.slice(0, 200)})`);
  assert.equal(fixed.code, 0);
});

// End to end through the real host, over the same framing the extension uses. This is the call that failed in the
// Linear tab on 2026-12-02: the card showed the command with its quotes and Python reported a SyntaxError.
test('the host runs an inline script with its quotes intact', { skip: !WINDOWS && 'Windows PowerShell only' }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsx-inline-host-'));
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    DSX_USER_DIR: path.join(home, '.dsx'),
    DSX_RUN_JOURNAL_DIR: path.join(home, 'runs'),
    CODEX_HOME: path.join(home, '.codex'),
    CLAUDE_CONFIG_DIR: home,
  };
  const child = spawn(process.execPath, [HOST], { stdio: ['pipe', 'pipe', 'ignore'], env });
  hosts.add(child);
  const messages = [];
  let buffer = Buffer.alloc(0);
  child.stdout.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
      const size = buffer.readUInt32LE(0);
      if (buffer.length < 4 + size) break;
      messages.push(JSON.parse(buffer.subarray(4, 4 + size).toString('utf8')));
      buffer = buffer.subarray(4 + size);
    }
  });
  const send = (message) => {
    const payload = Buffer.from(JSON.stringify(message));
    const header = Buffer.alloc(4);
    header.writeUInt32LE(payload.length);
    child.stdin.write(Buffer.concat([header, payload]));
  };
  const waitFor = (predicate, timeoutMs = 30000) => new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      const hit = messages.find(predicate);
      if (hit) return resolve(hit);
      if (Date.now() - started > timeoutMs) return reject(new Error(`timed out: ${JSON.stringify(messages.slice(-3))}`));
      setTimeout(tick, 25);
    };
    tick();
  });

  send({ type: 'exec', id: 'q1', command: `python -B -c 'print("quotes survived")'`, cwd: home });
  const exit = await waitFor((m) => m.type === 'exit' && m.id === 'q1');
  const output = messages.filter((m) => m.type === 'output' && m.id === 'q1').map((m) => m.data).join('');
  child.stdin.end();

  assert.equal(exit.status, 'ok', `the command succeeded (output: ${output.slice(0, 200)})`);
  assert.equal(output.trim(), 'quotes survived');
});

test.after(() => {
  for (const child of hosts) { try { child.stdin.end(); } catch { /* already gone */ } }
});
