'use strict';

// Claude's composer is a contenteditable div, not a textarea. This runs the shared page hook against one and
// checks that a result still goes through it: the marker is written, Enter clears it, and the result is reported.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Protocol = require('../../extension/lib/protocol.js');
const ChipHider = require('../../extension/lib/chip-hider.js');
const { handshake } = require('./bridge-harness.js');

const EXTENSION = path.join(__dirname, '..', '..', 'extension');
const SOURCE = fs.readFileSync(path.join(EXTENSION, 'page-hook.js'), 'utf8');
const CHAT = '6f986fcb-6d57-4b00-941e-34e4f15e646b';
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(predicate, label, ms = 4000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await wait(10);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function createPage({ rangeFailures = 0, expireSendDeadline = false, userTextOnDisabled = '', deferSubmit = false, submitDelayMs = 0, typeDuringSubmitDelay = '', dropSubmit = false } = {}) {
  const posted = [];
  const messageListeners = [];
  const submissions = [];
  const presses = [];
  let written = '';
  let sent = '';
  let pageCore = null;
  let deadlineExpired = false;
  const NativeDate = Date;
  class TestDate extends NativeDate {
    static now() {
      return NativeDate.now() + (deadlineExpired ? 60000 : 0);
    }
  }

  const composer = {
    tagName: 'DIV',
    textContent: '',
    attributes: new Set(),
    get innerText() {
      return this.textContent;
    },
    set innerText(next) {
      this.textContent = next;
    },
    getClientRects: () => [{}],
    closest: () => null,
    getAttribute: () => null,
    hasAttribute: () => false,
    setAttribute(name) {
      this.attributes.add(name);
    },
    removeAttribute(name) {
      this.attributes.delete(name);
    },
    focus() {},
    dispatchEvent(event) {
      if (event.type === 'keydown' && event.key === 'Enter' && this.textContent) {
        // The text of this press, kept apart from the next one: a second press must not answer for the first.
        const text = this.textContent;
        written = text;
        presses.push(text);
        this.textContent = '';
        // The page sends the marker through its own completion call; the provider's core turns it into the result.
        const submit = () => sandbox.fetch('/api/organizations/org/chat_conversations/x/completion', {
          method: 'POST',
          body: JSON.stringify({ prompt: text }),
        });
        // The user may type into the composer while the provider has not submitted yet.
        if (typeDuringSubmitDelay) setTimeout(() => { this.textContent = typeDuringSubmitDelay; }, 0);
        if (dropSubmit) return true;
        if (deferSubmit) setTimeout(submit, submitDelayMs);
        else submit();
      }
      return true;
    },
  };

  const selection = {
    removeAllRanges() {},
    addRange() {
      if (rangeFailures > 0) {
        rangeFailures -= 1;
        throw new Error('selection range was detached');
      }
    },
  };
  class HTMLTextAreaElement {}
  Object.defineProperty(HTMLTextAreaElement.prototype, 'value', {
    get() { return ''; },
    set() {},
  });
  const sandbox = {
    HTMLTextAreaElement,
    KeyboardEvent: class { constructor(type, init) { this.type = type; Object.assign(this, init); } },
    Event: class { constructor(type, init) { this.type = type; Object.assign(this, init); } },
    DragEvent: class { constructor(type, init) { this.type = type; Object.assign(this, init); } },
    DataTransfer: class {},
    File: class {},
    MutationObserver: class { observe() {} disconnect() {} },
    URL, JSON, Map, Set, WeakMap, Promise, Date: TestDate, atob, performance, setTimeout, clearTimeout,
    setInterval: (fn, ms) => setInterval(fn, ms).unref(),
    location: { hostname: 'claude.ai', origin: 'https://claude.ai', pathname: `/chat/${CHAT}`, href: `https://claude.ai/chat/${CHAT}` },
    localStorage: { getItem: () => null },
    document: {
      readyState: 'complete',
      querySelectorAll: (selector) => (selector === '[contenteditable="true"]' ? [composer] : []),
      querySelector: () => null,
      addEventListener() {},
      createRange: () => ({ selectNodeContents() {}, deleteContents() {}, insertNode() {} }),
      execCommand: (command, _ui, value) => {
        composer.textContent = command === 'delete' ? '' : String(value || '');
        return true;
      },
    },
  };
  sandbox.window = sandbox;
  sandbox.getSelection = () => selection;
  sandbox.postMessage = (message) => posted.push(message);
  sandbox.addEventListener = (type, listener) => {
    if (type === 'message') messageListeners.push(listener);
  };
  sandbox.DsxProtocol = Protocol;
  sandbox.DsxChipHider = ChipHider;
  sandbox.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    submissions.push(body.prompt);
    sent = pageCore.rewritePrompt({ sessionId: CHAT }, body.prompt, { first: false });
    return { ok: true };
  };
  sandbox.DsxProviderNet = {
    id: 'claude',
      install: (core) => {
      pageCore = core;
      return {
        attachFiles: async () => ({ ok: true }),
        deleteChats() {},
        findSendButton: () => {
          if (!expireSendDeadline) return null;
          if (userTextOnDisabled) composer.textContent = userTextOnDisabled;
          deadlineExpired = true;
          return { disabled: true };
        },
      };
    },
  };
  vm.createContext(sandbox);
  const pageWindow = vm.runInContext('globalThis', sandbox);
  vm.runInContext(SOURCE, sandbox);
  handshake(messageListeners, pageWindow);

  return {
    posted,
    composer,
    written: () => written,
    sent: () => sent,
    // The hook's own side, for the things only the page can see.
    core: () => pageCore,
    // What the page's own composer has taken, and how many times it has been pressed.
    submitted: () => submissions.slice(),
    presses: () => presses.slice(),
    say(message) {
      for (const listener of messageListeners) listener({ source: pageWindow, data: { source: 'dsx-content', deliveryEpoch: 0, ...message } });
    },
  };
}

