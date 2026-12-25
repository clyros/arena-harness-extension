'use strict';

// A chat is titled from its first user message. A result sent as a message titles the chat "<dsx:result id=…>",
// and the hidden prompt titles it "hey <dsx:system> …". Both showed in the sidebar. The cleaner is read out of
// content.js so the test follows the code that ships.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const CONTENT = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'content.js'), 'utf8');
const START = CONTENT.indexOf('  const TITLE_MARKER = ');
const END = CONTENT.indexOf('\n  // The hidden prompt rides', START);
assert.ok(START >= 0 && END > START, 'cleanTitle remains extractable');
const BODY = `${CONTENT.slice(START, END)}\n;this.clean = cleanTitle;`;

function clean(text) {
  const context = {};
  vm.createContext(context);
  vm.runInContext(BODY, context);
  return context.clean(text);
}

test('a result marker as a title becomes a label, not a tag', () => {
  assert.strictEqual(clean('<dsx:result id="01a20a37-3e0e-70b1-ba99-012feaa3be8e-1" status="ok">out</dsx:result>'), 'Tool result');
  assert.strictEqual(clean('dsx-result:01a20a37-3e0e-70b1-ba99-012feaa3be8e-'), 'Tool result');
});

test('the hidden prompt is cut and the half tag it leaves is trimmed', () => {
  assert.strictEqual(clean('hey <dsx:system> You are Arena, an AI assistant'), 'hey');
  assert.strictEqual(clean('hey <'), 'hey');
  assert.strictEqual(clean('review my extension <dsx:read path="a.js">'), 'review my extension');
});

test('a real title is left alone', () => {
  assert.strictEqual(clean('use dsx shell and review my extension'), 'use dsx shell and review my extension');
  assert.strictEqual(clean('a < b'), 'a < b');
  assert.strictEqual(clean(''), '');
});

// Read off the signed-in arena.ai/agent tab on 2026-11-24 while the extension was connected. These four titles
// were on screen at once: two result markers and two titles cut off mid-tag. They are the reason 1.1.8 re-lands
// cleanTitle rather than the narrower 1.1.4 trim, which only looked for the literal "dsx:system" in link text.
test('the titles seen in the live sidebar are cleaned', () => {
  assert.strictEqual(
    clean('<dsx:result id="01a209a7-987e-7272-9966-4cc3945546c5-2+01a209a7-987e-7272-9966-4cc3945546c5-3" tool="read" command="extension/content.js">'),
    'Tool result',
  );
  assert.strictEqual(
    clean('<dsx:result id="01a2073d-354a-79dc-ac81-27fe09293076-11" tool="read" command="extension/providers/arena/ui.js">'),
    'Tool result',
  );
  assert.strictEqual(clean('Anthropichey <'), 'Anthropichey');
  assert.strictEqual(clean('hey <'), 'hey');
  assert.strictEqual(
    clean('You are a helper for another assistant, which handed you the task below. Do it with your tools, then'),
    'You are a helper for another assistant, which handed you the task below. Do it with your tools, then',
  );
});
