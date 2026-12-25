'use strict';

// Runs page-hook.js against a bare imitation of a site whose address does not always name the conversation.
// MiMo Studio keeps its conversation id in the fragment, so `pathname` is just `/`; Qwen's guest chats sit at
// `/c/guest` whatever the chat is called. A result queued for the chat the page is showing must be sent in
// both shapes, and a result for another chat must still wait.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Protocol = require('../../extension/lib/protocol.js');
const ChipHider = require('../../extension/lib/chip-hider.js');
const ToolScanner = require('../../extension/lib/tool-scanner.js');
const { handshake } = require('./bridge-harness.js');

const EXTENSION = path.join(__dirname, '..', '..', 'extension');
const SOURCES = ['page-hook.js'].map((file) => fs.readFileSync(path.join(EXTENSION, file), 'utf8'));
const SESSION = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const OTHER = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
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

// The provider is a stub: it only has to publish itself and offer a composer the hook can drive. When the
// page has already run a turn in a chat, it says so the way a real provider does — a stream that starts and
// ends — because that is how the hook learns which chat is on screen when the address does not name it.
const stubNet = (streamed, preferSendButton = false) => `window.DsxProviderNet = {
  id: 'stub',
  install(core) {
    ${streamed ? `core.streamStarted({ sessionId: '${streamed}', path: '/stub' });\n    core.streamEnded({ sessionId: '${streamed}' });` : ''}
    return {
      attachFiles: async () => ({ ok: false, reason: 'none' }),
      deleteChats: async () => ({ ok: false, reason: 'none' }),
      findSendButton: () => ${preferSendButton ? `({ disabled: false, click() {
        const marker = window.__composer.value;
        const body = core.rewritePrompt({ sessionId: window.__session }, marker, { first: false, onlyTools: true });
        window.__sent.push(body);
        window.__composer.value = '';
      } })` : 'null'},
      ${preferSendButton ? 'preferSendButton: () => true,' : ''}
      chatIdOfLink: () => null,
    };
  },
};`;

function createPage({ hash = '', pathname = '/', streamed = null, preferSendButton = false } = {}) {
  const messageListeners = [];
  const sent = [];
  const posted = [];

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
      // The composer clearing is what tells the hook the page accepted the message.
      return true;
    }
  }

  const composer = new FakeTextarea();
  class HTMLTextAreaElement {}
  Object.defineProperty(HTMLTextAreaElement.prototype, 'value', Object.getOwnPropertyDescriptor(FakeTextarea.prototype, 'value'));

  const location = {
    hostname: 'aistudio.xiaomimimo.com',
    origin: 'https://aistudio.xiaomimimo.com',
    pathname,
    hash,
    href: `https://aistudio.xiaomimimo.com${pathname}${hash}`,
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
    __composer: composer,
    __sent: sent,
    __session: SESSION,
  };
  sandbox.window = sandbox;
  sandbox.postMessage = () => {};
  sandbox.addEventListener = (type, listener) => {
    if (type === 'message') messageListeners.push(listener);
  };
  sandbox.DsxProtocol = Protocol;
  sandbox.DsxChipHider = ChipHider;
  sandbox.DsxToolScanner = ToolScanner;
  sandbox.postMessage = (message) => posted.push(message);
  sandbox.fetch = async () => ({ status: 200, clone: () => ({ json: async () => ({}) }) });

  vm.createContext(sandbox);
  const pageWindow = vm.runInContext('globalThis', sandbox);
  vm.runInContext(stubNet(streamed, preferSendButton), sandbox);
  for (const source of SOURCES) vm.runInContext(source, sandbox);
  handshake(messageListeners, pageWindow);

  return {
    sent,
    posted,
    location,
    say(message) {
      for (const listener of messageListeners) listener({ source: pageWindow, data: { source: 'dsx-content', deliveryEpoch: 0, ...message } });
    },
  };
}

test('a recovered message closes its batch after all adopted calls are reported', () => {
  const page = createPage({ pathname: `/agent/${SESSION}`, streamed: SESSION });
  page.say({ type: 'config', env: ENV, thinking: true, agent: true, plan: false, resultGapMs: 0, blockedGiveUpMs: 0 });
  page.say({
    type: 'adopt-text',
    adoptId: 'chat-message-123-1',
    text: '<dsx:read path="package.json" limit="30"></dsx:read>',
    sessionId: SESSION,
  });

  const recoveryEvents = page.posted.filter((message) => message.type === 'tool-call' || message.type === 'adopt-end');
  assert.deepEqual(recoveryEvents.map((message) => message.type), ['tool-call', 'adopt-end']);
  assert.equal(recoveryEvents[0].id, 'adopted-chat-message-123-1-1');
  assert.equal(recoveryEvents[1].ids.length, 1);
  assert.equal(recoveryEvents[1].ids[0], recoveryEvents[0].id);
  assert.equal(recoveryEvents[1].sessionId, SESSION);
});

test('a recovered Arena message reuses the live stream call ids', () => {
  const page = createPage({ pathname: `/agent/${SESSION}`, streamed: SESSION });
  page.say({ type: 'config', env: ENV, thinking: true, agent: true, plan: false, resultGapMs: 0, blockedGiveUpMs: 0 });
  page.say({
    type: 'adopt-text',
    adoptId: 'stable-adoption-key',
    messageId: 'message-123',
    callOffset: 0,
    text: '<dsx:read path="a.txt"></dsx:read><dsx:glob>*.js</dsx:glob>',
    sessionId: SESSION,
  });

  const calls = page.posted.filter((message) => message.type === 'tool-call');
  assert.deepEqual(calls.map((message) => message.id), ['message-123-1', 'message-123-2']);
});

