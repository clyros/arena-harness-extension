'use strict';

// Measured live 2026-11-29 in the FIRST reply of a Linear agent job ("Now do an inspection and suggest
// improvements"): two identical "Read background.js" cards, 31 ms and 33 ms. The row's text was
//   <dsx:read path="background.js" ></dsx:<dsx:read path="background.js" ></dsx:read>
// Linear's renderer joined the tail of one streaming snapshot to the head of the next. That string was not
// recognised as a merge, so it was adopted as a literal call: `toolFingerprint` hashed the whole
// concatenation, minted a second stable id, and the same read ran twice.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const EXTENSION = path.join(__dirname, '..', '..', 'extension');
const CONTENT = fs.readFileSync(path.join(EXTENSION, 'content.js'), 'utf8');
const IDS = require(path.join(EXTENSION, 'lib', 'adopt-ids.js'));

const CLEAN = '<dsx:read path="background.js" ></dsx:read>';
const MANGLED = '<dsx:read path="background.js" ></dsx:<dsx:read path="background.js" ></dsx:read>';
const MESSAGE_ID = 'ecaab514-61db-4396-8098-c1bc017f6f63';

function helpers() {
  const start = CONTENT.indexOf('  function recoverLiteralReads(');
  const end = CONTENT.indexOf('  function adoptRawTags(', start);
  assert.ok(start > 0 && end > start, 'the payload helpers remain extractable');
  const box = { String, RegExp, Set, Map };
  vm.createContext(box);
  vm.runInContext(CONTENT.slice(start, end), box);
  return box;
}

test('a truncated closing tag joined to the next snapshot is detected as a merge', () => {
  const box = helpers();
  assert.equal(box.mergedTagSyntax(MANGLED), 'merged');
  assert.equal(box.mergedTagSyntax(CLEAN), null, 'the clean snapshot is still a valid call');
  assert.equal(box.mergedTagSyntax(CLEAN + CLEAN), null, 'consecutive sibling reads are legitimate');
  assert.equal(
    box.mergedTagSyntax('<dsx:edit path="a"><dsx:old>x</dsx:old><dsx:new>y</dsx:new></dsx:edit>'),
    null,
    'nested edit parts are legitimate',
  );
});

test('the broken row recovers exactly one clean read', () => {
  const box = helpers();
  assert.equal(box.recoverLiteralReads(MANGLED), CLEAN);
});

test('the recovered row and the clean row share one stable adoption id', () => {
  const box = helpers();
  const recovered = box.recoverLiteralReads(MANGLED);
  assert.equal(IDS.toolFingerprint(MANGLED), '29_ukcowcz0ymjt', 'the concatenation alone would mint a second id');
  assert.equal(IDS.toolFingerprint(recovered), IDS.toolFingerprint(CLEAN));
  const idOf = (text) => IDS.stableAdoptId({
    messageId: MESSAGE_ID,
    fingerprint: IDS.toolFingerprint(text),
    occurrence: 0,
  });
  assert.equal(idOf(recovered), idOf(CLEAN));
});

// Runs the real adoption loop over one row, with the rest of the page stubbed. This is the shape that made
// the duplicate: a row already adopted from its clean snapshot is re-rendered with the concatenated text.
function adoptionHarness(rowText, adoptedIds, messageId = MESSAGE_ID) {
  // Only the loop and its small DOM helper are loaded; the payload helpers and the repair are injected so the
  // harness can count the nudge instead of needing the whole page world.
  const start = CONTENT.indexOf('function createPayloadTracker(tagsOf)');
  const end = CONTENT.indexOf('  function isResultMarkerText(', start);
  assert.ok(start > 0 && end > start, 'the adoption loop remains extractable');
  const real = helpers();
  const posted = [];
  let nudges = 0;
  const row = {
    textContent: rowText,
    dataset: {},
    previousElementSibling: null,
    querySelector: () => null,
    closest: () => null,
    classList: { add() {}, remove() {} },
    parentElement: { insertBefore() {} },
  };
  const box = {
    String, RegExp, Set, Map, Boolean, Number, JSON, Date,
    transportInterrupted: false,
    adoptionPassOpen: () => true,
    ui: { messages: { selector: '.row', toolTextOf: (r) => r.textContent, adopt: true } },
    document: {
      querySelectorAll: () => [row],
      createElement: () => ({ className: '', querySelector: () => null }),
    },
    collectResultText: () => '',
    adoptionEligibility: () => () => true,
    isComposerNode: () => false,
    isUserMessageRow: () => false,
    interruptedMessageIds: new Set(),
    messageIdOf: () => messageId,
    hideCallText: () => {},
    adoptMessageIdentity: (_row, _selector, text) => ({
      messageId,
      callOffset: 0,
      fingerprint: IDS.toolFingerprint(text),
      occurrence: 0,
    }),
    DsxAdoptIds: IDS,
    adoptedIds,
    adoptBlocks: new Map(),
    nextAdoptId: IDS.createAdoptIdFactory('fixture'),
    adoptSeq: 0,
    adoptedTexts: new Set(),
    postToPage: (message) => posted.push(message),
    chatSessionId: () => 'chat-a',
    provider: { id: 'arena', adoptIdentity: 'message-offset' },
    answerMangledReply: () => { nudges += 1; },
    recoverLiteralReads: real.recoverLiteralReads,
    mergedTagSyntax: real.mergedTagSyntax,
  };
  vm.createContext(box);
  vm.runInContext(`${CONTENT.slice(start, end)}\nthis.adoptRawTags = adoptRawTags;`, box);
  box.adoptRawTags(null);
  return { posted, get nudges() { return nudges; }, row, adopt: () => box.adoptRawTags(null) };
}

