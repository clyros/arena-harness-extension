'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const EXTENSION = path.join(__dirname, '..', '..', 'extension');
const Protocol = require('../../extension/lib/protocol.js');
const ArenaStream = require('../../extension/providers/arena/stream.js');
const { createOutbox } = require('../../extension/lib/delivery-outbox.js');
const { createRecovery } = require('../../extension/lib/delivery-recovery.js');
const { createRunJournal } = require('../../host/run-journal.js');

const CONTENT = fs.readFileSync(path.join(EXTENSION, 'content.js'), 'utf8');
const ARENA_NET_PATH = require.resolve('../../extension/providers/arena/net.js');

function withArenaNet(fetchImpl, run, extra = {}) {
  const saved = {
    fetch: globalThis.fetch,
    location: globalThis.location,
    stream: globalThis.DsxArenaStream,
    document: globalThis.document,
    protocol: globalThis.DsxProtocol,
    scanner: globalThis.DsxToolScanner,
  };
  globalThis.DsxProtocol = Protocol;
  globalThis.DsxToolScanner = require('../../extension/lib/tool-scanner.js');
  globalThis.DsxArenaStream = ArenaStream;
  globalThis.fetch = fetchImpl;
  globalThis.location = {
    href: extra.href || 'https://arena.ai/agent/01a1eb9b-f455-7682-8d70-9cc40f65d1e4',
    pathname: extra.pathname || '/agent/01a1eb9b-f455-7682-8d70-9cc40f65d1e4',
  };
  globalThis.document = extra.document || { querySelector: () => null, body: { innerText: '' }, querySelectorAll: () => [] };
  delete require.cache[ARENA_NET_PATH];
  const ArenaNet = require('../../extension/providers/arena/net.js');
  return Promise.resolve().then(() => run(ArenaNet)).finally(() => {
    globalThis.fetch = saved.fetch;
    if (saved.location === undefined) delete globalThis.location; else globalThis.location = saved.location;
    if (saved.stream === undefined) delete globalThis.DsxArenaStream; else globalThis.DsxArenaStream = saved.stream;
    if (saved.document === undefined) delete globalThis.document; else globalThis.document = saved.document;
    if (saved.protocol === undefined) delete globalThis.DsxProtocol; else globalThis.DsxProtocol = saved.protocol;
    if (saved.scanner === undefined) delete globalThis.DsxToolScanner; else globalThis.DsxToolScanner = saved.scanner;
  });
}

test('Protocol wraps permission bypass banner inside <dsx:system> so stripInjected leaves no leak', () => {
  const wrapped = Protocol.injectPrompt('Fix the bug', { permissionMode: 'bypass', assistant: 'Arena' }, { full: false, reminder: false });
  assert.match(wrapped, /<dsx:system>Permission mode: Full access\./);
  assert.equal(Protocol.stripInjected(wrapped).trim(), 'Fix the bug');
});

test('Arena stream handles non-hex reasoning rows (ag:) and strips Battle secondary tool calls without stuck sentinels', () => {
  const calls = [];
  const events = [];
  const rewriter = ArenaStream.createStreamRewriter({
    sessionId: 'battle-ag-1',
    onEvent: (e) => events.push(e),
    onCall: (c) => calls.push(c),
  });
  const rows = [
    'ag:' + JSON.stringify('<dsx:shell>secret-reasoning-cmd</dsx:shell> thinking'),
    'a0:' + JSON.stringify('Model A reading <dsx:read path="README.md"></dsx:read>'),
    'b0:' + JSON.stringify('Model B running <dsx:shell>echo model-b</dsx:shell> done'),
    'ad:' + JSON.stringify({ finishReason: 'stop' }),
  ].join('\n') + '\n';

  const out = rewriter.push(rows) + rewriter.flush();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].tool, 'read');
  assert.equal(calls[0].attributes.path, 'README.md');
  assert.ok(!out.includes('secret-reasoning-cmd'), 'reasoning tag payload is stripped');
  assert.ok(!out.includes('echo model-b'), 'Model B tag payload is stripped');
  const b0Lines = out.split('\n').filter((line) => line.startsWith('b0:'));
  assert.ok(!b0Lines.some((line) => line.includes('dsx-tool:')), 'Model B must never receive an unbacked dsx-tool sentinel');
});