test('a result marker that no provider rewrites stays uncertain, not resent', async () => {
  const page = createPage({ pathname: `/agent/${SESSION}`, streamed: SESSION });
  // The wait for a submit that never comes is shortened: the deadline is what this test is about.
  page.say({ type: 'config', env: ENV, thinking: true, agent: true, plan: false, resultGapMs: 0, blockedGiveUpMs: 0, deferredMaxMs: 300 });
  page.say({ type: 'send-results', results: [result('unrewritten')], sessionId: SESSION });

  await until(() => page.sent.length === 1, 'the first marker submission');
  await until(
    () => page.posted.some((message) => message.type === 'result-uncertain' && message.id === 'unrewritten'),
    'a visible retry status',
    3000,
  );
  await wait(400);

  assert.equal(page.sent.length, 1, 'an accepted marker is not auto-submitted repeatedly');
});

test('a provider that prefers its send button delivers the queued result through it', async () => {
  const page = createPage({ pathname: `/agent/${SESSION}`, streamed: SESSION, preferSendButton: true });
  page.say({ type: 'config', env: ENV, thinking: true, agent: true, plan: false, resultGapMs: 0, blockedGiveUpMs: 0 });
  page.say({ type: 'send-results', results: [result('button-result')], sessionId: SESSION });

  await until(() => page.posted.some((message) => message.type === 'result-delivered' && message.id === 'button-result'), 'provider delivery');

  assert.equal(page.sent.length, 1);
  assert.match(page.sent[0], /<dsx:result id="button-result"/);
  assert.equal(page.posted.some((message) => message.type === 'result-uncertain' && message.id === 'button-result'), false);
});

const result = (id) => ({ id, status: 'ok', code: 0, durationMs: 3, output: `output of ${id}`, tool: 'read', command: `${id}.txt` });

test('a result is sent on a hash-routed chat, where the pathname alone names no conversation', async () => {
  const page = createPage({ hash: '#/ultra/' + SESSION });
  page.say({ type: 'config', env: ENV, thinking: true, agent: false, plan: false, resultGapMs: 0, blockedGiveUpMs: 0 });
  page.say({ type: 'send-results', results: [result('r1')], sessionId: SESSION });
  await until(() => page.sent.length === 1, 'the result');
  // The hook puts the result marker in the composer; the page's own request rewrite swaps it for the
  // body. That the marker was typed at all is the routing decision under test.
  assert.match(page.sent[0], /dsx-result:r1/);
});

test('a result for another hash-routed chat does not cross a navigation boundary', async () => {
  const page = createPage({ hash: '#/ultra/' + SESSION });
  page.say({ type: 'config', env: ENV, thinking: true, agent: false, plan: false, resultGapMs: 0, blockedGiveUpMs: 0 });
  page.say({ type: 'send-results', results: [result('r1')], sessionId: OTHER });
  await wait(400);
  assert.equal(page.sent.length, 0, 'nothing was sent to the wrong chat');

  // The user opens the other chat. Only the fragment changes.
  page.location.hash = `#/ultra/${OTHER}`;
  await wait(1400);
  assert.equal(page.sent.length, 0, 'stale entry stays held after navigation');
});
// Qwen's guest chats have no id in the address at all: every one of them is /c/guest. The chat that ran the
// call is still the chat on screen, so its result has to go out.
test('a result is sent on a guest chat, whose address names no conversation', async () => {
  const page = createPage({ pathname: '/c/guest', streamed: SESSION });
  page.say({ type: 'config', env: ENV, thinking: true, agent: false, plan: false, resultGapMs: 0, blockedGiveUpMs: 0 });
  page.say({ type: 'send-results', results: [result('r1')], sessionId: SESSION });
  await until(() => page.sent.length === 1, 'the result');
  assert.match(page.sent[0], /dsx-result:r1/);
});

test('a result for another chat waits even when the address names no conversation', async () => {
  const page = createPage({ pathname: '/c/guest', streamed: SESSION });
  page.say({ type: 'config', env: ENV, thinking: true, agent: false, plan: false, resultGapMs: 0, blockedGiveUpMs: 0 });
  page.say({ type: 'send-results', results: [result('r1')], sessionId: OTHER });
  await wait(400);
  assert.equal(page.sent.length, 0, 'nothing was sent to the wrong chat');
});

// The chat the page was showing is forgotten when the address changes, so a result queued before the move
// cannot be posted into whatever the user opened next.
test('a guest chat\'s result waits once the page has moved to another address', async () => {
  const page = createPage({ pathname: '/c/guest', streamed: SESSION });
  page.say({ type: 'config', env: ENV, thinking: true, agent: false, plan: false, resultGapMs: 0, blockedGiveUpMs: 0 });
  // The page moves. The pathname watcher runs once a second.
  page.location.pathname = '/c/somewhere-else';
  await wait(1300);
  page.say({ type: 'send-results', results: [result('r1')], sessionId: SESSION });
  await wait(400);
  assert.equal(page.sent.length, 0, 'nothing was sent after the page moved');
});
