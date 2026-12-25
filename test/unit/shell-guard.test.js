'use strict';

// Full access mode has no approval card, so the host carries a narrow seatbelt that refuses a short list of
// irreversible commands before anything is spawned. Everyday cleanups (rm -rf ./build, Remove-Item C:\work\tmp)
// must pass undisturbed.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const HOST = path.join(__dirname, '..', '..', 'host', 'host.js');
const { checkCommand } = require('../../host/shell-guard.js');

const BLOCKED = [
  ['rm -rf /', 'rm-root'],
  ['  rm -rf /', 'rm-root'],
  ['\trm -rf /', 'rm-root'],
  ['rm / -rf', 'rm-root'],
  ['rm -rf "/"', 'rm-root'],
  ['rm -rf --no-preserve-root /', 'rm-root'],
  ['sudo rm -fr /*', 'rm-root'],
  ['rm -rf ~', 'rm-root'],
  ['rm -rf $HOME', 'rm-root'],
  ['rm -rf "$HOME"', 'rm-root'],
  ['Remove-Item -Recurse -Force C:\\', 'windows-drive-root'],
  ['  Remove-Item -Recurse -Force C:\\', 'windows-drive-root'],
  ['Remove-Item C:\\ -Recurse -Force', 'windows-drive-root'],
  ['Remove-Item -Recurse "C:\\"', 'windows-drive-root'],
  ['rm -Recurse -Force C:\\', 'windows-drive-root'],
  ['rd /s /q C:\\', 'windows-drive-root'],
  ['rd C:\\ /s /q', 'windows-drive-root'],
  ['rd /s /q "C:\\"', 'windows-drive-root'],
  ['rmdir /S D:\\', 'windows-drive-root'],
  ['rmdir D:\\ /s', 'windows-drive-root'],
  ['format C: /q', 'format-disk'],
  ['  format C: /q', 'format-disk'],
  ['Format-Volume -DriveLetter D', 'format-disk'],
  ['Clear-Disk -Number 1', 'format-disk'],
  ['mkfs.ext4 /dev/sdb1', 'format-disk'],
  ['dd if=/dev/zero of=/dev/sda', 'raw-disk-write'],
  ['dd if=/dev/zero of="/dev/sda"', 'raw-disk-write'],
  [':(){ :|:& };:', 'fork-bomb'],
  ['reg delete HKLM\\Software\\X /f', 'registry-hive'],
  ['  reg delete "HKLM\\Software\\My App" /f', 'registry-hive'],
  ['chmod -R 777 /', 'recursive-root-perms'],
  ['chmod / -R 777', 'recursive-root-perms'],
  ['chown -R me /', 'recursive-root-perms'],
];

const ALLOWED = [
  'rm -rf ./build',
  'rm -rf /tmp/arena-test',
  'rm -rf node_modules dist',
  'Remove-Item -Recurse -Force C:\\work\\tmp',
  'rd /s /q build',
  'git status',
  'dd if=in.img of=out.img',
  'echo "rm -rf /" > notes.txt',
  'echo "a; rm -rf /" > notes.txt',
  'reg query HKLM\\Software',
  'npm run format',
  'chmod -R 755 ./bin',
];

for (const [command, rule] of BLOCKED) {
  test(`blocks: ${command}`, () => {
    const hit = checkCommand(command);
    assert.ok(hit, `expected ${command} to be blocked as ${rule}`);
    assert.equal(hit.rule, rule);
    assert.equal(typeof hit.reason, 'string');
    assert.ok(hit.reason.length > 0);
  });
}

for (const command of ALLOWED) {
  test(`allows: ${command}`, () => {
    assert.equal(checkCommand(command), null);
  });
}

const started = [];
test.after(() => {
  for (const child of started) {
    try { child.kill(); } catch {}
  }
});

function startHost(env = {}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsx-guard-'));
  const child = spawn(process.execPath, [HOST], {
    stdio: ['pipe', 'pipe', 'inherit'],
    env: {
      ...process.env,
      DSX_USER_DIR: path.join(temp, 'user'),
      DSX_RUN_JOURNAL_DIR: path.join(temp, 'runs'),
      ...env,
    },
  });
  started.push(child);
  const messages = [];
  const waiters = [];
  let buffer = Buffer.alloc(0);
  child.stdout.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
      const size = buffer.readUInt32LE(0);
      if (buffer.length < 4 + size) break;
      messages.push(JSON.parse(buffer.subarray(4, 4 + size).toString('utf8')));
      buffer = buffer.subarray(4 + size);
    }
    for (const waiter of [...waiters]) waiter();
  });
  return {
    send(message) {
      const payload = Buffer.from(JSON.stringify(message));
      const header = Buffer.alloc(4);
      header.writeUInt32LE(payload.length, 0);
      child.stdin.write(Buffer.concat([header, payload]));
    },
    waitFor(predicate, timeoutMs = 15000) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timed out: ${JSON.stringify(messages)}`)), timeoutMs);
        const check = () => {
          const match = messages.find(predicate);
          if (!match) return;
          clearTimeout(timer);
          waiters.splice(waiters.indexOf(check), 1);
          resolve(match);
        };
        waiters.push(check);
        check();
      });
    },
    messages,
    stop() { child.stdin.end(); },
  };
}

test('exec refuses a guarded command without spawning, foreground or background', async () => {
  const host = startHost();
  host.send({ type: 'hello' });
  const hello = await host.waitFor((m) => m.type === 'hello');
  assert.ok(hello.features.includes('shellGuardV1'));

  host.send({ type: 'exec', id: 'fg-1', command: 'rm -rf /' });
  const fg = await host.waitFor((m) => m.type === 'exit' && m.id === 'fg-1');
  assert.equal(fg.status, 'spawn_error');
  assert.match(fg.error, /safety guard \(rm-root\)/);

  host.send({ type: 'exec', id: 'bg-1', command: 'rm -rf /', background: true });
  const bg = await host.waitFor((m) => m.type === 'exit' && m.id === 'bg-1');
  assert.equal(bg.status, 'spawn_error');
  assert.match(bg.error, /safety guard \(rm-root\)/);

  assert.equal(host.messages.some((m) => m.type === 'started'), false);
  host.stop();
});