test('a re-render of an adopted read does not run it a second time', () => {
  const firstId = IDS.stableAdoptId({ messageId: MESSAGE_ID, fingerprint: IDS.toolFingerprint(CLEAN), occurrence: 0 });
  const { posted, nudges } = adoptionHarness(MANGLED, new Set([firstId]));
  assert.equal(posted.length, 0, 'no second adopt-text goes to the page world');
  assert.equal(nudges, 0, 'and no rewrite nudge makes the model write it again');
});

test('the first sighting still adopts one clean read and answers the broken payload once', () => {
  const { posted, nudges, row } = adoptionHarness(MANGLED, new Set());
  assert.equal(posted.length, 1, 'exactly one call');
  assert.equal(posted[0].text, CLEAN, 'the canonical tag is what runs, not the concatenation');
  assert.equal(nudges, 1, 'the model is told once to rewrite the dropped half');
  assert.equal(row.dataset.dsxPayloadRecovered, '1');
});

test('the mangled-row repair does not tell the model to repeat a read that already ran', () => {
  const repair = CONTENT.slice(CONTENT.indexOf('const MANGLED_OUTPUT = {'), CONTENT.indexOf('function createPayloadTracker('));
  assert.match(repair, /do not repeat a call whose result you already have/i);
  assert.doesNotMatch(repair, /so that call did not run/i, 'the salvaged read did run');
  assert.match(repair, /write it again as ONE complete tag/i, 'the dropped part still gets a rewrite path');
});

test('the identity is computed from the canonical text before a mangled row is answered', () => {
  const loop = CONTENT.slice(CONTENT.indexOf('  function adoptRawTags('), CONTENT.indexOf('  function isResultMarkerText('));
  assert.match(loop, /text = mangled \? \(recoverLiteralReads\(text\) \|\| ''\) : literal;/);
  assert.match(loop, /const identity = adoptMessageIdentity\(row, selector, text\);/);
  assert.match(loop, /if \(stableId && adoptedIds\.has\(stableId\)\)/);
  assert.match(loop, /if \(mangled\) \{/);
  assert.ok(
    loop.indexOf('const identity = adoptMessageIdentity') < loop.indexOf('if (mangled) {'),
    'the already-adopted guard runs before the rewrite nudge can fire',
  );
});

test('a recovered read is not repeated when its clean snapshot arrives', () => {
  const h = adoptionHarness(MANGLED, new Set());
  h.row.textContent = CLEAN;
  h.adopt();
  assert.equal(h.posted.length, 1);
  assert.equal(h.nudges, 1);
});

test('a later complete call is admitted without repeating a salvaged read', () => {
  const h = adoptionHarness(MANGLED, new Set());
  const next = '<dsx:shell timeout="10">echo ready</dsx:shell>';
  h.row.textContent = CLEAN + '\n' + next;
  h.adopt();
  assert.equal(h.posted.length, 2);
  assert.equal(h.posted[1].text, next);
  assert.equal(h.posted[1].messageId, MESSAGE_ID);
  assert.equal(h.posted[1].callOffset, 1, 'the shell gets the second call ID in the page hook');
  h.adopt();
  assert.equal(h.posted.length, 2);
});

test('a rejected partial edit does not permanently suppress its completed snapshot', () => {
  const open = '<dsx:edit path="background.js">';
  const complete = open + '<dsx:old >before</dsx:old><dsx:new >after</dsx:new></dsx:edit>';
  const h = adoptionHarness(open + open + 'partial', new Set());
  h.adopt();
  assert.equal(h.posted.length, 0);
  assert.equal(h.nudges, 1);
  h.row.textContent = complete;
  h.adopt();
  assert.equal(h.posted.length, 1);
  assert.equal(h.posted[0].text, complete);
  h.adopt();
  assert.equal(h.posted.length, 1);
});

for (const messageId of [MESSAGE_ID, '']) {
  test('an appended identical read runs once ' + (messageId ? 'with a message ID' : 'in an anonymous Direct row'), () => {
    const h = adoptionHarness(CLEAN, new Set(), messageId);
    h.row.textContent = CLEAN + '\n' + CLEAN;
    h.adopt();
    assert.equal(h.posted.length, 2);
    assert.equal(h.posted[1].text, CLEAN);
    assert.notEqual(h.posted[0].adoptId, h.posted[1].adoptId);
    h.adopt();
    assert.equal(h.posted.length, 2);
  });
}
