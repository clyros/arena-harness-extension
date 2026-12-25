'use strict';

// A Direct chat draws the model's reasoning as prose outside the message bubble. The harness does not adopt from
// it (a tag there is a plan, not a call), so a raw block stayed on screen: measured live on 2026-11-24, 14 prose
// blocks carried a `<dsx:…>` tag and all 14 were reasoning, none an answer. The range finder is read out of
// content.js so the test follows the code that ships.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const CONTENT = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'content.js'), 'utf8');
const START = CONTENT.indexOf('  function renderedTagRange(text) {');
const END = CONTENT.indexOf('\n  // Cut a raw tool block', START);
assert.ok(START >= 0 && END > START, 'renderedTagRange remains extractable');
const SOURCE = `${CONTENT.slice(START, END)}\n;this.range = renderedTagRange;`;

function range(text) {
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(SOURCE, ctx);
  return ctx.range(text);
}

const SHELL = '<dsx:shell timeout="15">\nGet-Content -Raw src/content.js\n</dsx:shell>';

test('a complete tool block is cut whole, attributes included', () => {
  const text = `[THINK] I will read the file.\n${SHELL}\nthat is the plan.`;
  const found = range(text);
  assert.ok(found);
  assert.equal(text.slice(found.start, found.end), SHELL);
});

test('only the first block is cut per pass, and the next pass takes the rest', () => {
  const two = `${SHELL}\n${SHELL}`;
  const found = range(two);
  assert.ok(found);
  assert.equal(found.end, SHELL.length, 'the range stops at the first close');
});

test('an unclosed block is left for the next pass', () => {
  assert.equal(range('<dsx:shell timeout="15">\nGet-Content -Raw src/content.js'), null);
});

test('the todo block is a range too, so the generic scrub cannot leave it behind', () => {
  const text = '<dsx:todo>\n[x] read\n</dsx:todo>';
  const found = range(text);
  assert.ok(found);
  assert.equal(text.slice(found.start, found.end), text);
});

test('plain prose has no range', () => {
  assert.equal(range('The stripping core is genuinely well-made.'), null);
  assert.equal(range('a < b and c > d'), null);
  assert.equal(range(''), null);
});

test('a hidden tag block is not drawn', () => {
  // The wrapper is the whole mechanism: hideTextRange leaves the call in the DOM and relies on this one rule to
  // keep it off screen. It lived only in a working copy for a while, so the tag was drawn as text on every
  // checkout — and the wiring check that greps for the selector could not tell a rule from a broken one.
  const css = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'page.css'), 'utf8');
  const rule = /\.dsx-tag-hidden\s*\{([^}]*)\}/.exec(css);
  assert.ok(rule, '.dsx-tag-hidden has a rule in page.css');
  assert.match(rule[1], /display:\s*none/, 'and the rule hides it');
});

test('the scrub hides blocks without deleting a character', () => {
  const scrub = CONTENT.slice(CONTENT.indexOf('  function scrubRenderedTags(root) {'), CONTENT.indexOf('\n  function scrubRenderedTodos'));
  // The hiding itself lives one function down, so that a row which also carries the model's answer keeps its words.
  const hide = CONTENT.slice(CONTENT.indexOf('  function hideCallText(row) {'), CONTENT.indexOf('\n  function scrubRenderedTags'));
  assert.match(scrub, /ui\.messages && ui\.messages\.proseSelector/, 'it walks every prose block');
  assert.ok(!/function scrubRenderedTags[\s\S]{0,200}adoptionPassOpen\(\)\) return;/.test(CONTENT), 'it runs on a reloaded page too, where no turn has been seen');
  assert.match(scrub, /isComposerNode\(row\) \|\| isUserMessageRow\(row\)/, 'the composer and the user turn are skipped');
  assert.match(scrub, /if \(row\.dataset\.dsxAdopted\) continue;/, 'a row adoption took is left alone');
  assert.match(scrub, /hideCallText\(row\)/, 'the pass hands the row to the one function that hides a call');
  assert.match(hide, /hideTextRange\(row, range\.start, range\.end\)/, 'a block is hidden, not deleted');
  assert.match(hide, /renderedTagRange\(visibleRowText\(row\)\)/, 'already-hidden blocks are not cut again');
  assert.doesNotMatch(hide, /deleteTextRange\(/, 'no destructive call remains in this pass');
  assert.doesNotMatch(scrub, /row\.matches\(MESSAGE_SELECTOR\)/, 'the message selector is not the skip rule');
  assert.equal((CONTENT.match(/scrubRenderedTags\(/g) || []).length, 4, 'defined once, called on all three passes');
});

test('every pass adopts before it scrubs', () => {
  // On Agent Mode the thinking body matches MESSAGE_SELECTOR, so a selector-based skip made the scrub a no-op
  // there; on a Direct battle the answer columns do not match, so a selector-based skip cut their tags before
  // adoption. Running after adoption is what makes the rule safe on both surfaces.
  const pairs = [
    ['adoptRawTags(root);', 'scrubRenderedTags(root);'],
    ['  adoptRawTags();', '  scrubRenderedTags();'],
    ['    adoptRawTags();', '    scrubRenderedTags();'],
  ];
  for (const [adopt, scrub] of pairs) {
    const at = CONTENT.indexOf(adopt);
    const after = CONTENT.indexOf(scrub);
    assert.ok(at > 0 && after > at, `${adopt.trim()} runs before ${scrub.trim()}`);
  }
});

test('a tag still being written is hidden from its opening tag to the end', () => {
  // The range finder only returns a complete block, on purpose: a tag without a close is a reply still being written.
  // But the pass then left it on screen until the close arrived — measured 2026-11-27, a multi-line `<dsx:shell>`
  // was visible for seconds while it streamed. Nothing follows the last tag in a reply, so the tail is hidden too.
  assert.ok(CONTENT.includes('const opening = /<dsx:[a-z][\\w-]*(?:\\s[^>]*)?>/i.exec(pending);'));
  assert.ok(CONTENT.includes('if (opening) hideTextRange(row, opening.index, pending.length);'));
  assert.equal(range(SHELL.replace('</dsx:shell>', '')), null, 'the finder still refuses an unclosed block');
});