test('Arena event rewriter propagates live: false for replayed streams', () => {
  const calls = [];
  const rewriter = ArenaStream.createEventRewriter({
    sessionId: 'replay-chat',
    isLiveTurn: () => false,
    onCall: (c) => calls.push(c),
  });
  const frame = 'event: batch\nid: 0,1,0\ndata: ' + JSON.stringify({
    records: [
      { seq_num: 0, body: JSON.stringify({ data: { type: 'start', messageId: 'm-1' } }) },
      { seq_num: 1, body: JSON.stringify({ data: { type: 'text-delta', delta: '<dsx:read path="a.js"></dsx:read>' } }) },
      { seq_num: 2, body: JSON.stringify({ data: { type: 'finish' } }) },
    ],
  }) + '\n\n';
  rewriter.push(frame);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].live, false);
});

test('Arena history rewrite preserves titles and user messages and keeps UUID message alignment for ?recoverRun=false', () => {
  const msgUuid = '01a1eb9b-f455-7682-8d70-9cc40f65d111';
  const payload = {
    id: '01a1eb9b-f455-7682-8d70-9cc40f65d1e4',
    title: 'Inspect <dsx:todo>[~] keep title intact</dsx:todo>',
    messages: [
      { id: '01a1eb9b-f455-7682-8d70-9cc40f65d000', role: 'user', parts: [{ type: 'text', text: 'Check <dsx:read path="x"></dsx:read> example\n\nPermission mode: Full access. Use local DSX tools.\n\n<dsx:system>hidden</dsx:system>' }] },
      { id: msgUuid, role: 'assistant', parts: [{ type: 'text', text: '<dsx:plan>Step 1</dsx:plan>' }] },
    ],
  };
  const res = ArenaStream.rewriteHistory(payload);
  assert.equal(res.changed, true);
  assert.equal(res.payload.title, payload.title, 'conversation title is never rewritten into dsx-tool sentinel');
  assert.ok(!res.tools.some((t) => t.tool === 'todo'), 'title tag does not create phantom tool entry');
  assert.ok(res.payload.messages[0].parts[0].text.includes('<dsx:read'), 'user message example tag is left intact');
  assert.ok(!res.payload.messages[0].parts[0].text.includes('Permission mode: Full access'), 'legacy permission banner is stripped');
  assert.ok(!res.payload.messages[0].parts[0].text.includes('<dsx:system>'), 'system block is stripped');
  assert.equal(res.tools.length, 1);
  assert.equal(res.tools[0].id, `${msgUuid}-1`, 'assistant tool uses live message UUID numbering');
  assert.match(res.payload.messages[1].parts[0].text, new RegExp(`dsx-tool:${msgUuid}-1`));
});

