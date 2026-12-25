'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createAdoptIdFactory, toolRowIndex, toolFingerprint, toolCallCount } = require('../../extension/lib/adopt-ids.js');
const CONTENT = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'content.js'), 'utf8');
const PAGE_HOOK = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'page-hook.js'), 'utf8');

test('adopted call ids are stable for a message and distinct across messages', () => {
  const firstPage = createAdoptIdFactory('page-one');
  const afterReload = createAdoptIdFactory('page-two');

  const first = firstPage({ messageId: 'chat-message-abc', rowIndex: 0, sequence: 1 });
  const replay = afterReload({ messageId: 'chat-message-abc', rowIndex: 0, sequence: 1 });

  assert.equal(first, 'chat-message-abc-1');
  assert.equal(replay, first, 'the same stored message keeps its id after a reload');
  assert.notEqual(firstPage({ messageId: 'chat-message-def', rowIndex: 0, sequence: 2 }), first);
  assert.notEqual(firstPage({ messageId: 'chat-message-abc', rowIndex: 1, sequence: 3 }), first);
});

test('tool-row ids ignore unrelated prose rows added during a rerender', () => {
  const factory = createAdoptIdFactory('page-one');
  const prose = {};
  const insertedProse = {};
  const firstCallRow = { hasCall: true };
  const secondCallRow = { hasCall: true };
  const before = [prose, firstCallRow, secondCallRow];
  const after = [insertedProse, prose, firstCallRow, secondCallRow];
  const isCallRow = (row) => row.hasCall === true;

  const beforeIndex = toolRowIndex(before, secondCallRow, isCallRow);
  const afterIndex = toolRowIndex(after, secondCallRow, isCallRow);
  assert.equal(beforeIndex, 1);
  assert.equal(afterIndex, beforeIndex, 'a thought/prose row must not change the recovered call identity');
  assert.equal(
    factory({ messageId: 'chat-message-abc', rowIndex: beforeIndex, sequence: 2 }),
    factory({ messageId: 'chat-message-abc', rowIndex: afterIndex, sequence: 4 }),
  );
});

test('the same adopted call keeps its id when Arena changes the tool-row position', () => {
  const factory = createAdoptIdFactory('page-one');
  const fingerprint = toolFingerprint('<dsx:read path="src/index.js"></dsx:read>');
  const before = factory({ messageId: 'chat-message-abc', rowIndex: 1, fingerprint, occurrence: 0 });
  const after = factory({ messageId: 'chat-message-abc', rowIndex: 4, fingerprint, occurrence: 0 });

  assert.equal(after, before, 'the DOM position cannot mint a new id for the same recovered tag');
  assert.notEqual(
    factory({ messageId: 'chat-message-abc', rowIndex: 1, fingerprint: toolFingerprint('<dsx:read path="src/other.js"></dsx:read>'), occurrence: 0 }),
    before,
    'a different tag in the same message still gets its own id',
  );
});

test('tool fingerprints ignore surrounding assistant prose but retain tool markup', () => {
  const tag = '<dsx:read path="src/index.js"></dsx:read>';
  assert.equal(toolFingerprint(`thinking text ${tag} trailing text`), toolFingerprint(`updated prose ${tag}`));
  assert.notEqual(toolFingerprint(tag), toolFingerprint('<dsx:read path="src/other.js"></dsx:read>'));
  assert.equal(toolFingerprint('ordinary assistant prose'), '');
});

test('tool-call counts provide stable offsets across stored message rows', () => {
  assert.equal(toolCallCount('<dsx:read path="a.txt"></dsx:read><dsx:glob>*.js</dsx:glob>'), 2);
  assert.equal(toolCallCount('plain assistant prose'), 0);
});

test('rows without a site message id use a page-scoped fallback', () => {
  const firstPage = createAdoptIdFactory('page-one');
  const secondPage = createAdoptIdFactory('page-two');

  assert.equal(firstPage({ sequence: 1 }), 'page-one-1');
  assert.notEqual(firstPage({ sequence: 1 }), secondPage({ sequence: 1 }));
});

test('invalid site message ids cannot escape into tool ids', () => {
  const next = createAdoptIdFactory('page-safe');
  assert.equal(next({ messageId: 'bad id', rowIndex: 0, sequence: 2 }), 'page-safe-2');
});

test('the content script derives recovered ids from the page message identity', () => {
  assert.match(CONTENT, /row\.closest\('\[data-chat-message-id\], \[id\^="chat-message-"\]'\)/);
  assert.match(CONTENT, /nextAdoptId\(\{ \.\.\.identity, sequence: \+\+adoptSeq \}\)/, 'the unstable path still mints one');
  assert.match(CONTENT, /globalThis\.DsxAdoptIds\.stableAdoptId\(identity\)/, 'a named message is asked for by id');
  assert.match(CONTENT, /adoptedIds\.has\(stableId\)/);
  assert.match(PAGE_HOOK, /alignedMessageId \? `\$\{alignedMessageId\}-\$\{offset \+ count\}` : `adopted-\$\{adoptId\}-\$\{count\}`/);
});

test('history-recovered calls close their result batch after scanning', () => {
  assert.match(PAGE_HOOK, /type: 'adopt-end', adoptId, ids: adoptedCallIds, sessionId/);
  assert.match(CONTENT, /case 'adopt-end':[\s\S]*turn\.closed = true;[\s\S]*flushTurn\(\);/);
});

test('history adoption carries the original message id and call offset on a site that names its calls that way', () => {
  // The site says whether its live ids are `<message-id>-<ordinal>`; the shared file no longer names one.
  assert.match(CONTENT, /messageId: provider\.adoptIdentity === 'message-offset' \? identity\.messageId : ''/);
  assert.match(CONTENT, /callOffset: provider\.adoptIdentity === 'message-offset' \? identity\.callOffset : null/);
  assert.match(CONTENT, /callOffset[\s\S]*globalThis\.DsxAdoptIds\.toolCallCount/);
});
