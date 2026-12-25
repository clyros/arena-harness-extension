'use strict';

// Runs page-hook.js against an AI Mode shaped location: the conversation id lives in the
// query string (?mtid=...), while pathname is /search and the hash is empty. A result queued
// for that thread must still reach the composer.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Protocol = require('../../extension/lib/protocol.js');
const ChipHider = require('../../extension/lib/chip-hider.js');
const { handshake } = require('./bridge-harness.js');

const EXTENSION = path.join(__dirname, '..', '..', 'extension');
const SOURCES = ['page-hook.js'].map((file) => fs.readFileSync(path.join(EXTENSION, file), 'utf8'));
const THREAD = 'sff7aorSOoGV4-EP7q-7kQM';
const OTHER = 'other-thread-id';
const ENV = { platform: 'win32', features: [] };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(predicate, label, ms = 5000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await wait(10);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

const STUB_NET = `window.DsxProviderNet = {
  id: 'stub',
  install(core) {
    return {
      attachFiles: async () => ({ ok: false, reason: 'none' }),
      deleteChats: async () => ({ ok: false, reason: 'none' }),
      findSendButton: () => null,
      chatIdOfLink: () => null,
    };
  },
};`;

function createPage(mtid) {
  const messageListeners = [];
  const sent = [];

  class FakeTextarea {
    constructor() {
      this.tagName = 'TEXTAREA';
      this.text = '';
      this.attributes = new Set();
    }
    set value(next) { this.text = next; }
    get value() { return this.text; }
    getClientRects() { return [{}]; }
    setAttribute(name) { this.attributes.add(name); }
    removeAttribute(name) { this.attributes.delete(name); }
    focus() {}
    dispatchEvent(event) {
      if (event.type !== 'keydown' || event.key !== 'Enter' || !this.text) return true;
      sent.push(this.text);
      this.text = '';
      return true;
    }
  }

  const composer = new FakeTextarea();
  class HTMLTextAreaElement {}
  Object.defineProperty(HTMLTextAreaElement.prototype, 'value', Object.getOwnPropertyDescriptor(FakeTextarea.prototype, 'value'));

  const location = {
    hostname: 'www.google.com',
    origin: 'https://www.google.com',
    pathname: '/search',
    search: `?udm=50&aep=11&mtid=${mtid}`,
    hash: '',
    href: `https://www.google.com/search?udm=50&aep=11&mtid=${mtid}`,
  };

  const sandbox = {
    HTMLTextAreaElement,
    KeyboardEvent: class { constructor(type, init) { this.type = type; Object.assign(this, init); } },
    Event: class { constructor(type, init) { this.type = type; Object.assign(this, init); } },
    DataTransfer: class {},
    File: class {},
    URL,
    JSON,
    Map,
    Set,
    WeakMap,
    Promise,
    Date,
    atob,
    performance,
    setTimeout,
    clearTimeout,
    setInterval: (fn, ms) => setInterval(fn, ms).unref(),
    location,
    localStorage: { getItem: () => null },
    document: {
      querySelectorAll: (selector) => (selector === 'textarea' ? [composer] : []),
      querySelector: (selector) => (selector === 'textarea' ? composer : null),
      addEventListener() {},
    },
  };
  sandbox.window = sandbox;
  sandbox.postMessage = () => {};
  sandbox.addEventListener = (type, listener) => {
    if (type === 'message') messageListeners.push(listener);
  };
  sandbox.DsxProtocol = Protocol;
  sandbox.DsxChipHider = ChipHider;
  sandbox.fetch = async () => ({ status: 200, clone: () => ({ json: async () => ({}) }) });

  vm.createContext(sandbox);
  const pageWindow = vm.runInContext('globalThis', sandbox);
  vm.runInContext(STUB_NET, sandbox);
  for (const source of SOURCES) vm.runInContext(source, sandbox);
  handshake(messageListeners, pageWindow);

  return {
    sent,
    location,
    say(message) {
      for (const listener of messageListeners) listener({ source: pageWindow, data: { source: 'dsx-content', deliveryEpoch: 0, ...message } });
    },
  };
}

const result = (id) => ({ id, status: 'ok', code: 0, durationMs: 3, output: `output of ${id}`, tool: 'read', command: `${id}.txt` });

test('a result is sent on an AI Mode thread whose id is only in the query string', async () => {
  const page = createPage(THREAD);
  page.say({ type: 'config', env: ENV, thinking: true, agent: false, plan: false, resultGapMs: 0 });
  page.say({ type: 'send-results', results: [result('r1')], sessionId: THREAD });
  await until(() => page.sent.length === 1, 'the result');
  assert.match(page.sent[0], /dsx-result:r1/);
});

test('a result for another AI Mode thread does not cross a navigation boundary', async () => {
  const page = createPage(THREAD);
  page.say({ type: 'config', env: ENV, thinking: true, agent: false, plan: false, resultGapMs: 0 });
  page.say({ type: 'send-results', results: [result('r1')], sessionId: OTHER });
  await wait(400);
  assert.equal(page.sent.length, 0, 'nothing was sent to the wrong chat');

  page.location.search = `?udm=50&aep=11&mtid=${OTHER}`;
  page.location.href = `https://www.google.com/search?udm=50&aep=11&mtid=${OTHER}`;
  await wait(1400);
  assert.equal(page.sent.length, 0, 'stale entry stays held after navigation');
});

test('stale bridge is ignored',async()=>{const p=createPage(THREAD);p.say({type:'send-result',deliveryEpoch:-1,id:'old',result:result('old')});await wait(100);assert.equal(p.sent.length,0);});

test('current epoch sends after navigation',async()=>{const p=createPage(THREAD);p.say({type:'config',env:ENV,resultGapMs:0});p.location.search='?udm=50&mtid='+OTHER;await wait(1400);p.say({type:'send-results',deliveryEpoch:1,sessionId:OTHER,results:[result('fresh')]});await until(()=>p.sent.length===1,'fresh result');});
