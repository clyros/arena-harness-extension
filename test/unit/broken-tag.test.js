'use strict';

// A tag the scanner cannot read leaves the model with neither a call nor an answer: nothing runs, nothing comes back,
// and the chat waits. Seen live: `dsx:globC:/Users/.../**</dsx:glob>` — no opening "<", no quote — which the parser
// read as prose and the user read as a stall.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const CONTENT = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'content.js'), 'utf8');
const START = CONTENT.indexOf('  function looksLikeBrokenTag(text) {');
const END = CONTENT.indexOf('\n  function brokenTagLater(', START);
assert.ok(START >= 0 && END > START, 'looksLikeBrokenTag remains extractable');
// A reply that stops inside a call is the other half of the same problem: the scanner makes no tool of it, so
// nothing runs and nothing comes back. Measured on Linear 2026-11-27, a reply ended at
// `<dsx:shell timeout="30">git status --short;` after a complete call, and the chat waited for ever.
const CUT_START = CONTENT.indexOf('  function endsInsideCall(text) {');
const CUT_END = CONTENT.indexOf('\n  function looksLikeBrokenTag(', CUT_START);
assert.ok(CUT_START >= 0 && CUT_END > CUT_START, 'endsInsideCall remains extractable');

const context = {};
vm.createContext(context);
vm.runInContext(`${CONTENT.slice(CUT_START, CUT_END)}\n${CONTENT.slice(START, END)}\nthis.check = looksLikeBrokenTag; this.cut = endsInsideCall;`, context);

test('a closing tag with no opening one is a broken tag', () => {
  assert.equal(context.check('dsx:globC://Users//SWAN//**</dsx:glob>'), true);
});

test('a well-formed tag is not', () => {
  assert.equal(context.check('<dsx:glob>**/*.js</dsx:glob>'), false);
});

test('prose that quotes the syntax is not a broken tag', () => {
  // Both halves present: the model is explaining, not acting.
  assert.equal(context.check('write <dsx:read path="a">x</dsx:read> to read it'), false);
  assert.equal(context.check('no tags here at all'), false);
});

test('a reply that stops inside a call is caught', () => {
  assert.equal(context.cut('<dsx:shell timeout="30">git status --short;'), true);
  // The live shape: one call that closed, then a second that never did.
  assert.equal(context.cut('<dsx:glob>**/*.js</dsx:glob><dsx:shell timeout="30">git status --short;'), true);
});

test('a complete call, or prose around one, is not cut off', () => {
  assert.equal(context.cut('<dsx:read path="a">x</dsx:read>'), false);
  assert.equal(context.cut('<dsx:read path="a"/>'), false, 'a self-closing call is whole');
  assert.equal(context.cut('prose <dsx:read path="a">x</dsx:read> and more prose'), false);
  assert.equal(context.cut('no tags here at all'), false);
  // A closing tag with no opening one is the other repair's job, not this one.
  assert.equal(context.cut('dsx:globC://x/**</dsx:glob>'), false);
});

test('the cut-off repair is wired into the end of a reply, and says what went wrong', () => {
  assert.match(CONTENT, /if \(endsInsideCall\(message\.answer\)\) \{\n\s*answerCutOffLater\(message\);/, 'checked when the reply ends');
  const body = CONTENT.slice(CONTENT.indexOf('  function answerCutOffLater(message) {'), CONTENT.indexOf('  function brokenTagLater(message) {'));
  assert.match(body, /ended inside a tool call, so nothing ran/);
  assert.match(body, /cutOffNudged\.has\(replyKey\)/, 'once per reply');
  assert.match(body, /recovery\.allowIncomplete\(\{ aborted: stopped, live: true \}\)/, 'and no more than the recovery budget allows');
});

test('the nudge says what was wrong and shows a complete tag', () => {
  assert.match(CONTENT, /if \(!message\.toolCalled && looksLikeBrokenTag\(String\(message\.answer \|\| ''\)\)\) \{/);
  const body = CONTENT.slice(CONTENT.indexOf('  function brokenTagLater(message) {'), CONTENT.indexOf('  function mainReplyEnd(message) {'));
  assert.match(body, /could not be read, so nothing ran/);
  assert.match(body, /Example: <dsx:glob>\*\*\/\*\.js<\/dsx:glob>/);
  assert.match(body, /brokenTagNudged\.has\(replyKey\)/, 'once per reply');
});
