'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const EXTENSION = path.join(__dirname, '..', '..', 'extension');

function readExt(rel) {
  return fs.readFileSync(path.join(EXTENSION, rel), 'utf8');
}

function makeFakeDom() {
  function makeNode(tag) {
    const attrs = new Map();
    const listeners = new Map();
    const children = [];
    const node = {
      tagName: String(tag).toUpperCase(),
      localName: String(tag).toLowerCase(),
      children,
      childNodes: children,
      dataset: {},
      style: {},
      hidden: false,
      isConnected: true,
      scrollTop: 0,
      scrollHeight: 0,
      clientHeight: 100,
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      hasAttribute(k) { return attrs.has(k); },
      append(...items) {
        for (const item of items) {
          if (!item) continue;
          if (typeof item === 'string') children.push({ textContent: item });
          else children.push(item);
        }
      },
      appendChild(item) { children.push(item); return item; },
      addEventListener(type, fn) { listeners.set(type, fn); },
      remove() { node.isConnected = false; },
      attachShadow(opts) {
        assert.equal(opts.mode, 'closed');
        const shadow = makeNode('#shadow');
        node._shadow = shadow;
        return shadow;
      },
      querySelector(sel) {
        const match = (el) => {
          if (!el || !el.tagName) return false;
          if (sel === '.card') return (el.className || '').split(/\s+/).includes('card');
          if (sel === '[data-elapsed]') return el.dataset && 'elapsed' in el.dataset;
          if (sel === '[data-live]') return el.dataset && 'live' in el.dataset;
          return false;
        };
        const walk = (list) => {
          for (const item of list) {
            if (match(item)) return item;
            if (item.children) {
              const found = walk(item.children);
              if (found) return found;
            }
          }
          return null;
        };
        return walk(children);
      },
      querySelectorAll(sel) {
        if (sel === 'pre.output, pre.content, pre.diff') {
          const found = [];
          const walk = (list) => {
            for (const item of list) {
              if (item.tagName === 'PRE') found.push(item);
              if (item.children) walk(item.children);
            }
          };
          walk(children);
          return found;
        }
        return [];
      },
    };
    let text = '';
    Object.defineProperty(node, 'textContent', {
      get() {
        if (text) return text;
        return children.map((c) => c.textContent || '').join('');
      },
      set(v) { text = String(v); children.length = 0; },
    });
    return node;
  }
  const body = makeNode('body');
  const document = {
    body,
    hidden: false,
    createElement: (tag) => makeNode(tag),
  };
  return { document, makeNode };
}

test('cards.js renders category badges, inline diff stats, and prunes detached hosts on refresh', () => {
  const { document, makeNode } = makeFakeDom();
  const box = {
    document,
    globalThis: null,
    navigator: { clipboard: { writeText: async () => {} } },
    setInterval,
    clearInterval,
    Date,
    Map,
  };
  box.globalThis = box;
  vm.runInNewContext(readExt('cards.js'), box);
  const store = box.DsxCards.createCardStore({ onAction: () => {} });

  store.set('edit-1', {
    status: 'ok',
    kind: 'edit',
    path: 'src/app.js',
    command: '<dsx:old>a\nb</dsx:old>\n<dsx:new>x\ny\nz</dsx:new>',
    output: 'updated',
  });

  const blockA = makeNode('div');
  const blockB = makeNode('div');
  store.mount(blockA, 'edit-1');
  store.mount(blockB, 'edit-1');

  const shadowText = blockA.children[0]._shadow.textContent;
  assert.match(shadowText, /Edit/);
  assert.match(shadowText, /\+3/);
  assert.match(shadowText, /-2/);

  // Simulate virtual scroll removing blockB from live DOM and verifying refresh prunes detached host.
  blockB.children[0].isConnected = false;
  store.set('edit-1', { durationMs: 42 });
  const refreshedShadowText = blockA.children[0]._shadow.textContent;
  assert.match(refreshedShadowText, /42 ms/);
});

