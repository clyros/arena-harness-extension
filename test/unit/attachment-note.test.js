'use strict';

// A file attached in the chat lives on the site's side. The harness never sees the bytes, so there is no path to read —
// and a model told that read works on images will guess one. Seen live: /home/user/uploads/image-1.png, then
// uploads/image-1.png, both "File not found", and the chat stopped there.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const PROTOCOL = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'lib', 'protocol.js'), 'utf8');

test('the reminder says a chat attachment has no path on this computer', () => {
  assert.match(PROTOCOL, /A file the user attached in the chat is not on this computer/);
  assert.match(PROTOCOL, /ask them for the file or for a description of it rather than guessing a path/);
});
