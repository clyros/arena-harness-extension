'use strict';

// A file attached in the chat lives on the site's side; the harness never sees the bytes. The model was given a name
// and no path, so it guessed one and the chat stopped. Now the page's file input is watched, the bytes go to the host,
// and the path is given to the model with the next message.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const read = (name) => fs.readFileSync(path.join(__dirname, '..', '..', name), 'utf8');
const CONTENT = read('extension/content.js');
const { worker } = require('./execution-routing-fixture.cjs');
const HOST = read('host/host.js');

test('the page\'s file input is watched and its bytes are sent on', () => {
  assert.match(CONTENT, /document\.addEventListener\('change', \(event\) => \{/);
  assert.match(CONTENT, /input\.type !== 'file'/, 'only a file input');
  assert.match(CONTENT, /readAsDataURL\(file\)/, 'the bytes are read');
  assert.match(CONTENT, /type: 'save-attachment', id: `attach-/, 'and sent to the host');
});

test('the host writes them somewhere the tools can read', () => {
  assert.match(HOST, /function saveAttachment\(\{ id, name, data \}\)/);
  assert.match(HOST, /Buffer\.from\(String\(data \|\| ''\), 'base64'\)/);
  assert.match(HOST, /const safe = String\(name \|\| 'attachment'\)/, 'the name is cleaned before it is used');
  assert.match(HOST, /fs\.mkdirSync\(folder, \{ recursive: true \}\)/, 'into one folder, made if it is missing');
  assert.match(HOST, /type: 'attachment-saved'/, 'and the path comes back');
});

test('the path reaches the model', () => {
  assert.match(CONTENT, /savedAttachments\.push\(\{ name: message\.name, path: message\.path \}\)/);
  assert.match(CONTENT, /The user attached these files in the chat\. They are on this computer/, 'in the hidden prompt');
  const w = worker(), a = w.tab(1), other = w.tab(2);
  a.onMessage.fire({ type: 'save-attachment', id: 'upload', name: 'doc.txt', data: 'YQ==' });
  const request = w.native.messages.find(m => m.type === 'save-attachment');
  w.native.onMessage.fire({ type: 'attachment-saved', id: request.id, name: 'doc.txt', path: '/tmp/doc.txt' });
  assert.deepStrictEqual(a.messages.map(m => [m.type, m.id, m.path]), [['attachment-saved', 'upload', '/tmp/doc.txt']]);
  assert.equal(other.messages.length, 0, 'another chat never receives the attachment path');
});