test('a result goes through a contenteditable composer, not only a textarea', async () => {
  const page = createPage();
  page.say({ type: 'config', env: { platform: 'win32', features: [] }, thinking: true, agent: false, plan: false, resultGapMs: 0 });
  page.say({ type: 'send-results', results: [{ id: 'r1', status: 'ok', code: 0, durationMs: 3, output: 'a.txt', tool: 'read', command: 'a.txt' }], sessionId: CHAT });
  await until(() => page.posted.some((message) => message.type === 'result-delivered' && message.id === 'r1'), 'the result to be delivered');
  assert.equal(page.written(), 'dsx-result:r1', 'the page gets the marker, not the result body');
  assert.match(page.sent(), /<dsx:result id="r1"/, 'the marker is turned into the result before the page sends it');
  assert.equal(page.composer.textContent, '', 'the marker is not left in the composer');
  assert.equal(page.composer.attributes.has('data-dsx-sending'), false);
});

test('keeps a result queued until the provider submits after clearing the composer', async () => {
  const page = createPage({ deferSubmit: true });
  page.say({ type: 'config', env: { platform: 'win32', features: [] }, thinking: true, agent: false, plan: false, resultGapMs: 0 });
  page.say({ type: 'send-results', results: [{ id: 'r1', status: 'ok', code: 0, durationMs: 3, output: 'a.txt', tool: 'read', command: 'a.txt' }], sessionId: CHAT });

  await until(() => page.sent(), 'the delayed provider submission');
  assert.match(page.sent(), /<dsx:result id="r1" tool="read" command="a.txt" status="ok"/, 'the queued result must survive the gap after the composer clears');
  assert.ok(page.posted.some((message) => message.type === 'result-delivered' && message.id === 'r1'));
});

test('keeps a result batch queued across a deferred provider submission', async () => {
  const page = createPage({ deferSubmit: true });
  page.say({ type: 'config', env: { platform: 'win32', features: [] }, thinking: true, agent: false, plan: false, resultGapMs: 0 });
  page.say({
    type: 'send-results',
    results: [
      { id: 'r2', status: 'ok', code: 0, durationMs: 3, output: 'host/tools.js', tool: 'read', command: 'host/tools.js' },
      { id: 'r3', status: 'ok', code: 0, durationMs: 3, output: '.gitignore', tool: 'read', command: '.gitignore' },
    ],
    sessionId: CHAT,
  });

  await until(() => page.sent(), 'the delayed batch submission');
  assert.match(page.sent(), /<dsx:result id="r2"/);
  assert.match(page.sent(), /<dsx:result id="r3"/);
  assert.deepEqual(
    page.posted.filter((message) => message.type === 'result-delivered').map((message) => message.id),
    ['r2', 'r3'],
  );
});

