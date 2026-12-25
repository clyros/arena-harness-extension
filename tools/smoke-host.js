#!/usr/bin/env node
// Speaks one native-messaging frame to this build's host and checks the `hello` answer.
// This is the link the browser cannot test: a registry key can point at a launcher that
// fails to start, and the pill then just says "Not connected".
//
//   npm run smoke-host
//   node tools/smoke-host.js --host <path to host.js>   (a copy, such as the setup's payload)
'use strict';

const { spawn } = require('child_process');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const hostFlag = process.argv.indexOf('--host');
const HOST = hostFlag > -1 && process.argv[hostFlag + 1] ? path.resolve(process.argv[hostFlag + 1]) : path.join(ROOT, 'host', 'host.js');
const TIMEOUT_MS = 10000;

function frame(message) {
  const body = Buffer.from(JSON.stringify(message), 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  return Buffer.concat([header, body]);
}

const child = spawn(process.execPath, [HOST], { stdio: ['pipe', 'pipe', 'pipe'] });
let buffer = Buffer.alloc(0);
let stderr = '';
let done = false;

function finish(code, message) {
  if (done) return;
  done = true;
  clearTimeout(timer);
  child.kill();
  if (message) console.log(message);
  process.exitCode = code;
}

const timer = setTimeout(() => {
  finish(1, `FAIL  the host did not answer within ${TIMEOUT_MS} ms${stderr ? `\n${stderr.trim()}` : ''}`);
}, TIMEOUT_MS);

child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
child.on('error', (error) => finish(1, `FAIL  could not start the host: ${error.message}`));
child.on('exit', (code) => { if (!done) finish(1, `FAIL  the host exited early (code ${code})${stderr ? `\n${stderr.trim()}` : ''}`); });

child.stdout.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  while (buffer.length >= 4) {
    const length = buffer.readUInt32LE(0);
    if (buffer.length < 4 + length) return;
    const body = buffer.subarray(4, 4 + length).toString('utf8');
    buffer = buffer.subarray(4 + length);
    let reply;
    try {
      reply = JSON.parse(body);
    } catch {
      finish(1, `FAIL  the host answered with something other than JSON: ${body.slice(0, 200)}`);
      return;
    }
    if (reply.type !== 'hello') {
      finish(1, `FAIL  expected a hello answer, got ${reply.type}`);
      return;
    }
    console.log(`ok  host ${reply.version} on ${reply.platform} (${HOST})`);
    console.log(`ok  default shell: ${reply.defaultShell} (${(reply.shells || []).length} available)`);
    console.log(`ok  features: ${(reply.features || []).join(', ')}`);
    console.log(`ok  extension version seen by host: ${reply.extensionVersion}`);
    finish(0, 'Native host speaks the framing. Ready for the browser.');
    return;
  }
});

child.stdin.write(frame({ type: 'hello' }));
