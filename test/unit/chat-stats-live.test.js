'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { createChatStats, formatStats } = require('../../extension/lib/chat-stats.js');
const { formatTokens } = require('../../extension/lib/format-tokens.js');
const ArenaStream = require('../../extension/providers/arena/stream.js');

const EXTENSION = path.join(__dirname, '..', '..', 'extension');

test('chat-stats tracks live input, output, reasoning, toolCalls, and speed while streaming and after finish', () => {
  const stats = createChatStats();
  stats.userTurn('s1', true);
  stats.recordInput('s1', 1200, true);
  stats.streamStart('s1', 1000);
  stats.firstToken('s1', 2500);
  stats.streamProgress('s1', 4500, 41, 12);
  stats.toolCall('s1');

  const live = stats.summary('s1');
  assert.equal(live.generating, true);
  assert.equal(live.input, 1200);
  assert.equal(live.output, 41);
  assert.equal(live.reasoning, 12);
  assert.equal(live.toolCalls, 1);
  assert.equal(live.context, 1241);
  assert.equal(live.exact, false);
  assert.equal(Math.round(live.tokensPerSecond), 20);

  const liveLine = formatStats(live, formatTokens, { used: live.context, limit: 128000, estimated: true });
  assert.match(liveLine, /1 turn · 0 steps · 1 tool/);
  assert.match(liveLine, /LLM 3\.5s …/);
  assert.match(liveLine, /TTFT avg 1\.5s · 20 tok\/s/);
  assert.match(liveLine, /In ~1\.2K · Out ~41 tok \(12 think\)/);
  assert.match(liveLine, /Ctx ~1\.2K \/ 128K \(1%\)/);

  stats.replyEnd('s1', 6500, 81, true, { reasoningTokens: 20 });
  const done = stats.summary('s1');
  assert.equal(done.generating, false);
  assert.equal(done.steps, 1);
  assert.equal(done.output, 81);
  assert.equal(done.reasoning, 20);
  assert.equal(done.context, 1281);

  // Canonical server usage overrides wire approximation and removes '~' markers.
  stats.usage('s1', { promptTokens: 1500, completionTokens: 90, totalTokens: 1590, reasoningTokens: 22 });
  const exact = stats.summary('s1');
  assert.equal(exact.exact, true);
  assert.equal(exact.input, 1500);
  assert.equal(exact.output, 90);
  assert.equal(exact.context, 1590);
  const exactLine = formatStats(exact, formatTokens, { used: exact.context, limit: 128000, estimated: false });
  assert.match(exactLine, /In 1\.5K · Out 90 tok \(22 think\)/);
  assert.match(exactLine, /Ctx 1\.6K \/ 128K \(1%\)/);
});

test('arena stream rewriter counts output and reasoning tokens (including stripped tags) and excludes channel b', () => {
  const events = [];
  const calls = [];
  const rewriter = ArenaStream.createStreamRewriter({
    sessionId: 'tok-1',
    onEvent: (e) => events.push(e),
    onCall: (c) => calls.push(c),
  });
  const LT = String.fromCharCode(60);
  const GT = String.fromCharCode(62);
  const rows = [
    'bg:"model b reasoning should be ignored completely"',
    'b0:"model b response text should be ignored too"',
    'ag:"Thinking carefully about the repository structure."',
    `a0:${JSON.stringify(`Checking ${LT}dsx:read${GT}package.json${LT}/dsx:read${GT}`)}`,
    'ad:{"finishReason":"stop"}',
  ].join('\n') + '\n';
  rewriter.push(rows);

  const end = events.find((e) => e.type === 'reply-end');
  assert.ok(end);
  assert.ok(end.outputTokens > 0, 'counts raw primary output tokens including tool call syntax');
  assert.ok(end.reasoningTokens > 0, 'counts primary ag: reasoning tokens');
  assert.equal(end.tokens, end.outputTokens + end.reasoningTokens);
  assert.equal(end.exact, false);
  assert.equal(calls.length, 1);

  // Verify server usage extraction when finish metadata carries usage.
  const usageEvents = [];
  const usageRewriter = ArenaStream.createStreamRewriter({
    sessionId: 'tok-2',
    onEvent: (e) => usageEvents.push(e),
    onCall: () => {},
  });
  usageRewriter.push('a0:"hi"\nad:{"finishReason":"stop","usage":{"promptTokens":400,"completionTokens":25}}\n');
  const usageEvt = usageEvents.find((e) => e.type === 'usage');
  assert.ok(usageEvt);
  assert.equal(usageEvt.promptTokens, 400);
  assert.equal(usageEvt.completionTokens, 25);
  assert.equal(usageEvt.totalTokens, 425);
  assert.equal(usageEvents.find((e) => e.type === 'reply-end').exact, true);
});

