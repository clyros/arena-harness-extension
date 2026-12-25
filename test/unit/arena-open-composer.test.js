'use strict';

// Arena ends a task with "Was this task successful?" and leaves the composer inert behind that card. The sender has to
// get past it to deliver a result, and the two ways past it do opposite things: dismissing the card closes the run,
// while "Keep working" starts another one. Delivering by resuming races the run the result belongs to, so the dismiss
// is tried first and the resume is kept as the fallback — the behaviour that shipped before this change.

const { test } = require('node:test');
const assert = require('node:assert');

function button(label, onClick) {
  return {
    innerText: label,
    textContent: label,
    getAttribute: () => null,
    getClientRects: () => [{}],
    click: onClick || (() => {}),
  };
}

// A document that answers only what openComposer asks: the buttons on screen, and the composer's editor.
function documentWith(buttons, { editorUnlocked, cardText = '' }) {
  let unlocked = false;
  return {
    body: { innerText: cardText },
    querySelectorAll: (selector) => (selector.includes('button') ? buttons(() => unlocked) : []),
    querySelector: (selector) => (selector.includes('contenteditable')
      ? (unlocked ? { getAttribute: () => null, closest: () => null, getClientRects: () => [{}] } : null)
      : null),
    unlock: () => { unlocked = editorUnlocked; },
  };
}

function withArena(document, run) {
  const saved = { fetch: globalThis.fetch, location: globalThis.location, document: globalThis.document, warn: console.warn };
  globalThis.DsxArenaStream = require('../../extension/providers/arena/stream.js');
  globalThis.fetch = async () => new Response('{}');
  globalThis.location = { href: 'https://arena.ai/agent/01a1e891-00d9-7c46-8e3d-8614a57c2333' };
  globalThis.document = document;
  const Arena = require('../../extension/providers/arena/net.js');
  return Promise.resolve().then(() => run(Arena)).finally(() => {
    globalThis.fetch = saved.fetch;
    globalThis.location = saved.location;
    globalThis.document = saved.document;
    console.warn = saved.warn;
  });
}

const core = { emit() {}, post() {}, streamStarted() {}, streamEnded() {}, rewritePrompt: (request, prompt) => prompt };

test('the review card is dismissed before the run is resumed', async () => {
  const clicked = [];
  const document = documentWith((isUnlocked) => [
    button('Close review panel', () => { clicked.push('close'); document.unlock(); }),
    button('Keep working', () => clicked.push('keep')),
  ], { editorUnlocked: true });

  await withArena(document, (Arena) => {
    const net = Arena.install(core);
    assert.equal(net.openComposer(), true);
  });
  assert.deepEqual(clicked, ['close'], 'the resume control is never pressed when dismissing works');
});

test('the resume control is the fallback when dismissing leaves the composer shut', async () => {
  const clicked = [];
  const document = documentWith(() => [
    button('Close review panel', () => clicked.push('close')),
    button('Keep working', () => clicked.push('keep')),
  ], { editorUnlocked: false });

  await withArena(document, (Arena) => {
    const net = Arena.install(core);
    assert.equal(net.openComposer(), true);
  });
  assert.deepEqual(clicked, ['close', 'keep'], 'a card that only hides is still answered the old way');
});

test('a card with neither control is reported once, with the labels it did offer', async () => {
  const warnings = [];
  console.warn = (line) => warnings.push(line);
  const document = documentWith(() => [button('Retry'), button('Copy')], { editorUnlocked: false, cardText: 'Which response was better? Keep working' });

  await withArena(document, (Arena) => {
    const net = Arena.install(core);
    assert.equal(net.openComposer(), false);
    net.openComposer();
  });
  assert.equal(warnings.length, 1, 'one line per page, not one per attempt');
  assert.match(warnings[0], /Retry \| Copy/, 'the labels are what makes the report useful');
});

test('nothing is reported when there is no card on the page', async () => {
  // The note is evidence for a stuck result, not a log of every load: with no card, the labels it would print are the
  // page's own buttons, which is what filled the Errors page.
  const warnings = [];
  console.warn = (line) => warnings.push(line);
  const document = documentWith(() => [button('Mode Agent'), button('Stop generating')], { editorUnlocked: true });

  await withArena(document, (Arena) => {
    const net = Arena.install(core);
    net.openComposer();
  });
  assert.equal(warnings.length, 0, 'no card, nothing to report');
});

test('openComposer skips disabled Skip buttons and clicks an enabled comparison Skip control', async () => {
  const clicked = [];
  const disabledSkip = { ...button('Skip', () => clicked.push('disabled')), disabled: true };
  const enabledSkip = { ...button('Skip', () => clicked.push('enabled')), disabled: false };
  const document = documentWith(() => [disabledSkip, enabledSkip], { editorUnlocked: false });

  await withArena(document, (Arena) => {
    const net = Arena.install(core);
    assert.equal(net.openComposer(), true);
  });
  assert.deepEqual(clicked, ['enabled']);
});
