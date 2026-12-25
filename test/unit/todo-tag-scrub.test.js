'use strict';

// A re-render draws the model's closing list as text: `dsx:todo`, the tasks, and `</dsx:todo>`. The scrubber cuts
// the tag and everything after it out of the message, leaving the prose. These tests read the range finder out of
// content.js, so they follow the regex that ships.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const CONTENT = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'content.js'), 'utf8');
const START = CONTENT.indexOf('  function renderedTodoRange(text) {');
const END = CONTENT.indexOf('\n  function scrubRenderedTodos(root) {', START);
assert.ok(START >= 0 && END > START, 'renderedTodoRange remains extractable');
const BODY = `${CONTENT.slice(START, END)}\n;this.range = renderedTodoRange;`;

function rangeOf(text) {
  const context = {};
  vm.createContext(context);
  vm.runInContext(BODY, context);
  return context.range(text);
}

test('the range covers the tag and its list, not the prose before it', () => {
  const text = 'Final verification passed.\n<dsx:todo>\n[x] one\n[x] two\n</dsx:todo>';
  const range = rangeOf(text);
  assert.ok(range);
  assert.strictEqual(text.slice(range.start, range.end), '<dsx:todo>\n[x] one\n[x] two\n</dsx:todo>');
  assert.strictEqual(text.slice(0, range.start).trim(), 'Final verification passed.');
});

test('a reply cut off before the closing tag runs to the end', () => {
  const text = 'Done.\n<dsx:todo>\n[x] one';
  const range = rangeOf(text);
  assert.ok(range);
  assert.strictEqual(text.slice(range.start, range.end), '<dsx:todo>\n[x] one');
});

test('a tag with attributes and any case is found', () => {
  const text = 'Done.\n<DSX:todo title="tasks">\n[x] one\n</DSX:todo>';
  const range = rangeOf(text);
  assert.ok(range);
  assert.strictEqual(text.slice(range.start, range.end), '<DSX:todo title="tasks">\n[x] one\n</DSX:todo>');
});

test('a different tag or no tag is left alone', () => {
  assert.strictEqual(rangeOf('Done. <dsx:todos> not this'), null);
  assert.strictEqual(rangeOf('Done. <dsx:read path="a.js"></dsx:read>'), null);
  assert.strictEqual(rangeOf('Done.'), null);
});

test('the scrubber waits for the reply and runs on every pass', () => {
  const start = CONTENT.indexOf('  function scrubRenderedTodos(root) {');
  assert.ok(start >= 0);
  assert.match(CONTENT.slice(start, start + 260), /if \(replyInFlight\(\)\) return;/, 'a tag still being written is not cut');
  assert.match(CONTENT, /scrubRenderedTodos\(root\);\n      adoptRawTags\(root\);/, 'the mutation pass scrubs before adoption');
  assert.match(CONTENT, /scrubRenderedTodos\(\);\n  adoptRawTags\(\);/, 'and the full pass too');
});
