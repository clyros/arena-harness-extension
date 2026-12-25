'use strict';

// A model that guessed an argument name cannot see the real ones in a validation failure, so it guesses again. Seen
// live: type_text called with a uid copied from a snapshot, then wait_for with waitFor/waitPattern/waitTimeout.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const CONTENT = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'content.js'), 'utf8');
const START = CONTENT.indexOf('  function mcpSignature(tool) {');
const END = CONTENT.indexOf('\n  function mcpName(tool) {', START);
assert.ok(START >= 0 && END > START, 'mcpSignature remains extractable');

const context = {
  mcpServers: [{
    name: 'brave-devtools',
    tools: [{ name: 'type_text', params: [{ name: 'text', required: true, type: 'string' }, { name: 'selector', required: false, type: 'string' }] }],
  }],
};
vm.createContext(context);
vm.runInContext(`${CONTENT.slice(START, END)}\nthis.sig = mcpSignature;`, context);

test('the signature names every argument and marks the required ones', () => {
  const text = context.sig({ attributes: { server: 'brave-devtools', tool: 'type_text' } });
  assert.match(text, /brave-devtools\.type_text/);
  assert.match(text, /text\*: string/);
  assert.match(text, /selector: string/);
});

test('nothing is added when the tool is not in the list', () => {
  assert.equal(context.sig({ attributes: { server: 'other', tool: 'thing' } }), '');
  assert.equal(context.sig({ attributes: {} }), '');
});

test('the hint is only added to a refusal about the shape of the call', () => {
  assert.match(CONTENT, /if \(tool\.kind === 'mcp' && message\.status === 'failed' && \/Unrecognized key\|Invalid arguments\|Invalid input\/i\.test\(output\)\) \{/);
  assert.match(CONTENT, /if \(signature\) output = `\$\{output\}\\n\$\{signature\}`;/);
});
