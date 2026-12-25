'use strict';

// Seen live: "dir /s /b extension\providers" — a cmd command, run by the Windows shell, failing with
// "A positional parameter cannot be found". The environment block did name the default shell; the shell tag now says
// what that means for the command the model writes.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const PROTOCOL = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'lib', 'protocol.js'), 'utf8');

test('the shell tag says to write the command in that shell\'s syntax', () => {
  assert.match(PROTOCOL, /Write the command in the syntax of the shell you are given/);
  assert.match(PROTOCOL, /a directory listing with \/s \/b is not a PowerShell command/, 'with the case that failed');
  assert.match(PROTOCOL, /%VAR% is \$env:VAR/, 'and the other common mix-up');
});

test('the prompt still builds', () => {
  // The line sits inside a template literal, and a stray backtick there breaks every test that builds a prompt.
  const Protocol = require(path.join(__dirname, '..', '..', 'extension', 'lib', 'protocol.js'));
  const text = Protocol.buildSystemPrompt({ platform: 'win32', defaultShell: 'powershell', shells: ['powershell'], home: 'C:\\', cwd: 'C:\\' });
  assert.match(text, /Write the command in the syntax of the shell you are given/);
});
