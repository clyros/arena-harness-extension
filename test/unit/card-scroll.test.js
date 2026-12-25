'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { createAutoScroll } = require('../../extension/lib/card-scroll.js');

function makeHarness({
  scrollTop = 0,
  scrollHeight = 1400,
  clientHeight = 600,
  composerTop = null,
  cardRect = () => ({ top: 680, bottom: 760, height: 80, width: 700 }),
  reducedMotion = false,
} = {}) {
  let clock = 1000;
  const docListeners = new Map();
  const scrollerListeners = new Map();

  const scroller = {
    tagName: 'DIV',
    localName: 'div',
    scrollTop,
    scrollHeight,
    clientHeight,
    parentElement: null,
    hasAttribute: () => false,
    getBoundingClientRect: () => ({ top: 0, bottom: clientHeight, height: clientHeight, width: 900 }),
    addEventListener(type, fn) {
      scrollerListeners.set(type, fn);
    },
    removeEventListener(type) {
      scrollerListeners.delete(type);
    },
    scrollTo({ top }) {
      scroller.scrollTop = top;
      const fn = scrollerListeners.get('scroll');
      if (fn) fn({ target: scroller });
    },
  };

  const doc = {
    documentElement: { tagName: 'HTML', scrollHeight: 0, clientHeight: 0, scrollTop: 0 },
    body: { tagName: 'BODY', parentElement: null },
    addEventListener(type, fn) {
      docListeners.set(type, fn);
    },
    removeEventListener(type) {
      docListeners.delete(type);
    },
  };
  doc.scrollingElement = doc.documentElement;
  scroller.parentElement = doc.body;

  const win = {
    getComputedStyle(node) {
      return node === scroller ? { overflowY: 'auto' } : { overflowY: 'visible' };
    },
    matchMedia: () => ({ matches: reducedMotion }),
    innerHeight: clientHeight,
  };

  const card = {
    isConnected: true,
    parentElement: scroller,
    getBoundingClientRect: () => cardRect(scroller.scrollTop),
  };

  const tracker = createAutoScroll({
    win,
    doc,
    getComposerTop: composerTop === null ? null : () => composerTop,
    now: () => clock,
  });

  function scrollByUser(nextTop) {
    scroller.scrollTop = nextTop;
    const fn = scrollerListeners.get('scroll');
    if (fn) fn({ target: scroller });
  }

  function wheel(deltaY, target = card) {
    const fn = docListeners.get('wheel');
    if (fn) fn({ deltaY, target });
  }

  function touchDrag(deltaY, target = card) {
    const start = docListeners.get('touchstart');
    const move = docListeners.get('touchmove');
    const end = docListeners.get('touchend');
    if (start) start({ touches: [{ clientY: 300 }], target });
    if (move) move({ touches: [{ clientY: 300 + deltaY }], target });
    if (end) end({ target });
  }

  function key(keyName, opts = {}) {
    const fn = docListeners.get('keydown');
    if (fn) fn({ key: keyName, shiftKey: Boolean(opts.shiftKey), target: opts.target || doc.body });
  }

  return {
    tracker,
    scroller,
    card,
    advance(ms) { clock += ms; },
    scrollByUser,
    wheel,
    touchDrag,
    key,
  };
}

test('auto-scrolls scroller down to bring a running card comfortably above the composer', () => {
  // Card bottom is at 760 when scrollTop=0; composer starts at 540 -> effectiveBottom = 526.
  // Needed delta = (760 + 16) - 526 = 250.
  const h = makeHarness({
    scrollTop: 0,
    scrollHeight: 1400,
    clientHeight: 600,
    composerTop: 540,
    cardRect: (top) => ({ top: 680 - top, bottom: 760 - top, height: 80, width: 700 }),
  });

  h.tracker.follow(h.card);
  assert.equal(h.tracker.isFollowing(), true);
  assert.equal(h.scroller.scrollTop, 250);
});

test('skips scrolling when the running card is already clearly visible', () => {
  const h = makeHarness({
    scrollTop: 200,
    scrollHeight: 1400,
    clientHeight: 600,
    composerTop: 540,
    cardRect: () => ({ top: 300, bottom: 380, height: 80, width: 700 }),
  });

  h.tracker.follow(h.card);
  assert.equal(h.scroller.scrollTop, 200);
});

test('stops auto-scrolling when the user scrolls up and stays paused through subsequent tool updates', () => {
  const h = makeHarness({
    scrollTop: 400,
    scrollHeight: 1400,
    clientHeight: 600,
    composerTop: 540,
    cardRect: (top) => ({ top: 1000 - top, bottom: 1080 - top, height: 80, width: 700 }),
  });

  // Initial programmatic follow scrolls down from 400 -> 570.
  h.tracker.follow(h.card);
  assert.equal(h.scroller.scrollTop, 570);
  assert.equal(h.tracker.isFollowing(), true);

  // User scrolls up slightly (without even touching wheel/keys — e.g. scrollbar drag).
  h.advance(50);
  h.scrollByUser(520);
  assert.equal(h.tracker.isFollowing(), false);

  // Even as more output grows below, viewport stays where the user left it.
  h.scroller.scrollHeight = 1800;
  h.tracker.follow(h.card);
  assert.equal(h.scroller.scrollTop, 520);
  assert.equal(h.tracker.isFollowing(), false);
});

test('a sidebar wheel, touch or key leaves chat following active', () => {
  const h = makeHarness();
  const sidebar = { nodeType: 1, tagName: 'ASIDE' };
  h.tracker.follow(h.card);
  h.wheel(-20, sidebar);
  h.touchDrag(40, sidebar);
  h.key('PageUp', { target: sidebar });
  assert.equal(h.tracker.isFollowing(), true);
});

