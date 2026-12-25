'use strict';

// A file attached in the chat lives on the site's side; the harness never sees the bytes. The model was given a name
// and no path, so it guessed one and the chat stopped. Now the page's file input is watched, the bytes go to the host,
// and the path is given to the model with the next message.

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const read = (name) => fs.readFileSync(path.join(__dirname, '..', '..', name), 'utf8');
const CONTENT = read('extension/content.js');
const { worker } = require('./execution-routing-fixture.cjs');
const HOST = read('host/host.js');

function attachmentTab(port) {
  let change;
  const context = {
    port, hostInfo: {}, provider: { id: 'arena' }, location: { origin: 'https://arena.ai' },
    settings: { cwd: '/work' }, chatSessionId: () => 'chat', hasExplicitWorkspaceBinding: () => true,
    window: { addEventListener() {} },
    document: { addEventListener(name, fn) { if (name === 'change') change = fn; } },
    FileReader: class {
      readAsDataURL(file) { this.result = file.url; this.onload(); }
    },
  };
  const capture = CONTENT.slice(CONTENT.indexOf('let attachmentSeq ='), CONTENT.indexOf('  function pushConfig()'));
  const prompt = CONTENT.slice(CONTENT.indexOf('let instructions = {'), CONTENT.indexOf('  const PROMPT_ANSWER_MS'));
  const ack = CONTENT.slice(CONTENT.indexOf("case 'attachment-saved':"), CONTENT.indexOf("case 'attachment':"));
  vm.runInNewContext(`${capture}\n${prompt}
    watchAttachments();
    function pushConfig() { globalThis.extra = buildExtra(); }
    function receive(message) { switch (message.type) { ${ack} } }`, context);
  context.select = (isTrusted = true, type = 'file') => change({
    isTrusted, target: { tagName: 'INPUT', type, files: [{ name: 'doc.txt', url: 'data:text/plain;base64,YQ==' }] },
  });
  return context;
}

test('only trusted file selections in a bound workspace send bytes to the host', () => {
  const sent = [];
  const tab = attachmentTab({ postMessage: message => sent.push(message) });
  tab.select(false);
  tab.select(true, 'text');
  tab.hasExplicitWorkspaceBinding = () => false;
  tab.select();
  assert.equal(sent.length, 0);
  tab.hasExplicitWorkspaceBinding = () => true;
  tab.select();
  assert.equal(sent.length, 1);
  assert.match(sent[0].id, /^attach-/);
  assert.deepEqual({ ...sent[0] }, { type: 'save-attachment', id: sent[0].id, name: 'doc.txt', data: 'YQ==' });
});

test('the host writes them somewhere the tools can read', () => {
  assert.match(HOST, /function saveAttachment\(\{ id, name, data \}\)/);
  assert.match(HOST, /Buffer\.from\(String\(data \|\| ''\), 'base64'\)/);
  assert.match(HOST, /const safe = String\(name \|\| 'attachment'\)/, 'the name is cleaned before it is used');
  assert.match(HOST, /fs\.mkdirSync\(folder, \{ recursive: true \}\)/, 'into one folder, made if it is missing');
  assert.match(HOST, /type: 'attachment-saved'/, 'and the path comes back');
});

test('only the originating tab and workspace receive the acknowledged path in the prompt', () => {
  const w = worker(), a = w.tab(1), other = w.tab(2);
  const tab = attachmentTab({ postMessage: message => a.onMessage.fire(message) });
  tab.select();
  assert.equal(tab.buildExtra(), '');
  const request = w.native.messages.find(m => m.type === 'save-attachment');
  w.native.onMessage.fire({ type: 'attachment-saved', id: request.id, name: 'doc.txt', path: '/tmp/doc.txt' });
  assert.equal(a.messages.length, 1);
  tab.receive(a.messages[0]);
  assert.match(tab.extra, /The user attached these files in the chat/);
  assert.ok(tab.extra.includes('/tmp/doc.txt'));
  assert.equal(other.messages.length, 0, 'another chat never receives the attachment path');
  tab.settings.cwd = '/other';
  tab.receive(a.messages[0]);
  assert.equal(tab.buildExtra(), '', 'a stale acknowledgment cannot republish the path');
});