test('typing in the composer during the handoff is not a send, and a late submit still delivers the result', async () => {
  const page = createPage({ deferSubmit: true, submitDelayMs: 1500, typeDuringSubmitDelay: 'my draft' });
  page.say({ type: 'config', env: { platform: 'win32', features: [] }, thinking: true, agent: false, plan: false, resultGapMs: 0 });
  page.say({ type: 'send-results', results: [{ id: 'r1', status: 'ok', code: 0, durationMs: 3, output: 'a.txt', tool: 'read', command: 'a.txt' }], sessionId: CHAT });

  await until(() => page.sent(), 'the late provider submission', 6000);
  // The real result block, not the refusal: an expired answer carries the same id and would pass a looser match.
  assert.match(
    page.sent(),
    /<dsx:result id="r1" tool="read" command="a.txt" status="ok"/,
    'the late submit is answered with the result it was queued for',
  );
  assert.doesNotMatch(page.sent(), /no longer available/, 'a late submit must not be answered as expired');
  assert.ok(page.posted.some((message) => message.type === 'result-delivered' && message.id === 'r1'));
  assert.equal(page.composer.textContent, 'my draft', 'the draft typed during the handoff is left alone');
});

test('the marker goes out once, however long the provider takes to submit it', async () => {
  const page = createPage({ deferSubmit: true, submitDelayMs: 1500, typeDuringSubmitDelay: 'my draft' });
  page.say({ type: 'config', env: { platform: 'win32', features: [] }, thinking: true, agent: false, plan: false, resultGapMs: 0 });
  page.say({ type: 'send-results', results: [{ id: 'r1', status: 'ok', code: 0, durationMs: 3, output: 'a.txt', tool: 'read', command: 'a.txt' }], sessionId: CHAT });

  await until(() => page.posted.some((message) => message.type === 'result-delivered' && message.id === 'r1'), 'the delivery');
  await wait(600);
  assert.deepEqual(page.presses(), ['dsx-result:r1'], 'the composer is pressed once, with the marker');
  assert.deepEqual(page.submitted(), ['dsx-result:r1'], 'the provider submits the marker once');
});

test('a result whose marker is never submitted is held uncertain without automatic retry', async () => {
  // The page takes the marker and then says nothing: the wait ends at the deadline, not in a refusal to the model.
  const page = createPage({ dropSubmit: true, typeDuringSubmitDelay: 'my draft' });
  page.say({ type: 'config', env: { platform: 'win32', features: [] }, thinking: true, agent: false, plan: false, resultGapMs: 0, deferredMaxMs: 200 });
  page.say({ type: 'send-results', results: [{ id: 'r1', status: 'ok', code: 0, durationMs: 3, output: 'a.txt', tool: 'read', command: 'a.txt' }], sessionId: CHAT });

  await until(() => page.posted.some((message) => message.type === 'result-uncertain' && message.id === 'r1'), 'the deadline failure', 5000);
  assert.deepEqual(page.submitted(), [], 'nothing was submitted, so nothing can be answered as expired');
  assert.equal(page.sent(), '', 'no expired text was sent to the model');
  assert.equal(page.posted.some((message) => message.type === 'result-marker-stale'), false, 'the result is not reported stale');
  assert.equal(page.composer.textContent, 'my draft', 'the deadline does not touch the draft');
  assert.equal(page.composer.attributes.has('data-dsx-sending'), false, 'the editor is no longer marked as sending');
});

test('a submit that arrives after the deadline still delivers the result, not an expiry', async () => {
  // The page takes the marker and submits it four seconds later, long after the hook stopped waiting.
  const page = createPage({ deferSubmit: true, submitDelayMs: 4000 });
  page.say({ type: 'config', env: { platform: 'win32', features: [] }, thinking: true, agent: false, plan: false, resultGapMs: 0, deferredMaxMs: 200 });
  page.say({ type: 'send-results', results: [{ id: 'g1', status: 'ok', code: 0, durationMs: 4, output: 'net.js:137', tool: 'grep', command: 'createToolScanner' }], sessionId: CHAT });

  await until(() => page.posted.some((message) => message.type === 'result-uncertain' && message.id === 'g1'), 'the deadline card', 6000);
  await until(() => page.sent(), 'the late submit', 8000);
  assert.match(page.sent(), /<dsx:result id="g1" tool="grep" command="createToolScanner"/, 'the late submit is answered with the result');
  assert.doesNotMatch(page.sent(), /no longer available/, 'and not with an expiry');
  assert.ok(page.posted.some((message) => message.type === 'result-delivered' && message.id === 'g1'), 'the card heals');
});

