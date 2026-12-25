'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createToolScanner } = require('../../extension/lib/tool-scanner.js');

// The tag names are joined at run time so this file never holds a live tag for the scanner to read.
const open = (name) => '<dsx' + ':' + name;
const close = (name) => '</dsx' + ':' + name + '>';

function run(chunks) {
  const calls = [];
  let n = 0;
  const scanner = createToolScanner({ mode: 'call', nextId: () => 't' + (++n), onCall: (call) => calls.push(call) });
  let text = '';
  for (const chunk of chunks) text += scanner.push(chunk);
  text += scanner.flush();
  return { text, calls };
}

test('a tool tag named inside inline code is shown as text and does not run', () => {
  const { text, calls } = run(['Write `' + open('todo') + '>` for lists.']);
  assert.equal(calls.length, 0);
  assert.equal(text, 'Write `' + open('todo') + '>` for lists.');
});

test('a real tool call after a closed code span still runs', () => {
  const { calls } = run(['Use `ls` then ' + open('shell') + '>echo hi' + close('shell')]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].tool, 'shell');
});

test('a newline closes an open code span, so a call on the next line still runs', () => {
  const { calls } = run(['Open `x\n' + open('shell') + '>ls' + close('shell')]);
  assert.equal(calls.length, 1);
});

test('a tag name split across chunks inside code is still text', () => {
  const { text, calls } = run(['Name `<dsx', ':todo>` here']);
  assert.equal(calls.length, 0);
  assert.equal(text, 'Name `' + open('todo') + '>` here');
});
test('a closing tag with a space in it still closes the call', () => {
  // The prompt tells the model a tag with no attributes needs a space before its closing bracket, and it applies that
  // to the closing tag too. A literal search for `</dsx:mcp>` missed `</dsx:mcp >` and ran on to the next tag's
  // close, so one call's body became two: measured 2026-11-27, "The arguments are not valid JSON: Unexpected
  // non-whitespace character after JSON at position 37".
  const spaced = '</dsx' + ':mcp >';
  const text = `${open('mcp')} server="xt-forge" tool="xt_schema">{"name": "a"}${spaced}${open('mcp')} server="xt-forge" tool="xt_schema">{"name":"b"}${close('mcp')}`;
  const { calls } = run([text]);
  assert.equal(calls.length, 2, 'two calls, not one long one');
  assert.equal(calls[0].command, '{"name": "a"}');
  assert.equal(calls[1].command, '{"name":"b"}');
});