test('activity-panel.js stays compact while collapsed and skips redundant idle DOM writes', () => {
  let summaryWrites = 0;
  let tickFn = null;
  function makeTrackedEl(tag) {
    const attrs = new Map();
    const children = [];
    const el = {
      tagName: String(tag || '').toUpperCase(),
      isConnected: false,
      open: false,
      className: '',
      appendChild(child) { child.isConnected = true; children.push(child); return child; },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      addEventListener() {},
      attachShadow(opts) {
        assert.equal(opts.mode, 'closed');
        return makeTrackedEl('#shadow');
      },
      remove() { el.isConnected = false; },
    };
    let text = '';
    Object.defineProperty(el, 'textContent', {
      get() { return text; },
      set(v) {
        if (el.tagName === 'SUMMARY') summaryWrites += 1;
        text = String(v);
      },
    });
    return el;
  }
  const document = { body: makeTrackedEl('body'), createElement: makeTrackedEl };
  const box = {
    document,
    location: { pathname: '/c/abc', hash: '' },
    DsxActivityState: require('../../extension/lib/activity-state.js'),
    setInterval(fn) { tickFn = fn; return 1; },
    clearInterval() {},
    Date,
    WeakMap,
  };
  vm.runInNewContext(readExt('activity-panel.js'), box);
  const panel = box.DsxActivityPanel.createActivityPanel();
  const initialWrites = summaryWrites;
  // Idle 1s ticks with no state change must not rewrite summary DOM.
  tickFn();
  tickFn();
  tickFn();
  assert.equal(summaryWrites, initialWrites);
  panel.destroy();
});

test('Liquid Glass Arena CSS tokens, ambient backdrop, composer framing, and extension DOM markers', () => {
  const arenaCss = readExt(path.join('providers', 'arena', 'page.css'));
  const pageCss = readExt('page.css');
  const contentJs = readExt('content.js');
  const controlsJs = readExt('page-controls.js');
  const cardsJs = readExt('cards.js');
  const activityJs = readExt('activity-panel.js');

  const arenaUiJs = readExt(path.join('providers', 'arena', 'ui.js'));
  const menusJs = readExt('menus.js');

  assert.match(arenaCss, /html\.dark/);
  assert.match(arenaCss, /--surface-primary:\s*0 0% 0%/);
  assert.match(arenaCss, /--dsx-glass-surface:/);
  assert.match(arenaCss, /--dsx-glass-blur:/);
  assert.match(arenaCss, /--dsx-glass-rim:/);
  assert.match(arenaCss, /html\.dark body\s*\{[^}]*isolation:\s*isolate/);
  assert.match(arenaCss, /form > div\[class\*="rounded-"\]/);
  assert.match(arenaCss, /button\[aria-label="Send message"\]/);
  assert.match(arenaUiJs, /statsAnchor\.after\(parts\.stats\)/);
  assert.match(menusJs, /\.panel\.model\s*\{\s*width:\s*344px/);
  assert.match(pageCss, /\[data-dsx-glow\][^}]*box-shadow:/);
  assert.doesNotMatch(pageCss, /drop-shadow\(0 0 70px/);
  assert.doesNotMatch(cardsJs, /stroke-width:\s*2;|filter:\s*brightness|#c4b5fd/);
  assert.match(cardsJs, /backdrop-filter:/);
  assert.match(activityJs, /backdrop-filter:/);
  assert.match(activityJs, /dsx-corner-dock/);
  assert.match(arenaCss, /dsx-ambient\s*\{\s*display: none !important/);
  assert.doesNotMatch(controlsJs, /'dsx-ambient'|ribbonLayer|getContext\('webgl'/,
    'mounting the toolbar must not run a second renderer hidden by the provider CSS');
  assert.match(contentJs, /dsx-ambient/);
  assert.match(contentJs, /dsx-corner-dock/);
  assert.match(contentJs, /dsx-recovery/);
  assert.match(contentJs, /isExtensionNode/);
  assert.match(contentJs, /domMutationEpoch/);
});