test('confirmed retry reuses the retained result body', async () => {
  const page = createPage({ dropSubmit: true });
  page.say({ type: 'config', env: { platform: 'win32', features: [] }, thinking: true, agent: false, plan: false, resultGapMs: 0, deferredMaxMs: 200 });
  page.say({ type: 'send-results', results: [{ id: 'g1', status: 'ok', code: 0, durationMs: 4, output: 'net.js:137', tool: 'grep', command: 'createToolScanner' }], sessionId: CHAT });

  await until(() => page.posted.some((message) => message.type === 'result-uncertain' && message.id === 'g1'), 'the deadline card', 6000);
  assert.deepEqual(page.presses(), ['dsx-result:g1'], 'the marker was typed once');
  page.say({ type: 'retry-uncertain', id: 'g1', confirmed: true });
  await until(() => page.presses().length === 2, 'the marker typed again', 4000);
  assert.deepEqual(page.presses(), ['dsx-result:g1', 'dsx-result:g1'], 'the card button types it again');
});

test('a result is not reported as a user turn, so it cannot clear the task list', async () => {
  const page = createPage();
  page.say({ type: 'config', env: { platform: 'win32', features: [] }, thinking: true, agent: false, plan: false, resultGapMs: 0 });
  page.say({ type: 'send-results', results: [{ id: 'r1', status: 'ok', code: 0, durationMs: 3, output: 'a.txt', tool: 'read', command: 'a.txt' }], sessionId: CHAT });

  await until(() => page.posted.some((message) => message.type === 'result-delivered' && message.id === 'r1'), 'the result');
  assert.equal(page.posted.some((message) => message.type === 'user-turn'), false, 'a result never posts a user turn');

  // A message the user wrote is one, and that is what the task list is cleared by.
  page.core().rewritePrompt({ sessionId: CHAT }, 'carry on', { first: false });
  assert.ok(page.posted.some((message) => message.type === 'user-turn'), 'a typed message does post one');
});

test('a result waiting for its submit holds the queue, so the next marker cannot overwrite it', async () => {
  // A site has one composer. Typing the next result while the first marker is still in it replaces that marker,
  // and the page can only submit the newest one. The queue therefore stops behind a deferred result.
  const page = createPage({ deferSubmit: true, submitDelayMs: 2500, typeDuringSubmitDelay: 'my draft' });
  page.say({ type: 'config', env: { platform: 'win32', features: [] }, thinking: true, agent: false, plan: false, resultGapMs: 0 });
  page.say({ type: 'send-results', turnId: 'turn-1', results: [{ id: 'r1', status: 'ok', code: 0, durationMs: 3, output: 'a.txt', tool: 'read', command: 'a.txt' }], sessionId: CHAT });
  await until(() => page.presses().length === 1, 'the first marker');
  page.say({ type: 'send-results', turnId: 'turn-2', results: [{ id: 'r2', status: 'ok', code: 0, durationMs: 3, output: 'b.txt', tool: 'read', command: 'b.txt' }], sessionId: CHAT });

  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.deepEqual(page.presses(), ['dsx-result:r1'], 'the second marker is not typed over the first');
  assert.deepEqual(page.submitted(), [], 'nothing has gone out yet');

  await until(() => page.posted.some((message) => message.type === 'result-delivered' && message.id === 'r1'), 'the first delivery', 6000);
  // The real provider starts a reply for the submitted marker; its end is what lets the queue move on. Without
  // that end the second result must keep waiting — sending into a live run would interrupt it.
  page.core().streamEnded({ sessionId: CHAT });
  await until(
    () => page.posted.filter((message) => message.type === 'result-delivered').length === 2,
    'both results delivered',
    8000,
  );
  assert.deepEqual(page.presses(), ['dsx-result:r1', 'dsx-result:r2'], 'the second follows the first, in order');
  assert.deepEqual(page.posted.filter((message) => message.type === 'result-delivered').map((message) => message.id), ['r1', 'r2']);
});

