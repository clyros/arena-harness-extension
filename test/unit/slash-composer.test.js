'use strict';

// The slash menu found its composer by scanning for a <textarea>. Linear's composer is a ProseMirror editor, so on
// that site the scan found nothing, `render()` hid the menu every time, and no command could be typed there at all —
// `/skills` included. Measured live 2026-12-01: `/skills` opened the site's own menu and nothing from the harness.
// The provider knows where the composer is, so the menu asks it first and keeps the scan as a fallback.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'slash-commands.js'), 'utf8');
const START = SOURCE.indexOf('    function composer() {');
const END = SOURCE.indexOf('\n    function place(panel, area) {', START);
assert.ok(START > 0 && END > START, 'the composer helpers remain extractable');
const BODY = SOURCE.slice(START, END);

function load({ bridge = null, textareas = [] } = {}) {
  const written = [];
  const context = {
    bridge,
    document: { querySelectorAll: (selector) => (selector === 'textarea' ? textareas : []) },
    Event: class { constructor(type) { this.type = type; } },
  };
  vm.createContext(context);
  vm.runInContext(`${BODY}\n;this.api = { composer, textOf, setText, isBusySending };`, context);
  return { api: context.api, written };
}

const rich = { kind: 'editor', innerText: '/skills', hasAttribute: () => false };
const textarea = { kind: 'textarea', value: '/status', hasAttribute: () => false, getClientRects: () => [{}], dispatchEvent() {}, setSelectionRange() {} };

test('editor paragraph normalization preserves the slash argument separator', () => {
  const { plan } = require('../../extension/lib/slash-match.js');
  for (const area of [{innerText:'/undo\u00a0\n'}, {tagName:'TEXTAREA', value:'/undo '}]) {
    const { api } = load({bridge:{ text:() => area.value ?? area.innerText }});
    const match = plan([{name:'undo',bare:true,args:[{value:'1'},{value:'3'}]}], api.textOf(area), 1);
    assert.equal(match.kind, 'argument');
    assert.equal(match.run.arg, '3');
  }
});

test('a rich editor is found through the provider, where the textarea scan finds nothing', () => {
  const { api } = load({ bridge: { find: () => rich, text: () => rich.innerText, setText: () => {} }, textareas: [] });
  assert.equal(api.composer(), rich, 'the provider answers, so the menu opens on a site with no textarea');
  assert.equal(api.textOf(rich), '/skills', 'and its text is read through the provider, not from `value`');
});

test('writing goes through the provider, because the editor keeps its own state', () => {
  let written = null;
  const { api } = load({ bridge: { find: () => rich, text: () => rich.innerText, setText: (value) => { written = value; } } });
  api.setText(rich, '');
  assert.equal(written, '', 'the editor was told, not assigned to');
  assert.equal(rich.value, undefined, 'and nothing was written on the element itself');
});

test('without a provider the textarea is still found and written the old way', () => {
  const { api } = load({ bridge: null, textareas: [textarea] });
  assert.equal(api.composer(), textarea);
  assert.equal(api.textOf(textarea), '/status');
  api.setText(textarea, '/undo');
  assert.equal(textarea.value, '/undo');
});

test('a provider that cannot find its composer falls back to the scan', () => {
  const { api } = load({ bridge: { find: () => null, text: () => '', setText: () => {} }, textareas: [textarea] });
  assert.equal(api.composer(), textarea, 'a page mid-load still has a textarea to offer');
});

test('a rich editor\u2019s trailing newline does not hide the menu', () => {
  // ProseMirror answers with the block it drew: a newline after the paragraph, and a non-breaking space when the
  // editor is empty. The command pattern ends with `$`, which does not match before a newline, so either would keep
  // the menu shut on a composer that plainly reads `/skills`.
  const editor = { kind: 'editor', innerText: '/skills\n', hasAttribute: () => false };
  const { api } = load({ bridge: { find: () => editor, text: () => editor.innerText, setText: () => {} }, textareas: [] });
  assert.equal(api.textOf(editor), '/skills', 'the paragraph break is not part of the command');

  const empty = { kind: 'editor', innerText: '\u00a0', hasAttribute: () => false };
  const second = load({ bridge: { find: () => empty, text: () => empty.innerText, setText: () => {} }, textareas: [] });
  assert.equal(second.api.textOf(empty), '', 'and an editor holding a non-breaking space is empty');
});