test('arena net emits turn-input tokens for rewritten outgoing prompts and results', async () => {
  const saved = {
    fetch: globalThis.fetch,
    location: globalThis.location,
    stream: globalThis.DsxArenaStream,
  };
  const emitted = [];
  globalThis.DsxArenaStream = ArenaStream;
  globalThis.fetch = () => Promise.resolve(new Response('a0:"ok"\nad:{"finishReason":"stop"}\n', { status: 200 }));
  globalThis.location = { href: 'https://arena.ai/c/01a1e891-00d9-7c46-8e3d-8614a57c2333' };
  const netPath = require.resolve('../../extension/providers/arena/net.js');
  delete require.cache[netPath];
  try {
    const ArenaNet = require(netPath);
    ArenaNet.install({
      emit: (e) => emitted.push(e),
      post: () => {},
      streamStarted: () => {},
      streamEnded: () => {},
      rewritePrompt: (_req, prompt) => `${prompt}\n\n<dsx:system>instructions block with details</dsx:system>`,
    });
    const res = await globalThis.fetch('https://arena.ai/nextjs-api/stream/post-to-evaluation/01a1e891-00d9-7c46-8e3d-8614a57c2333', {
      method: 'POST',
      body: JSON.stringify({ id: '01a1e891-00d9-7c46-8e3d-8614a57c2333', userMessage: { content: 'hello world' } }),
      headers: { 'content-type': 'text/plain;charset=UTF-8' },
    });
    await res.text();
    const inputEvt = emitted.find((e) => e.type === 'turn-input');
    assert.ok(inputEvt, 'turn-input emitted');
    assert.ok(inputEvt.tokens >= 18, 'includes injected <dsx:system> tokens in input count');
    const endEvt = emitted.find((e) => e.type === 'reply-end');
    assert.ok(endEvt && endEvt.tokens > 0, 'reply-end includes counted output tokens');
  } finally {
    globalThis.fetch = saved.fetch;
    if (saved.location === undefined) delete globalThis.location; else globalThis.location = saved.location;
    globalThis.DsxArenaStream = saved.stream;
    delete require.cache[netPath];
  }
});

test('arena ui estimateContext reads message bubbles, skips composer, and caches within 1s', () => {
  const rows = [
    { textContent: 'abcdefgh', parentElement: null, closest: () => null },
    { textContent: 'composer draft ignored', parentElement: null, closest: (sel) => (sel.includes('contenteditable') ? {} : null) },
  ];
  let now = 1000;
  let queries = 0;
  const sandbox = {
    location: { hostname: 'arena.ai', href: 'https://arena.ai/c/01a1e891-00d9-7c46-8e3d-8614a57c2333', pathname: '/c/01a1e891-00d9-7c46-8e3d-8614a57c2333', hash: '' },
    document: {
      querySelectorAll(sel) {
        if (sel.includes('[data-chat-message-id]')) {
          queries += 1;
          return rows;
        }
        return [];
      },
    },
    Date: { now: () => now },
    URL,
    WeakSet,
    Set,
    Map,
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(EXTENSION, 'providers', 'registry.js'), 'utf8'), sandbox);
  vm.runInContext(fs.readFileSync(path.join(EXTENSION, 'providers', 'arena', 'ui.js'), 'utf8'), sandbox);
  const { ui } = sandbox.DsxProviders.current();

  assert.equal(ui.estimateContext(), 6);
  assert.equal(ui.estimateContext(), 6);
  assert.equal(queries, 1, 'cached within 1 second on same route');
  now += 1100;
  rows.push({ textContent: '12345678', parentElement: null, closest: () => null });
  assert.equal(ui.estimateContext(), 12);
});
