'use strict';

// A result marker became a user turn that the hide pass never found: the pass only walked
// `[data-chat-message-id] [class*="prose"]`, and a plain right-aligned bubble has no prose
// descendant. Seen live on 2026-11-24 as a nine-id batched marker still on screen after the run
// had stopped. The shipped predicate and selectors are read out of content.js so the test follows
// the code that runs in the page.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const CONTENT = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'content.js'), 'utf8');
const START = CONTENT.indexOf('  function isResultMarkerText(text) {');
const END = CONTENT.indexOf('\n  // Every row that could hold a result', START);
assert.ok(START >= 0 && END > START, 'isResultMarkerText remains extractable');
const SOURCE = `${CONTENT.slice(START, END)}\n;this.isMarker = isResultMarkerText;`;

function isMarker(text) {
  const context = {
    RESULT_MARKER: /^\s*dsx-result:\S+\s*$/,
    RESULT_MARKER_IN_TEXT: /dsx-result:[\w+-]+/,
    RESULT_MARKER_ALL: /dsx-result:[\w+-]+/g,
  };
  vm.createContext(context);
  vm.runInContext(SOURCE, context);
  return context.isMarker(text);
}

const ID = '01a20b48-d000-723a-a1eb-386243f14d5b';
const BATCHED = `dsx-result:${ID}-1+${ID}-2+${ID}-3+${ID}-4+${ID}-5+${ID}-6+${ID}-7+${ID}-8+${ID}-9`;

test('a plain marker and a batched marker are recognised', () => {
  assert.equal(isMarker(`dsx-result:${ID}-2`), true);
  assert.equal(isMarker(BATCHED), true, 'the nine-id marker from the live tab');
  assert.equal(isMarker(`  ${BATCHED}  `), true, 'surrounding whitespace from the drawn bubble');
});

test('a short label on a copied user turn is allowed', () => {
  assert.equal(isMarker(`You said dsx-result:${ID}-1`), true);
});

test('a real message that quotes a marker keeps its text', () => {
  assert.equal(isMarker('Please explain why this chat shows dsx-result:01a20b48-d000-723a-a1eb-386243f14d5b-1 in the sidebar'), false);
  assert.equal(isMarker('the paused card said the result was not available'), false);
  assert.equal(isMarker(''), false);
});

test('the hide pass covers wrappers and user bubbles, not just prose rows', () => {
  const selectors = CONTENT.slice(CONTENT.indexOf('  const RESULT_ROW_SELECTORS = '), CONTENT.indexOf('\n', CONTENT.indexOf('  const RESULT_ROW_SELECTORS = ')));
  assert.match(selectors, /MESSAGE_SELECTOR/, 'assistant prose rows are still covered');
  assert.match(selectors, /\[data-chat-message-id\]/, 'the stable wrapper is covered directly');
  assert.match(selectors, /ui\.messages\.userSelector/, 'and the right-aligned user bubble');
  const hide = CONTENT.slice(CONTENT.indexOf('  function hideResultMessages(root) {'), CONTENT.indexOf('\n  // Hiding a row lasts'));
  assert.match(hide, /resultRowCandidates\(root\)/, 'the broader candidate set is used');
  assert.match(hide, /isResultMarkerText\(text\)/, 'the marker predicate is applied to user rows');
});

test('the stranded-marker sweep runs on mutation, at startup and on the full scan', () => {
  assert.equal((CONTENT.match(/sweepStoredMarkers\(root\);/g) || []).length, 1, 'the mutation pass');
  assert.equal((CONTENT.match(/^  sweepStoredMarkers\(\);$/gm) || []).length, 1, 'the first full pass');
  assert.equal((CONTENT.match(/^    sweepStoredMarkers\(\);$/gm) || []).length, 1, 'the repeating full pass');
  const sweep = CONTENT.slice(CONTENT.indexOf('  function sweepStoredMarkers(root) {'), CONTENT.indexOf('\n  // A chat is titled from its first user message'));
  assert.match(sweep, /isComposerNode\(row\)/, 'the live composer is never blanked');
  assert.match(sweep, /node\.nodeValue = ''/, 'the stored marker text is removed');
});
