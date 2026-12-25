'use strict';

// A page ends its reply after a fixed time. A test command that runs longer than that used to block until the page gave
// up: the result then landed in a turn that had moved on, and the model ran the same test again. The fix is a bounded
// wait — start the command as a job, hold the answer inside the window, and hand back the job id only if it is still
// running when the window closes. These tests hold both halves of that.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const read = (name) => fs.readFileSync(path.join(__dirname, '..', '..', 'extension', name), 'utf8');

function startHost() {
  const child = spawn(process.execPath, [path.join(__dirname, '..', '..', 'host', 'host.js')], { stdio: ['pipe', 'pipe', 'ignore'] });
  const messages = [];
  let buffer = Buffer.alloc(0);
  child.stdout.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32LE(0)) {
      const size = buffer.readUInt32LE(0);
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
  const exitOf = async (id, ms = 15000) => {
    for (let waited = 0; waited < ms; waited += 25) {
      const exit = messages.find((message) => message.type === 'exit' && message.id === id);
      if (exit) return exit;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`No exit for ${id}: ${JSON.stringify(messages)}`);
  };
  return { send, exitOf, stop: () => child.stdin.end() };
}

test('a job that ends inside the wait answers like a foreground call', async () => {
  const host = startHost();
  try {
    host.send({ type: 'exec', id: 'b1', tool: 'shell', command: 'node -e "console.log(42)"', background: true, waitMs: 10000 });
    const exit = await host.exitOf('b1');
    assert.equal(exit.status, 'ok');
    assert.equal(exit.code, 0);
    assert.match(exit.output, /42/, 'the output comes with the answer, so no poll is needed');
    assert.equal(exit.started, undefined, 'a finished command is not reported as a job to poll');
  } finally {
    host.stop();
  }
});

test('a job still running when the wait ends answers with its id', async () => {
  const host = startHost();
  try {
    host.send({ type: 'exec', id: 'b2', tool: 'shell', command: 'node -e "setTimeout(function(){},60000)"', background: true, waitMs: 300 });
    const exit = await host.exitOf('b2');
    assert.equal(exit.started, true, 'the model is told it is a job, not a finished call');
    assert.match(String(exit.job), /^job-\d+$/, 'and gets the id to poll');
    host.send({ type: 'kill', id: 'b2-kill', job: exit.job });
  } finally {
    host.stop();
  }
});

test('the content script gives a test command a bounded wait inside the page window', () => {
  const CONTENT = read('content.js');
  assert.match(CONTENT, /const replyWindowMs = Number\(ui\.replyWindowMs\) \|\| 0;/);
  assert.match(CONTENT, /tool\.kind === 'shell' && isTestCommand\(tool\.command\)/, 'only a test command waits like this');
  assert.match(CONTENT, /background: shouldRunInBackground\(tool\) \|\| boundedWaitMs > 0,/);
  assert.match(CONTENT, /\.\.\.\(boundedWaitMs > 0 \? \{ waitMs: boundedWaitMs \} : \{\}\),/, 'the wait travels with the call');
});

test('Arena declares the window its own events request asks for', () => {
  const UI = read('providers/arena/ui.js');
  assert.match(UI, /replyWindowMs: 120000/);
  // The number is the site's, not a guess: its events request carries `timeout-seconds: 120`.
  assert.match(UI, /timeout-seconds: 120/);
});