test('Arena net intercepts GET /api/chat/<uuid>?recoverRun=false, emits HTTP receipts on 2xx, and flags 403/ok:false as uncertain', async () => {
  const chatId = '01a1eb9b-f455-7682-8d70-9cc40f65d1e4';
  const msgUuid = '01a1eb9b-f455-7682-8d70-9cc40f65d222';

  await withArenaNet(async (input) => {
    const raw = typeof input === 'string' ? input : input.url;
    if (raw.includes('/input')) {
      return new Response(JSON.stringify({ ok: true, id: 'sub-1' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({
      id: chatId,
      messages: [{ id: msgUuid, role: 'assistant', parts: [{ type: 'text', text: '<dsx:plan>Run tests</dsx:plan>' }] }],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }, async (ArenaNet) => {
    const events = [];
    const posts = [];
    const net = ArenaNet.install({
      emit: (e) => events.push(e),
      post: (p) => posts.push(p),
      streamStarted: () => {},
      streamEnded: () => {},
      rewritePrompt: (request, prompt) => {
        if (prompt.startsWith('dsx-result:')) {
          request.resolvedResultIds = ['call-1'];
          request.attempt = 1;
          return '<dsx:result id="call-1" status="ok">done</dsx:result>';
        }
        return prompt;
      },
    });

    const recovered = await globalThis.fetch(`https://arena.ai/api/chat/${chatId}?recoverRun=false`);
    const recoveredJson = await recovered.json();
    assert.ok(recoveredJson.messages[0].parts[0].text.includes(`dsx-tool:${msgUuid}-1`), '?recoverRun=false is rewritten into sentinel');

    await globalThis.fetch(`https://arena.ai/api/chat/${chatId}/input`, {
      method: 'POST',
      body: JSON.stringify({ payload: { message: { id: 'usr-9', role: 'user', parts: [{ type: 'text', text: 'dsx-result:call-1' }] } } }),
    });
    const delivered = events.find((e) => e.type === 'result-delivered');
    assert.ok(delivered, 'HTTP 200 /input emits result-delivered');
    assert.equal(delivered.receipt.kind, 'arena-http');
    assert.equal(delivered.receipt.conversationId, chatId);
    assert.equal(delivered.receipt.submissionId, 'usr-9');
    assert.equal(delivered.receipt.status, 200);

    net.deleteChats('del-1', [chatId]);
    assert.deepEqual(posts.find((p) => p.type === 'chats-deleted'), { type: 'chats-deleted', id: 'del-1', ok: false, error: 'unsupported on arena' });
  });

  await withArenaNet(async () => new Response(JSON.stringify({ ok: false, error: 'blocked' }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  }), async (ArenaNet) => {
    const events = [];
    ArenaNet.install({
      emit: (e) => events.push(e),
      post: () => {},
      streamStarted: () => {},
      streamEnded: () => {},
      rewritePrompt: (request) => {
        request.resolvedResultIds = ['call-2'];
        request.attempt = 3;
        return '<dsx:result id="call-2" status="ok">done</dsx:result>';
      },
    });
    await globalThis.fetch(`https://arena.ai/api/chat/${chatId}/input`, {
      method: 'POST',
      body: JSON.stringify({ payload: { message: { id: 'usr-10', role: 'user', parts: [{ type: 'text', text: 'dsx-result:call-2' }] } } }),
    });
    assert.equal(events.some((e) => e.type === 'result-delivered'), false);
    const uncertain = events.find((e) => e.type === 'result-uncertain-batch');
    assert.ok(uncertain, 'ok:false response marks attempt uncertain');
    assert.equal(uncertain.attempt, 3);
  });
});

test('Delivery outbox and host run-journal accept Arena HTTP 2xx receipts while preserving strict validation', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-journal-http-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const journal = createRunJournal({ root: dir });
  const scope = { provider: 'arena', workspace: dir, conversationId: 'chat-1', runId: 'run-1' };
  const call = { scope, callId: 'call-1', payload: { tool: 'shell', command: 'echo ok' } };
  const claim = journal.claim(call);
  const done = journal.finish(call, claim.ownerToken, { status: 'ok', code: 0, output: 'ok', truncated: false, attachment: null, jobId: null }, 'foreground-result');
  const resultId = done.results[0].resultId;

  journal.acknowledge(scope, resultId, { kind: 'arena-http', conversationId: 'chat-1', status: 200, submissionId: 'usr-1' }, 'call-1');
  assert.equal(journal.recoveryPage(scope).items.length, 0, 'acknowledged arena outcome no longer triggers recovery banner');

  let storage = {};
  const box = createOutbox({ get: async () => structuredClone(storage), set: async (v) => { storage = structuredClone(v); } });
  const arenaScope = { origin: 'https://arena.ai', workspace: dir, conversationId: 'chat-1' };
  await box.prepare(arenaScope, 'call-1', { ids: ['call-1'], body: 'result' });
  await box.begin(arenaScope, 'call-1');
  await assert.rejects(box.accept(arenaScope, 'call-1', 1, { kind: 'arena-http', receipt: { conversationId: 'chat-1', status: 500, submissionId: 'usr-1' } }), /evidence/i);
  const accepted = await box.accept(arenaScope, 'call-1', 1, { kind: 'arena-http', receipt: { conversationId: 'chat-1', status: 200, submissionId: 'usr-1' } });
  assert.equal(accepted.phase, 'accepted');
});

test('Imported journal outcomes pass current-document filter during recovery refresh', async () => {
  const scope = { origin: 'https://arena.ai', workspace: 'c:/work', conversationId: 'chat-1' };
  const recovery = createRecovery({
    request: async () => [{
      id: 'res-1',
      scope,
      phase: 'prepared',
      attempt: 0,
      batch: { ids: ['res-1'], body: 'Saved outcome', documentId: 'journal:res-1' },
    }],
    getScope: () => scope,
    getContext: () => 'ctx-1',
    confirm: async () => true,
    restore: async () => {},
    documentId: 'doc-1',
    generation: 0,
    includeCurrent: (record) => typeof record?.batch?.documentId === 'string' && record.batch.documentId.startsWith('journal:'),
  });
  const loaded = await recovery.load();
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].id, 'res-1');
});

test('Arena UI ignores hidden forms and disabled "Model" placeholders, finds /chat button, and selects Direct assistant prose', () => {
  const visible = { getClientRects: () => [{ width: 10, height: 10 }] };
  const hidden = { getClientRects: () => [] };
  const hiddenForm = { ...hidden };
  const visibleForm = { ...visible };
  const hiddenBtn = { innerText: 'stale-model', ...visible, disabled: false, getAttribute: () => null, closest: (s) => (s === 'form' ? hiddenForm : null) };
  const placeholderBtn = { innerText: 'Model', ...visible, disabled: true, getAttribute: () => 'true', closest: (s) => (s === 'form' ? visibleForm : null) };
  const modalityBtn = { innerText: 'Modality: Auto', ...visible, disabled: false, getAttribute: () => null, closest: (s) => (s === 'form' ? visibleForm : null) };
  const addFilesBtn = { innerText: 'Add files', ...visible, disabled: false, getAttribute: () => null, closest: (s) => (s === 'form' ? visibleForm : null) };
  const chatNewBtn = { href: '/chat' };

  const sandbox = {
    location: { hostname: 'arena.ai', href: 'https://arena.ai/', pathname: '/' },
    document: {
      querySelector: (sel) => (sel === 'a[href="/chat"]' ? chatNewBtn : sel.includes('Mode') ? { innerText: 'Agent', ...visible } : null),
      querySelectorAll: (sel) => {
        if (sel === 'button[aria-haspopup="dialog"]') return [hiddenBtn, modalityBtn, addFilesBtn];
        if (sel === 'button[aria-label="Model"]') return [placeholderBtn];
        if (sel.includes('Mode')) return [{ innerText: 'Agent', ...visible }];
        return [];
      },
      createElement: () => ({}),
    },
    Node: {},
    URL,
    WeakSet,
    Date,
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(EXTENSION, 'providers', 'registry.js'), 'utf8'), sandbox);
  vm.runInContext(fs.readFileSync(path.join(EXTENSION, 'providers', 'arena', 'ui.js'), 'utf8'), sandbox);
  const { ui } = sandbox.DsxProviders.current();

  assert.equal(ui.modelName(), 'Arena Agent');
  assert.equal(ui.sidebar.findNewChatButton(), chatNewBtn);
  assert.ok(ui.messages.selector.includes('div[class*="flex-col"][class*="gap-3"]:not([class*="ps-6"]) > .prose:not([contenteditable="true"])'));
  assert.ok(ui.sidebar.titleSelector.includes('button[aria-haspopup="menu"]'));
});

test('UI styling, Effort gating, and /help output reflect provider capabilities', () => {
  const arenaCss = fs.readFileSync(path.join(EXTENSION, 'providers', 'arena', 'page.css'), 'utf8');
  const pageCss = fs.readFileSync(path.join(EXTENSION, 'page.css'), 'utf8');
  const activity = fs.readFileSync(path.join(EXTENSION, 'activity-panel.js'), 'utf8');
  const menus = fs.readFileSync(path.join(EXTENSION, 'menus.js'), 'utf8');

  assert.match(arenaCss, /--dsx-effort-display:\s*none/);
  assert.match(pageCss, /width:\s*calc\(100vw\s*-\s*var\(--dsx-terminal-width,\s*0px\)\)\s*!important/);
  assert.match(activity, /right:calc\(16px \+ var\(--dsx-terminal-width, 0px\)\)/);
  assert.match(menus, /hasThinking\s*\?\s*\[effortRow\]\s*:\s*\[\]/);
  const helpBlock = CONTENT.slice(CONTENT.indexOf("name: 'help'"), CONTENT.indexOf('const AVAILABLE_COMMANDS = '));
  assert.match(helpBlock, /AVAILABLE_COMMANDS\.map/);
});

test('Arena net defers 403 recaptcha escalation so Arena retry delivers the saved result instead of poisoning it', async () => {
  const chatId = '01a24fa1-660b-7e82-b1da-5353381b98dc';
  let fetchCalls = 0;

  await withArenaNet(async (_input, init) => {
    fetchCalls += 1;
    const parsed = JSON.parse(init.body);
    const text = parsed.payload.message.parts[0].text;
    assert.equal(text, '<dsx:result id="call-1" status="ok">done</dsx:result>', `call #${fetchCalls} carries the real result`);
    if (fetchCalls === 1) {
      return new Response(JSON.stringify({ error: 'recaptcha validation failed' }), {
        status: 403,
        headers: { 'content-type': 'application/json' },
      });
    }
    assert.equal(parsed.payload.metadata.recaptchaV2Token, 'v2-tok');
    return new Response(JSON.stringify({ ok: true, id: 'sub-2' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }, async (ArenaNet) => {
    const events = [];
    let activeUsed = false;
    ArenaNet.install({
      emit: (e) => {
        events.push(e);
        if (e.type === 'result-retryable-refusal') activeUsed = false;
      },
      post: () => {},
      streamStarted: () => {},
      streamEnded: () => {},
      rewritePrompt: (request, prompt) => {
        if (prompt.startsWith('dsx-result:') && !activeUsed) {
          activeUsed = true;
          request.resolvedResultIds = ['call-1'];
          request.attempt = 1;
          return '<dsx:result id="call-1" status="ok">done</dsx:result>';
        }
        return 'Tool result unavailable for this submission; check the original conversation.';
      },
    });

    const r1 = await globalThis.fetch(`https://arena.ai/api/chat/${chatId}/input`, {
      method: 'POST',
      body: JSON.stringify({
        payload: {
          message: { id: 'usr-1', role: 'user', parts: [{ type: 'text', text: 'dsx-result:call-1' }] },
          metadata: { recaptchaV3Token: 'v3-tok' },
        },
      }),
    });
    assert.equal(r1.status, 403);
    assert.ok(events.some((e) => e.type === 'result-retryable-refusal' && e.attempt === 1), '403 recaptcha emits retryable refusal');
    assert.equal(events.some((e) => e.type === 'result-uncertain-batch'), false, 'first 403 does not immediately poison batch');
    assert.equal(events.filter((e) => e.type === 'turn-input').length, 1);

    const r2 = await globalThis.fetch(`https://arena.ai/api/chat/${chatId}/input`, {
      method: 'POST',
      body: JSON.stringify({
        payload: {
          message: { id: 'usr-1', role: 'user', parts: [{ type: 'text', text: 'dsx-result:call-1' }] },
          metadata: { recaptchaV2Token: 'v2-tok', recaptchaV3Token: null },
        },
      }),
    });
    assert.equal(r2.status, 200);
    assert.equal(events.filter((e) => e.type === 'turn-input').length, 1, 'retry after refusal does not double-count input tokens');
    const delivered = events.find((e) => e.type === 'result-delivered');
    assert.ok(delivered && delivered.attempt === 1 && delivered.receipt.status === 200, 'retry delivers receipt for same attempt');
    assert.equal(events.some((e) => e.type === 'result-uncertain-batch'), false);
  });
});

test('Arena net flags non-recaptcha 403 and second 403 after recaptchaV2 retry as uncertain immediately', async () => {
  const chatId = '01a24fa1-660b-7e82-b1da-5353381b98dc';
  for (const scenario of [
    { body: { error: 'banned' }, metadata: { recaptchaV3Token: 'v3' } },
    { body: { error: 'recaptcha validation failed' }, metadata: { recaptchaV2Token: 'v2' } },
  ]) {
    await withArenaNet(async () => new Response(JSON.stringify(scenario.body), {
      status: 403,
      headers: { 'content-type': 'application/json' },
    }), async (ArenaNet) => {
      const events = [];
      ArenaNet.install({
        emit: (e) => events.push(e),
        post: () => {},
        streamStarted: () => {},
        streamEnded: () => {},
        rewritePrompt: (request) => {
          request.resolvedResultIds = ['call-1'];
          request.attempt = 2;
          return '<dsx:result id="call-1" status="ok">done</dsx:result>';
        },
      });
      await globalThis.fetch(`https://arena.ai/api/chat/${chatId}/input`, {
        method: 'POST',
        body: JSON.stringify({
          payload: {
            message: { id: 'usr-2', role: 'user', parts: [{ type: 'text', text: 'dsx-result:call-1' }] },
            metadata: scenario.metadata,
          },
        }),
      });
      assert.equal(events.some((e) => e.type === 'result-retryable-refusal'), false);
      const uncertain = events.find((e) => e.type === 'result-uncertain-batch');
      assert.ok(uncertain && uncertain.attempt === 2);
      assert.match(uncertain.error, new RegExp(scenario.body.error));
    });
  }
});

test('Cards render pausedReason on finished failed cards and activity state clears captcha block on delivery', () => {
  const cardsSrc = fs.readFileSync(path.join(EXTENSION, 'cards.js'), 'utf8');
  assert.match(cardsSrc, /function renderFinished[\s\S]*?if \(tool\.pausedReason\) card\.append\(el\('div', \{ className: 'note', text: tool\.pausedReason \}\)\);/);

  const { createActivityState } = require('../../extension/lib/activity-state.js');
  const m = createActivityState();
  m.tool('a', 'running');
  m.tool('a', 'ok');
  m.event({ type: 'result-blocked', ids: ['a'] });
  assert.equal(m.snapshot().title, 'Page blocked result delivery');
  m.event({ type: 'result-delivered', id: 'a' });
  assert.equal(m.snapshot().title, 'Result delivered');
  assert.equal(m.snapshot().counts.delivered, 1);
});

test('Arena events stream holds tool settle while a following multi-chunk tag is still open after todo', async () => {
  const LT = String.fromCharCode(60);
  const GT = String.fromCharCode(62);
  const sse = (records) => `event: batch\nid: 0,1,0\ndata: ${JSON.stringify({
    records: records.map((data, idx) => ({ seq_num: idx, body: JSON.stringify({ data }) })),
  })}\n\n`;
  let controller;
  const encoder = new TextEncoder();
  const body = new ReadableStream({ start(c) { controller = c; } });

  await withArenaNet(() => Promise.resolve(new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  })), async (ArenaNet) => {
    const timeline = [];
    ArenaNet.install({
      config: { agentTools: true },
      agentToolsEnabled: () => true,
      emit: () => {},
      post: (e) => { if (e.type === 'tool-call') timeline.push(`call:${e.tool}`); },
      streamStarted: () => timeline.push('start'),
      streamEnded: () => timeline.push('end'),
      streamActivity: () => {},
      rewritePrompt: (_r, p) => p,
    });

    const response = await globalThis.fetch('https://arena.ai/api/chat/01a24fa1-660b-7e82-b1da-5353381b98dc/events', {
      headers: { accept: 'text/event-stream' },
    });
    const reader = response.body.getReader();

    controller.enqueue(encoder.encode(sse([
      { type: 'start', messageId: 'msg-multi' },
      { type: 'text-delta', delta: `${LT}dsx:todo${GT}[x] one\n[~] two${LT}/dsx:todo${GT}\n${LT}dsx:write path="a.ps1"${GT}line1\n` },
    ])));
    await reader.read();
    await new Promise((r) => setTimeout(r, 350));
    assert.deepEqual(timeline.filter((x) => x === 'end'), [], 'stream must stay open while write tag is still streaming');

    controller.enqueue(encoder.encode(sse([
      { type: 'text-delta', delta: `line2\n${LT}/dsx:write${GT}` },
    ])));
    await reader.read();
    await new Promise((r) => setTimeout(r, 350));
    assert.deepEqual(timeline.filter((x) => x.startsWith('call:')), ['call:todo', 'call:write']);
    assert.equal(timeline.filter((x) => x === 'end').length, 1, 'stream ends once after last tag settles');
    assert.equal(timeline[timeline.length - 1], 'end');
    await reader.cancel();
  });
});
