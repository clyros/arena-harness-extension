'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { packageFiles } = require('../../installer/package-files.js');
const manifest = require('../../extension/manifest.json');
const options = require('../../extension/appearance/options.js');
const script = fs.readFileSync(require.resolve('../../extension/appearance/runtime.js'), 'utf8');

// Drive page load, idle work and DOM hydration independently of wall-clock timing.
function queue() {
  const jobs = new Set();
  return {
    add(fn) { jobs.add(fn); return fn; },
    cancel(fn) { jobs.delete(fn); },
    flush() { for (const fn of [...jobs]) { jobs.delete(fn); fn(); } },
    get size() { return jobs.size; },
  };
}

function openPage(prefs = {}, { hidden = false, reduced = false } = {}) {
  const frames = queue(), timers = queue(), idle = queue(), observers = [];
  const page = { frames, timers, idle, contexts: 0, scans: 0 };
  function element() {
    const attrs = new Map();
    return Object.assign(new EventTarget(), {
      style: {}, isConnected: true, classList: { contains: name => name === 'dark' },
      closest: () => null, matches: () => true, appendChild() {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 900, height: 600 }),
      hasAttribute: key => attrs.has(key), getAttribute: key => attrs.get(key) ?? null,
      setAttribute: (key, value) => attrs.set(key, value), removeAttribute: key => attrs.delete(key),
      getContext() { page.contexts++; return null; },
      prepend(layer) { layer.parentElement = this; page.layer = layer; },
      remove() { this.isConnected = false; },
    });
  }
  const main = element();
  const document = Object.assign(new EventTarget(), {
    documentElement: element(), body: element(), readyState: 'loading', hidden,
    createElement: element, querySelector: () => null,
    querySelectorAll(selector) {
      if (selector !== 'main,[role="main"]') return [];
      page.scans++;
      return [main];
    },
  });
  const window = Object.assign(new EventTarget(), {
    CSS: { supports: () => true }, navigation: new EventTarget(),
    getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
    matchMedia: query => Object.assign(new EventTarget(), {
      matches: query.includes('no-preference') || (reduced && query.includes('reduced-motion')),
    }),
    MutationObserver: class {
      constructor(fn) { observers.push(fn); }
      observe() {}
      disconnect() {}
    },
    setTimeout: timers.add, clearTimeout: timers.cancel,
    requestIdleCallback: idle.add, cancelIdleCallback: idle.cancel,
    requestAnimationFrame: frames.add, cancelAnimationFrame: frames.cancel,
  });
  window.top = window;
  let receive;
  const chrome = {
    runtime: { getURL: path => 'chrome-extension://fixture/' + path },
    storage: {
      local: { get(key, callback) { receive = () => callback({ [key]: prefs }); } },
      onChanged: { addListener(fn) {
        page.change = newValue => fn({ obsidianStudioVisualPrefsV1: { newValue } }, 'local');
      } },
    },
  };
  vm.runInNewContext(script, { window, document, chrome });
  receive();
  page.load = () => { document.readyState = 'complete'; window.dispatchEvent(new Event('load')); };
  page.visible = () => { document.hidden = false; document.dispatchEvent(new Event('visibilitychange')); };
  page.mutate = () => observers[0]([{ type: 'childList', target: main }]);
  return page;
}

test('the default backdrop stays on the still frame and batches hydration scans', () => {
  const page = openPage();
  assert.match(page.layer.style.backgroundImage, /still\.webp/);
  assert.equal(page.timers.size, 0);
  const before = page.scans;
  for (let i = 0; i < 120; i++) page.mutate();
  assert.equal(page.scans, before);
  assert.equal(page.frames.size, 1);
  page.frames.flush();
  assert.equal(page.scans, before + 1);
  page.load();
  assert.equal(page.timers.size, 0);
  page.timers.flush();
  page.idle.flush();
  assert.doesNotMatch(page.layer.style.backgroundImage, /motion\.avif/);
  assert.match(page.layer.style.backgroundImage, /still\.webp/);
  assert.equal(page.idle.size, 0);
  assert.equal(page.contexts, 0);
});

test('quiet, reduced motion and hidden tabs suppress even opted-in WebGL', () => {
  for (const mode of ['quiet', 'reduced', 'hidden']) {
    const page = openPage({ interactive: true, quiet: mode === 'quiet' }, { [mode]: true });
    page.load();
    page.timers.flush();
    page.idle.flush();
    assert.equal(page.contexts, 0);
    assert.doesNotMatch(page.layer.style.backgroundImage, /motion\.avif/);
    if (mode === 'hidden') {
      page.visible();
      assert.equal(page.timers.size, 1);
    }
  }
});

test('Original skips the backdrop and cancels queued work when selected mid-load', () => {
  assert.equal(openPage({ theme: 'default' }).layer, undefined);
  const page = openPage({ interactive: true });
  page.load();
  page.timers.flush();
  page.mutate();
  assert.equal(page.idle.size, 1);
  page.change({ theme: 'default' });
  assert.equal(page.layer.isConnected, false);
  assert.equal(page.idle.size + page.frames.size, 0);
  assert.equal(page.contexts, 0);
});

test('interactive lighting is opt-in and unavailable WebGL falls back without repeated attempts', async () => {
  assert.equal(options.normalize({ theme: 'obsidian' }).interactive, false);
  const page = openPage();
  page.change(options.normalize({ interactive: true }));
  page.load();
  page.timers.flush();
  assert.equal(page.contexts, 0);
  page.idle.flush();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.contexts, 1);
  assert.match(page.layer.style.backgroundImage, /motion\.avif/);
  page.visible();
  assert.equal(page.timers.size, 0);
  assert.equal(page.contexts, 1);
});

test('artwork ships as local resources outside the startup script', () => {
  assert.ok(Buffer.byteLength(script) < 100 * 1024, 'keep image bytes out of the content script');
  const files = packageFiles(manifest);
  for (const name of ['still.webp', 'motion.avif', 'hero.jpg', 'back.jpg', 'scholar.jpg']) {
    assert.ok(files.includes('appearance/art/' + name), name);
  }
});
