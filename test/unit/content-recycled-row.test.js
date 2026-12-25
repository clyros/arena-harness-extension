'use strict';

// Linear recycles a row's editor node for another message as its list scrolls, and every attribute we set on the node
// comes along with it. Measured live 2026-11-26 in "Run Node.js tests": the person's own "Do node test or npm run test"
// was invisible, hidden under `data-dsx-result-marker=1` left by a result message that had used the node before. The
// same shape hit an adopted reply the day before. So the authority is the message id, not the node.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const CONTENT = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'content.js'), 'utf8');
const IDS = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'lib', 'adopt-ids.js'), 'utf8');

test('a result message is remembered by its id, not by an attribute on the node', () => {
  assert.ok(CONTENT.includes('const resultMessageIds = new Set();'));
  assert.ok(CONTENT.includes('const ours = looksLikeResult || Boolean(id && resultMessageIds.has(id));'));
  assert.ok(CONTENT.includes('if (id) resultMessageIds.add(id);'));
});

test('a marker on a node that is not a result any more is cleared, and the row shown again', () => {
  const body = CONTENT.slice(CONTENT.indexOf('function hideResultMessages'), CONTENT.indexOf('function sweepStoredMarkers'));
  assert.ok(body.includes('if (message.dataset.dsxResultMarker) {'), 'only the leftover case reaches this');
  assert.ok(body.includes('delete message.dataset.dsxResultMarker;'));
  assert.ok(body.includes("owner.classList.remove('dsx-hidden')"));
});

test('adoption asks the id set, not the attribute', () => {
  assert.ok(CONTENT.includes('const stableId = globalThis.DsxAdoptIds.stableAdoptId(identity);'));
  assert.ok(CONTENT.includes('if (stableId && adoptedIds.has(stableId)) {'));
  // The block is only moved when it is not already in place: re-inserting it every pass is churn the list sees.
  assert.ok(CONTENT.includes('existingBlock.nextElementSibling !== row'));
});

test('the id builder is the same string the factory would have made', () => {
  assert.ok(IDS.includes('function stableAdoptId({ messageId, fingerprint, occurrence } = {}) {'));
  const AdoptIds = require('../../extension/lib/adopt-ids.js');
  const identity = { messageId: 'b1df13d8-77ec-400e-a212-c6cd03807353', fingerprint: '3q_1abc', occurrence: 0 };
  const factory = AdoptIds.createAdoptIdFactory('nonce');
  assert.equal(AdoptIds.stableAdoptId(identity), factory(identity));
  assert.equal(AdoptIds.stableAdoptId({ messageId: '', fingerprint: 'x' }), '', 'no message, no stable id');
});

test('an adopted row that no longer holds a tag is shown again', () => {
  // Measured 2026-11-27: a `<dsx:read path="…ui.html">` row was rewritten into "The UI uses a dark glassmorphism
  // design…" and stayed at height 0 with the read's card above it. Adoption only runs while a turn is live, so the
  // release lives in the pass that runs on every mutation.
  assert.ok(CONTENT.includes('function releaseStaleAdoption(root)'));
  assert.ok(CONTENT.includes("if (/<dsx:[a-z]/i.test(row.textContent || '')) continue;"), 'the tag still in the text is the one case to leave alone');
  assert.ok(CONTENT.includes('releaseStaleAdoption(root);'), 'wired into the mutation pass');
  assert.ok(CONTENT.includes('releaseStaleAdoption();'), 'and into the first pass');
});

test('a row hidden for being empty is shown again when it has words', () => {
  // Measured 2026-11-27: "The UI uses a dark glassmorphism design…" sat at height 0 under the read's card. The site
  // fills a message after the fact, so an empty row is a moment, not a verdict.
  assert.ok(CONTENT.includes('if (row.dataset.dsxEmptyAnswer) {'));
  assert.ok(CONTENT.includes('delete row.dataset.dsxEmptyAnswer;'));
  assert.ok(CONTENT.includes("row.dataset.dsxEmptyAnswer = '1';"), 'and every hide leaves the mark that allows the release');
  // A tag row is hidden on purpose: its card is what shows. The first version of the release put the raw tag back on
  // screen under its own card — measured 2026-11-27, `<dsx:read path="…ui.js">` visible beneath "✓ Read …".
  const body = CONTENT.slice(CONTENT.indexOf('function hideEmptyAnswerRows'), CONTENT.indexOf('function scrubRenderedTodos'));
  assert.ok(body.includes("if (/<dsx:[a-z]/i.test(row.textContent || '')) continue;"), 'a tag row is left hidden');
  const scrub = CONTENT.slice(CONTENT.indexOf('function scrubRenderedTags'), CONTENT.indexOf('function hideEmptyAnswerRows'));
  assert.ok(scrub.includes("row.dataset.dsxEmptyAnswer = '1'"), 'including the scrub, which used to leave no mark at all');
});