test('a quick return to the bottom resumes without another scroll event', async () => {
  const h = makeHarness({ scrollTop: 800 });
  h.tracker.follow(h.card);
  h.scrollByUser(700);
  h.advance(50);
  h.scrollByUser(800);
  h.advance(200);
  await new Promise(resolve => setTimeout(resolve, 210));
  assert.equal(h.tracker.isFollowing(), true);
  h.tracker.destroy();
});

test('stops auto-scrolling immediately on upward wheel, downward touch drag, or PageUp/ArrowUp keys', () => {
  const h = makeHarness({
    scrollTop: 300,
    scrollHeight: 1400,
    clientHeight: 600,
    cardRect: (top) => ({ top: 1100 - top, bottom: 1180 - top, height: 80, width: 700 }),
  });
  h.tracker.follow(h.card);
  assert.equal(h.tracker.isFollowing(), true);

  // Wheel up pauses even on first small move near the bottom.
  h.wheel(-20);
  assert.equal(h.tracker.isFollowing(), false);

  h.tracker.reset();
  assert.equal(h.tracker.isFollowing(), true);
  h.touchDrag(25);
  assert.equal(h.tracker.isFollowing(), false);

  h.tracker.reset();
  h.key('PageUp');
  assert.equal(h.tracker.isFollowing(), false);

  // Typing ArrowUp inside the composer textarea must NOT stop auto-scroll.
  h.tracker.reset();
  h.key('ArrowUp', { target: { nodeType: 1, tagName: 'TEXTAREA' } });
  assert.equal(h.tracker.isFollowing(), true);
});

test('does not falsely resume while moving slightly up from the very bottom, and resumes when scrolled all the way down', () => {
  let cardBottomOffset = 0;
  const h = makeHarness({
    scrollTop: 800,
    scrollHeight: 1400,
    clientHeight: 600,
    composerTop: 540,
    cardRect: (top) => ({ top: 1200 - top, bottom: 1280 + cardBottomOffset - top, height: 80 + cardBottomOffset, width: 700 }),
  });
  h.tracker.follow(h.card);
  assert.equal(h.scroller.scrollTop, 800);

  // User wheels up slightly so still within 10px of maxTop (800). Must stay paused!
  h.wheel(-10);
  h.scrollByUser(790);
  assert.equal(h.tracker.isFollowing(), false);

  // Scrolls way up to read history.
  h.scrollByUser(100);
  assert.equal(h.tracker.isFollowing(), false);

  // Tries a small follow -> still paused.
  h.tracker.follow(h.card);
  assert.equal(h.scroller.scrollTop, 100);

  // Scrolls partway down (not all the way) -> still paused.
  h.advance(300);
  h.scrollByUser(700);
  assert.equal(h.tracker.isFollowing(), false);

  // Scrolls all the way down (within 16px of maxTop = 800) -> resumes auto-scroll!
  h.scrollByUser(792);
  assert.equal(h.tracker.isFollowing(), true);

  // Now new output pushes card below bottom -> follows automatically again!
  h.scroller.scrollHeight = 1600;
  cardBottomOffset = 200;
  h.tracker.follow(h.card);
  assert.equal(h.scroller.scrollTop > 792, true);
});

test('cards.js triggers onRunningHost on mount, transition to running, and appendOutput — never on done cards', () => {
  const cardsSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'cards.js'), 'utf8');
  const makeNode = (tag) => {
    const children = [];
    return {
      tagName: String(tag).toUpperCase(),
      children,
      childNodes: children,
      dataset: {},
      style: {},
      isConnected: true,
      scrollTop: 0,
      scrollHeight: 100,
      clientHeight: 100,
      setAttribute() {},
      append(...xs) { children.push(...xs.filter(Boolean)); },
      appendChild(x) { children.push(x); return x; },
      addEventListener() {},
      remove() {},
      attachShadow() { return makeNode('#shadow'); },
      querySelector(sel) {
        if (sel === '[data-live]') {
          const walk = (xs) => xs.find((c) => c?.dataset && 'live' in c.dataset) || xs.map((c) => c?.children && walk(c.children)).find(Boolean) || null;
          return walk(children);
        }
        return null;
      },
      querySelectorAll: () => [],
    };
  };
  const followed = [];
  const doc = { createElement: makeNode };
  const box = { document: doc, Date, setInterval: () => 1, clearInterval() {} };
  vm.runInNewContext(cardsSrc, box);
  const store = box.DsxCards.createCardStore({
    onAction() {},
    onRunningHost: (host, tool) => followed.push({ host, status: tool.status }),
  });

  const block = makeNode('div');
  store.set('t1', { kind: 'shell', command: 'echo hi', status: 'queued' });
  store.mount(block, 't1');
  assert.equal(followed.length, 0, 'queued mount does not trigger auto-scroll');

  store.set('t1', { status: 'running', startedAt: Date.now() });
  assert.equal(followed.length, 1, 'transition to running triggers auto-scroll');

  store.appendOutput('t1', 'line 1\n');
  assert.equal(followed.length, 2, 'live output on running card triggers auto-scroll');

  store.set('t1', { status: 'done', code: 0, durationMs: 12 });
  assert.equal(followed.length, 2, 'done card does not trigger auto-scroll');

  const block2 = makeNode('div');
  store.set('t2', { kind: 'shell', command: 'dir', status: 'running', startedAt: Date.now() });
  store.mount(block2, 't2');
  assert.equal(followed.length, 3, 'mounting an already-running card triggers auto-scroll');
});
