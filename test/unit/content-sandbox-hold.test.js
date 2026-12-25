'use strict';
// The sandbox correction is held while the page is busy, re-checked on a timer, and sent once per chat per window.
// The block is read out of content.js and run with stubs, so the test follows the code that ships.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const contentPath = path.join(__dirname, '..', '..', 'extension', 'content.js');
const source = fs.readFileSync(contentPath, 'utf8');
const start = source.indexOf('  const SANDBOX_CORRECTION = ');
const end = source.indexOf('  function answerIncompleteCall(');
assert.ok(start > 0 && end > start, 'the sandbox block is found in content.js');
const BLOCK = source.slice(start, end);

function harness() {
  const posts = [];
  const timers = [];
  let clock = 1000000;
  const ctx = {
    refusalStopped: () => false,
    settings: { autoRecover: true, agentTools: true, mode: 'agent' },
    EMPTY_SETTLE_MS: 2000,
    recoveryEpoch: 0,
    sameSession: true,
    inSameSession: () => ctx.sameSession !== false,
    streamStarts: 1,
    streamsOpen: 0,
    pageToolsThisTurn: true,
    dsxTagThisTurn: false,
    nativeMissThisTurn: null,
    abortedSessions: new Set(),
    interactedDuringStream: false,
    PENDING: new Set(['running']),
    pageBusy: false,
    store: { list: () => (ctx.pageBusy ? [{ status: 'running' }] : []) },
    // Stands in for the recovery rule: a correction is only owed when the page used its own tools.
    recovery: { allowSandbox: ({ usedPageTools }) => usedPageTools === true },
    postToPage: (msg) => posts.push(msg),
    setTimeout: (fn, ms) => timers.push({ fn, due: clock + ms }),
    Date: { now: () => clock },
  };
  vm.createContext(ctx);
  vm.runInContext(`${BLOCK}\n;globalThis.__api = { sandboxCorrectionLater, sandboxCorrectionRelease };`, ctx);
  const api = ctx.__api;
  function advance(ms) {
    const until = clock + ms;
    for (;;) {
      timers.sort((a, b) => a.due - b.due);
      const next = timers[0];
      if (!next || next.due > until) break;
      timers.shift();
      clock = next.due;
      next.fn();
    }
    clock = until;
  }
  return { ctx, api, posts, advance };
}

test('the correction waits while the stream is open and goes once it closes', () => {
  const { ctx, api, posts, advance } = harness();
  ctx.streamsOpen = 1;
  api.sandboxCorrectionLater({ sessionId: 's1', messageId: 'm1', live: true });
  advance(60000);
  assert.equal(posts.length, 0, 'nothing is typed into a page that is still streaming');
  ctx.streamsOpen = 0;
  api.sandboxCorrectionRelease();
  assert.equal(posts.length, 1, 'the correction goes out once the page is quiet');
  assert.equal(posts[0].type, 'send-results');
  assert.equal(posts[0].results[0].id, 'nudge-sandbox-m1');
});

test('the correction is sent by the timer when a stream never reports that it closed', () => {
  const { ctx, api, posts, advance } = harness();
  ctx.streamsOpen = 1;
  api.sandboxCorrectionLater({ sessionId: 's1', messageId: 'm1', live: true });
  advance(119000);
  assert.equal(posts.length, 0, 'the wait is not cut short');
  advance(2000);
  assert.equal(posts.length, 1, 'the wait ends at the two-minute cap');
});

test('the correction is not sent while the page still has a tool running', () => {
  const { ctx, api, posts, advance } = harness();
  ctx.pageBusy = true;
  api.sandboxCorrectionLater({ sessionId: 's1', messageId: 'm1', live: true });
  advance(10000);
  assert.equal(posts.length, 0, 'a message typed into a busy composer would stop the page tool');
});

test('one correction per chat per window', () => {
  const { api, posts, advance } = harness();
  api.sandboxCorrectionLater({ sessionId: 's1', messageId: 'm1', live: true });
  advance(2000);
  assert.equal(posts.length, 1);
  api.sandboxCorrectionLater({ sessionId: 's1', messageId: 'm2', live: true });
  advance(2000);
  assert.equal(posts.length, 1, 'a retry inside the window gets no second correction');
  advance(30000);
  api.sandboxCorrectionLater({ sessionId: 's1', messageId: 'm3', live: true });
  advance(2000);
  assert.equal(posts.length, 2, 'a correction after the window goes out');
});

test('a tag that landed before the send settles it', () => {
  const { ctx, api, posts, advance } = harness();
  ctx.streamsOpen = 1;
  api.sandboxCorrectionLater({ sessionId: 's1', messageId: 'm1', live: true });
  ctx.pageToolsThisTurn = false;
  ctx.streamsOpen = 0;
  advance(2000);
  assert.equal(posts.length, 0, 'the send reads the live state, not the state at scheduling');
});

test('a new reply cancels the correction still waiting for the last one', () => {
  const { ctx, api, posts, advance } = harness();
  ctx.streamsOpen = 1;
  api.sandboxCorrectionLater({ sessionId: 's1', messageId: 'm1', live: true });
  ctx.streamStarts = 2;
  ctx.streamsOpen = 0;
  advance(10000);
  assert.equal(posts.length, 0, 'a reply that began since the repair was queued makes the repair stale');
});
test('a dsx tag in the same reply settles the correction before it is queued', () => {
  const { ctx, api, posts, advance } = harness();
  ctx.dsxTagThisTurn = true;
  api.sandboxCorrectionLater({ sessionId: 's1', messageId: 'm1', live: true });
  advance(60000);
  assert.equal(posts.length, 0, 'the model already fell back; nothing is owed');
});

test('a tag that lands while the correction waits drops it instead of nudging', () => {
  const { ctx, api, posts, advance } = harness();
  ctx.streamsOpen = 1;
  api.sandboxCorrectionLater({ sessionId: 's1', messageId: 'm1', live: true });
  advance(2000);
  ctx.dsxTagThisTurn = true;
  ctx.streamsOpen = 0;
  api.sandboxCorrectionRelease();
  assert.equal(posts.length, 0, 'the late correction is not sent');
});

test('a turn with no page tool left is dropped without a nudge', () => {
  const { ctx, api, posts, advance } = harness();
  ctx.pageToolsThisTurn = false;
  api.sandboxCorrectionLater({ sessionId: 's1', messageId: 'm1', live: true });
  advance(60000);
  assert.equal(posts.length, 0, 'the fallback cleared the flag; a nudge here is the late message');
});

test('a correction armed before the tab was hidden does not fire after it', () => {
  const { ctx, api, posts, advance } = harness();
  ctx.streamsOpen = 1;
  api.sandboxCorrectionLater({ sessionId: 's1', messageId: 'm1', live: true });
  advance(2000);
  ctx.recoveryEpoch += 1; // the page was hidden
  ctx.streamsOpen = 0;
  api.sandboxCorrectionRelease();
  assert.equal(posts.length, 0, 'coming back to the tab does not answer a reply the user left');
});

test('a correction for another chat is dropped', () => {
  const { ctx, api, posts, advance } = harness();
  ctx.sameSession = false;
  api.sandboxCorrectionLater({ sessionId: 's1', messageId: 'm1', live: true });
  advance(60000);
  assert.equal(posts.length, 0, 'a past chat does not correct the one on screen');
});

test("a refusal stop cancels a correction already waiting",()=>{const {ctx,api,posts,advance}=harness();api.sandboxCorrectionLater({sessionId:"s1",messageId:"m1",live:true});ctx.refusalStopped=()=>true;advance(121000);assert.equal(posts.length,0);});
