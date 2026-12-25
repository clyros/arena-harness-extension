'use strict';

// A tag stayed on screen as text in a live chat because every adoption pass returned at its first line: the hook's
// stream counter was still above zero after the run had ended at Arena's review card. The counter is what the hook saw;
// the page's Stop control is what the page knows, and its absence is the page's own word that nothing is being written.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (name) => fs.readFileSync(path.join(__dirname, '..', '..', 'extension', name), 'utf8');
const CONTENT = read('content.js');

const START = CONTENT.indexOf('  function replyInFlight() {');
const END = CONTENT.indexOf('\n  function adoptRawTags(root) {', START);
assert.ok(START >= 0 && END > START, 'replyInFlight remains extractable for its focused test');
const SOURCE = `${CONTENT.slice(START, END)}\nreplyInFlight;`;

function inFlight({ streamsOpen, isGenerating }) {
  const ui = isGenerating === undefined ? {} : { isGenerating };
  return vm.runInNewContext(SOURCE, { streamsOpen, ui })();
}

test('no stream open means nothing is in flight', () => {
  assert.equal(inFlight({ streamsOpen: 0, isGenerating: true }), false);
});

test('a site that says it is generating keeps the guard', () => {
  assert.equal(inFlight({ streamsOpen: 1, isGenerating: true }), true);
});

test('a stream the page has finished with does not block adoption', () => {
  // The counter is stuck at one — Arena leaves it there — and the page has taken its Stop control away.
  assert.equal(inFlight({ streamsOpen: 1, isGenerating: () => false }), false);
});

test('a site that cannot say either way is unchanged', () => {
  assert.equal(inFlight({ streamsOpen: 1 }), true);
});

test('a site whose check throws is treated as still generating', () => {
  assert.equal(inFlight({ streamsOpen: 1, isGenerating: () => { throw new Error('boom'); } }), true);
});

test('adoption asks that question instead of reading the counter', () => {
  // The four global bail-outs live in adoptionPassOpen() now, shared with the display scrub.
  const gates = CONTENT.slice(CONTENT.indexOf('  // Both passes must agree'), CONTENT.indexOf('  function adoptRawTags(root) {'));
  assert.match(gates, /if \(replyInFlight\(\)\) return false;/, 'the counter is no longer read on its own');
  const body = CONTENT.slice(CONTENT.indexOf('  function adoptRawTags(root) {'));
  assert.match(body.slice(0, 400), /if \(!adoptionPassOpen\(\)\) return;/, 'adoption uses the shared gate');
  const UI = read('providers/arena/ui.js');
  // The live page labels it "Stop generating"; older builds said "Stop generation". Either must count.
  assert.match(UI, /const STOP_CONTROL = 'button\[aria-label="Stop generating"\], button\[aria-label="Stop generation"\]';/);
  assert.match(UI, /isGenerating\(\) \{\n\s*return Boolean\(document\.querySelector\(STOP_CONTROL\)\);/);
});

// Switching to a past chat (or back to one) re-renders its answers. Its tags must not run just because this page saw
// a live reply somewhere: adoption is limited to the chat that is live here, to a message whose end this page saw,
// and to the newest answer when the row carries no id at all.
test('only a live chat and a live message may be adopted', () => {
  const start = CONTENT.indexOf('  // Both passes must agree');
  assert.ok(start >= 0);
  const body = CONTENT.slice(start, CONTENT.indexOf('\n  function hideResultMessages', start));
  assert.match(body, /if \(session && !liveSessions\.has\(String\(session\)\)\) return false;/, 'the chat must be live here');
  assert.match(body, /const liveRow = .*liveMessageIds\.has/, 'the last live answer is tracked');
  assert.match(body, /if \(!lastRow \|\| lastRow === row \|\| lastRow\.contains\(row\)\) return true;/, 'the newest answer is eligible');
  assert.match(body, /if \(liveBoundary && liveBoundary !== row/, 'the boundary is a DOM position, not a time');
  assert.match(body, /compareDocumentPosition\(row\) & Node\.DOCUMENT_POSITION_FOLLOWING/, 'a recovered reply follows the boundary');
  assert.match(body, /if \(!rowEligible\) continue;/, 'anything before the job boundary is history');
  assert.match(CONTENT, /case 'reply-end':[\s\S]{0,500}liveMessageIds\.add/, 'the end records the message');
  assert.match(CONTENT, /case 'stream-start':[\s\S]{0,700}liveSessions\.add/, 'the start records the chat');
});