test('a detached selection retries instead of stranding the result marker', async () => {
  const page = createPage({ rangeFailures: 1 });
  page.say({ type: 'config', env: { platform: 'win32', features: [] }, thinking: true, agent: false, plan: false, resultGapMs: 0 });
  page.say({ type: 'send-results', results: [{ id: 'r1', status: 'ok', code: 0, durationMs: 3, output: 'a.txt', tool: 'read', command: 'a.txt' }], sessionId: CHAT });

  await until(() => page.posted.some((message) => message.type === 'result-delivered' && message.id === 'r1'), 'the retried result');
  assert.equal(page.written(), 'dsx-result:r1', 'the page receives the marker after the transient range failure');
  assert.match(page.sent(), /<dsx:result id="r1"/, 'the marker is replaced with the tool result');
  assert.equal(page.composer.textContent, '', 'the transient failure leaves no marker in the editor');
  assert.equal(page.composer.attributes.has('data-dsx-sending'), false);
});

test('a persistent selection failure falls back to the live composer input', async () => {
  const page = createPage({ rangeFailures: 2 });
  page.say({ type: 'config', env: { platform: 'win32', features: [] }, thinking: true, agent: false, plan: false, resultGapMs: 0 });
  page.say({ type: 'send-results', results: [{ id: 'r1', status: 'ok', code: 0, durationMs: 3, output: 'a.txt', tool: 'read', command: 'a.txt' }], sessionId: CHAT });

  await until(() => page.posted.some((message) => message.type === 'result-delivered' && message.id === 'r1'), 'the fallback result');
  assert.equal(page.written(), 'dsx-result:r1', 'the fallback submits the result marker');
  assert.match(page.sent(), /<dsx:result id="r1"/, 'the page receives the complete tool result');
  assert.equal(page.composer.textContent, '', 'the fallback does not strand the marker');
  assert.equal(page.composer.attributes.has('data-dsx-sending'), false);
});

test('a disabled send button restores the draft instead of leaving a result marker', async () => {
  const page = createPage({ expireSendDeadline: true });
  page.say({ type: 'config', env: { platform: 'win32', features: [] }, thinking: true, agent: false, plan: false, resultGapMs: 0, blockedGiveUpMs: 0 });
  page.say({ type: 'send-results', results: [{ id: 'r1', status: 'ok', code: 0, durationMs: 3, output: 'a.txt', tool: 'read', command: 'a.txt' }], sessionId: CHAT });

  await until(() => page.posted.some((message) => message.type === 'result-failed' && message.id === 'r1'), 'the blocked result');
  assert.equal(page.composer.textContent, '', 'the timed-out send removes the temporary result marker');
  assert.equal(page.composer.attributes.has('data-dsx-sending'), false, 'the editor is no longer marked as sending');
});

test('a disabled send does not overwrite newer text in the composer', async () => {
  const page = createPage({ expireSendDeadline: true, userTextOnDisabled: 'new draft' });
  page.say({ type: 'config', env: { platform: 'win32', features: [] }, thinking: true, agent: false, plan: false, resultGapMs: 0, blockedGiveUpMs: 0 });
  page.say({ type: 'send-results', results: [{ id: 'r1', status: 'ok', code: 0, durationMs: 3, output: 'a.txt', tool: 'read', command: 'a.txt' }], sessionId: CHAT });

  await until(() => page.posted.some((message) => message.type === 'result-failed' && message.id === 'r1'), 'the blocked result');
  assert.equal(page.composer.textContent, 'new draft', 'the sender preserves text entered while it waited');
  assert.equal(page.composer.attributes.has('data-dsx-sending'), false);
});

test('a new batch cannot pass an uncertain submission',async()=>{const page=createPage({dropSubmit:true});page.say({type:'config',env:{platform:'win32',features:[]},resultGapMs:0});page.say({type:'send-results',turnId:'held-1',sessionId:CHAT,results:[{id:'held-first',status:'ok',output:'first'}]});await until(()=>page.posted.some(m=>m.type==='result-uncertain'&&m.id==='held-first'),'uncertain first batch',6000);page.say({type:'send-results',turnId:'held-2',sessionId:CHAT,results:[{id:'held-second',status:'ok',output:'second'}]});await wait(600);assert.deepEqual(page.presses(),['dsx-result:held-first']);});// End.