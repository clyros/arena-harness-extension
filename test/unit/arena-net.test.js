// Arena's network half: intercepts /nextjs-api/stream/post-to-evaluation/<id>, rewrites the RSC flight stream, and
// reports first-token, tool calls, and reply-end. The test replays the captured stream (test/fixtures/arena-stream.sample)
// through a mocked fetch, so the parser is exercised against the real wire shape.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const SAMPLE = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'arena-stream.sample'), 'utf8');

// Every test needs the same three globals set before install(): fetch, location and the stream module on the root.
// A small helper keeps the setup honest and restores the previous globals on the way out.
function withArena(fetchImpl, run) {
  const saved = { fetch: globalThis.fetch, location: globalThis.location, stream: globalThis.DsxArenaStream, document: globalThis.document };
  globalThis.DsxArenaStream = require('../../extension/providers/arena/stream.js');
  globalThis.fetch = fetchImpl;
  globalThis.location = { href: 'https://arena.ai/c/01a1e891-00d9-7c46-8e3d-8614a57c2333' };
  return Promise.resolve().then(run).finally(() => {
    globalThis.fetch = saved.fetch;
    if (saved.location === undefined) delete globalThis.location; else globalThis.location = saved.location;
    globalThis.DsxArenaStream = saved.stream;
    if (saved.document === undefined) delete globalThis.document; else globalThis.document = saved.document;
  });
}

// `sent` collects what the request body actually carried, so a test can see the hidden prompt go out.
function makeCore(events, posts, sent = []) {
  return {
    emit: (event) => events.push(event),
    post: (event) => posts.push(event),
    streamStarted: () => {},
    streamEnded: () => {},
    // Stands in for page-hook's prompt builder: the provider's job is to hand it the user's text and send what
    // comes back, not to know what the block says.
    rewritePrompt: (request, prompt, options) => {
      sent.push({ prompt, first: options && options.first, onlyTools: options && options.onlyTools, sessionId: request.sessionId });
      return `${prompt}\n\n<dsx:system>hidden</dsx:system>`;
    },
  };
}

test('a post-to-evaluation request is intercepted and rewritten', async () => {
  await withArena(() => Promise.resolve(new Response(SAMPLE, { status: 200 })), async () => {
    const events = [];
    const posts = [];
    const Arena = require('../../extension/providers/arena/net.js');
    Arena.install(makeCore(events, posts));
    const body = JSON.stringify({ id: '01a1e891-00d9-7c46-8e3d-8614a57c2333', userMessage: { content: 'ping' } });
    const response = await globalThis.fetch('https://arena.ai/nextjs-api/stream/post-to-evaluation/01a1e891-00d9-7c46-8e3d-8614a57c2333', {
      method: 'POST',
      body,
      headers: { 'content-type': 'text/plain;charset=UTF-8' },
    });
    const text = await response.text();
    assert.ok(events.find((e) => e.type === 'first-token'), 'first-token fires on the first text row');
    assert.match(text, /"pong"/, 'the rewritten body carries the model text');
  });
});
for(const surface of ['agent','direct']) test(`${surface} result marker requests substitution, never implicit acceptance`,async()=>{
  const id='01a1e891-00d9-7c46-8e3d-8614a57c2333';let sent;
  await withArena(async(_input,init)=>{sent=init.body;return new Response('refused',{status:403});},async()=>{
    globalThis.location.pathname=surface==='agent'?`/agent/${id}`:`/c/${id}`;
    let request;const core=makeCore([],[]);core.rewritePrompt=(r)=>{request=r;return 'saved result';};
    require('../../extension/providers/arena/net').install(core);
    const body=surface==='agent'?{message:{id:'u',parts:[{type:'text',text:'dsx-result:c'}]}}:{userMessage:{content:'dsx-result:c'}};
    const response=await fetch(surface==='agent'?`/api/chat/${id}/input`:`/nextjs-api/stream/post-to-evaluation/${id}`,{method:'POST',body:JSON.stringify(body)});
    assert.match(sent,/saved result/);assert.equal(await response.text(),'refused');assert.equal(request.awaitReceipt,true);
  });
});

test('the hidden prompt is added to the message that is sent', async () => {
  await withArena(() => Promise.resolve(new Response(SAMPLE, { status: 200 })), async () => {
    const sent = [];
    const Arena = require('../../extension/providers/arena/net.js');
    Arena.install(makeCore([], [], sent));
    const body = JSON.stringify({ id: '01a1e891-00d9-7c46-8e3d-8614a57c2333', userMessage: { content: 'ping' } });
    await globalThis.fetch('https://arena.ai/nextjs-api/stream/post-to-evaluation/01a1e891-00d9-7c46-8e3d-8614a57c2333', {
      method: 'POST',
      body,
      headers: { 'content-type': 'text/plain;charset=UTF-8' },
    });
    assert.strictEqual(sent.length, 1, 'the prompt was handed over once');
    assert.strictEqual(sent[0].prompt, 'ping', 'the user text is what gets wrapped');
    assert.strictEqual(sent[0].first, false, 'a follow-up is not the first message of the chat');
  });
});

test('Keep working is found by its accessible label and hidden duplicates are ignored', async () => {
  await withArena(() => Promise.resolve(new Response(SAMPLE, { status: 200 })), async () => {
    let hiddenClicks = 0;
    let visibleClicks = 0;
    const hidden = {
      textContent: 'Keep working',
      getAttribute: () => null,
      getClientRects: () => [],
      click() { hiddenClicks += 1; },
    };
    const visible = {
      innerText: 'Keep working',
      textContent: 'Keep working · Esc',
      getAttribute: (name) => name === 'aria-label' ? 'Keep working' : null,
      getClientRects: () => [{}],
      click() { visibleClicks += 1; },
    };
    globalThis.document = { querySelectorAll: () => [hidden, visible] };
    const Arena = require('../../extension/providers/arena/net.js');
    const net = Arena.install(makeCore([], []));

    assert.equal(net.openComposer(), true);
    assert.equal(hiddenClicks, 0);
    assert.equal(visibleClicks, 1);
  });
});

test('Agent Mode prefers its native send button over synthetic Enter', async () => {
  await withArenaOnAgent(() => Promise.resolve(new Response('ok')), async () => {
    const Arena = require('../../extension/providers/arena/net.js');
    const net = Arena.install(makeCore([], []));
    assert.equal(net.preferSendButton(), true);
  });
});

test('Arena comparison keeps keyboard-first submission', async () => {
  await withArena(() => Promise.resolve(new Response('ok')), async () => {
    const Arena = require('../../extension/providers/arena/net.js');
    const net = Arena.install(makeCore([], []));
    assert.equal(net.preferSendButton(), false);
    assert.equal(net.preferSendButton({ tagName: 'TEXTAREA', isContentEditable: false, getAttribute: () => null }), false);
    assert.equal(net.preferSendButton({ tagName: 'DIV', isContentEditable: true, getAttribute: (n) => (n === 'contenteditable' ? 'true' : null) }), true, 'Direct chat ProseMirror editor prefers its native send button');
  });
});

test('the first message of a chat posts to create-evaluation with no id in the path', async () => {
  await withArena(() => Promise.resolve(new Response(SAMPLE, { status: 200 })), async () => {
    const events = [];
    const sent = [];
    const Arena = require('../../extension/providers/arena/net.js');
    Arena.install(makeCore(events, [], sent));
    const body = JSON.stringify({ id: '01a1e891-00d9-7c46-8e3d-8614a57c2333', userMessage: { content: 'ping' } });
    const response = await globalThis.fetch('https://arena.ai/nextjs-api/stream/create-evaluation', {
      method: 'POST',
      body,
      headers: { 'content-type': 'text/plain;charset=UTF-8' },
    });
    await response.text();
    assert.strictEqual(sent.length, 1, 'the first message is wrapped too');
    assert.strictEqual(sent[0].first, true, 'and it is marked as the first');
    assert.strictEqual(sent[0].sessionId, '01a1e891-00d9-7c46-8e3d-8614a57c2333', 'the chat id comes from the body');
    assert.ok(events.find((e) => e.type === 'first-token'), 'the stream is still read');
  });
});

test('a non-arena request passes through untouched', async () => {
  let intercepted = 0;
  await withArena(() => { intercepted += 1; return Promise.resolve(new Response('ok')); }, async () => {
    const Arena = require('../../extension/providers/arena/net.js');
    Arena.install(makeCore([], []));
    const response = await globalThis.fetch('https://example.com/other');
    assert.strictEqual(await response.text(), 'ok');
    assert.strictEqual(intercepted, 1);
  });
});
test('the end of a reply is reported once, though the terminator and the body both end it', async () => {
  await withArena(() => Promise.resolve(new Response(SAMPLE, { status: 200 })), async () => {
    let ends = 0;
    const Arena = require('../../extension/providers/arena/net.js');
    Arena.install({
      emit: () => {},
      post: () => {},
      streamStarted: () => {},
      streamEnded: () => { ends += 1; },
      rewritePrompt: (request, prompt) => prompt,
    });
    const body = JSON.stringify({ id: '01a1e891-00d9-7c46-8e3d-8614a57c2333', userMessage: { content: 'ping' } });
    const response = await globalThis.fetch('https://arena.ai/nextjs-api/stream/post-to-evaluation/01a1e891-00d9-7c46-8e3d-8614a57c2333', {
      method: 'POST',
      body,
      headers: { 'content-type': 'text/plain;charset=UTF-8' },
    });
    await response.text();
    // Two ends drove the hook's stream count to -1, and a count below zero never sends a result again.
    assert.strictEqual(ends, 1, 'one reply, one end');
  });
});

// Agent Mode is the AI SDK's message shape — { message: { id, role, parts: [{ type: 'text', text }] } } — on the
// create-chat / post-to-chat endpoints, not the userMessage the comparison endpoints carry. The hidden prompt has
// to go into that text part, or the agent never learns the tools exist and writes none.
function withArenaOnAgent(fetchImpl, run) {
  const saved = { fetch: globalThis.fetch, location: globalThis.location, stream: globalThis.DsxArenaStream };
  globalThis.DsxArenaStream = require('../../extension/providers/arena/stream.js');
  globalThis.fetch = fetchImpl;
  globalThis.location = {
    href: 'https://arena.ai/agent/01a1eb84-1c50-7517-bbcf-f07afa2c72f6',
    pathname: '/agent/01a1eb84-1c50-7517-bbcf-f07afa2c72f6',
  };
  return Promise.resolve().then(run).finally(() => {
    globalThis.fetch = saved.fetch;
    if (saved.location === undefined) delete globalThis.location; else globalThis.location = saved.location;
    globalThis.DsxArenaStream = saved.stream;
  });
}

function agentBody(text, id = '01a1eb84-1b9c-7744-ae8d-5c393f767528') {
  return JSON.stringify({
    message: { id, role: 'user', parts: [{ type: 'text', text }] },
    recaptchaV3Token: 'token',
    cx: 'cx',
    clientPlatform: 'web',
    timezone: 'Asia/Kuala_Lumpur',
  });
}

function agentInputBody(text, id = '01a1eb84-1b9c-7744-ae8d-5c393f767528') {
  return JSON.stringify({
    kind: 'message',
    payload: {
      message: { id, role: 'user', parts: [{ type: 'text', text }] },
      chatId: '01a1eb84-1c50-7517-bbcf-f07afa2c72f6',
      trigger: 'submit-message',
      metadata: { timezone: 'Asia/Kuala_Lumpur', submissionSource: 'chat_input' },
    },
  });
}

test('an agent chat gets the hidden prompt in its text part', async () => {
  await withArenaOnAgent(() => Promise.resolve(new Response(SAMPLE, { status: 200 })), async () => {
    const sent = [];
    const Arena = require('../../extension/providers/arena/net.js');
    Arena.install(makeCore([], [], sent));
    await globalThis.fetch('https://arena.ai/nextjs-api/stream/create-chat', {
      method: 'POST',
      body: agentBody('ping'),
      headers: { 'content-type': 'text/plain;charset=UTF-8' },
    });
    assert.strictEqual(sent.length, 1, 'the prompt was handed over once');
    assert.strictEqual(sent[0].prompt, 'ping', 'the user text is what gets wrapped');
    assert.strictEqual(sent[0].first, true, 'create-chat opens the chat');
  });
});

test('the rewritten agent body keeps its shape and only the text part changes', async () => {
  let seen = null;
  await withArenaOnAgent((input, init) => { seen = init && init.body; return Promise.resolve(new Response(SAMPLE, { status: 200 })); }, async () => {
    const Arena = require('../../extension/providers/arena/net.js');
    Arena.install(makeCore([], []));
    await globalThis.fetch('https://arena.ai/nextjs-api/stream/create-chat', {
      method: 'POST',
      body: agentBody('ping'),
      headers: { 'content-type': 'text/plain;charset=UTF-8' },
    });
    const body = JSON.parse(seen);
    assert.strictEqual(body.message.parts[0].text, 'ping', 'the user text is untouched');
    assert.strictEqual(body.message.parts[1].text, '<dsx:system>hidden</dsx:system>', 'the prompt rides in a part of its own');
    assert.strictEqual(body.message.role, 'user', 'the rest of the message is untouched');
    assert.strictEqual(body.message.id, '01a1eb84-1b9c-7744-ae8d-5c393f767528');
    assert.strictEqual(body.recaptchaV3Token, 'token', 'the proof-of-work fields survive the rewrite');
    assert.strictEqual(body.cx, 'cx');
  });
});

test('a follow-up in an agent chat is wrapped and not marked first', async () => {
  await withArenaOnAgent(() => Promise.resolve(new Response(SAMPLE, { status: 200 })), async () => {
    const sent = [];
    const Arena = require('../../extension/providers/arena/net.js');
    Arena.install(makeCore([], [], sent));
    await globalThis.fetch('https://arena.ai/nextjs-api/stream/post-to-chat/01a1eb84-1c50-7517-bbcf-f07afa2c72f6', {
      method: 'POST',
      body: agentBody('more'),
      headers: { 'content-type': 'text/plain;charset=UTF-8' },
    });
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(sent[0].first, false, 'a follow-up is not the first message');
    assert.strictEqual(sent[0].sessionId, '01a1eb84-1c50-7517-bbcf-f07afa2c72f6', 'the chat id comes from the path');
  });
});

test('the current agent input endpoint rewrites follow-up messages', async () => {
  let seen = null;
  const sent = [];
  await withArenaOnAgent((input, init) => {
    seen = init && init.body;
    return Promise.resolve(new Response('{"accepted":true}', { status: 202 }));
  }, async () => {
    const Arena = require('../../extension/providers/arena/net.js');
    Arena.install(makeCore([], [], sent));
    const body = agentInputBody('continue this task', 'followup-1');
    const response = await globalThis.fetch('https://arena.ai/api/chat/01a1eb84-1c50-7517-bbcf-f07afa2c72f6/input', {
      method: 'POST', body, headers: { 'content-type': 'application/json' },
    });
    const outgoing = JSON.parse(seen);
    assert.strictEqual(response.status, 202, 'the endpoint response passes through');
    assert.strictEqual(sent.length, 1, 'the follow-up reaches the prompt builder');
    assert.strictEqual(sent[0].prompt, 'continue this task');
    assert.strictEqual(sent[0].first, false);
    assert.strictEqual(sent[0].sessionId, '01a1eb84-1c50-7517-bbcf-f07afa2c72f6');
    assert.strictEqual(sent[0].onlyTools, true);
    assert.strictEqual(outgoing.kind, 'message');
    assert.strictEqual(outgoing.payload.message.parts[0].text, 'continue this task');
    assert.match(outgoing.payload.message.parts[1].text, /<dsx:system>/);
    assert.strictEqual(outgoing.payload.metadata.submissionSource, 'chat_input');
    assert.strictEqual(outgoing.payload.chatId, '01a1eb84-1c50-7517-bbcf-f07afa2c72f6');
    assert.strictEqual(outgoing.payload.trigger, 'submit-message');
  });
});

test('the current agent input endpoint replaces a tool-result marker with the complete result', async () => {
  let seen = null;
  await withArenaOnAgent((input, init) => {
    seen = init && init.body;
    return Promise.resolve(new Response('{"accepted":true}', { status: 202 }));
  }, async () => {
    const Arena = require('../../extension/providers/arena/net.js');
    Arena.install({
      config: { agentTools: false },
      agentToolsEnabled: () => false,
      emit: () => {}, post: () => {}, streamStarted: () => {}, streamEnded: () => {},
      rewritePrompt: (request, prompt, options) => {
        assert.strictEqual(prompt, 'dsx-result:call-7');
        assert.strictEqual(options.onlyTools, true);
        return '<dsx:result id="call-7" status="ok">README CONTENT</dsx:result>';
      },
    });
    const body = agentInputBody('dsx-result:call-7', 'result-1');
    await globalThis.fetch('https://arena.ai/api/chat/01a1eb84-1c50-7517-bbcf-f07afa2c72f6/input', {
      method: 'POST', body, headers: { 'content-type': 'application/json' },
    });
    const outgoing = JSON.parse(seen);
    assert.strictEqual(outgoing.payload.message.parts.length, 1);
    assert.strictEqual(outgoing.payload.message.parts[0].text, '<dsx:result id="call-7" status="ok">README CONTENT</dsx:result>');
  });
});

test('an agent body with no text part is left alone', async () => {
  let seen = null;
  await withArenaOnAgent((input, init) => { seen = init && init.body; return Promise.resolve(new Response(SAMPLE, { status: 200 })); }, async () => {
    const sent = [];
    const Arena = require('../../extension/providers/arena/net.js');
    Arena.install(makeCore([], [], sent));
    const body = JSON.stringify({ message: { id: 'x', role: 'user', parts: [] }, cx: 'cx' });
    await globalThis.fetch('https://arena.ai/nextjs-api/stream/create-chat', {
      method: 'POST',
      body,
      headers: { 'content-type': 'text/plain;charset=UTF-8' },
    });
    assert.strictEqual(sent.length, 0, 'nothing to wrap, so nothing is handed over');
    assert.strictEqual(seen, body, 'and the body goes out exactly as the page built it');
  });
});

// The agent reply is a separate event stream, not the POST's body: create-chat only answers with the chat id and the
// page then subscribes to /api/chat/<id>/events. The hook has to wrap that GET too, or the tag reaches the page as
// text and nothing runs.
const SSE_TAG = String.fromCharCode(60) + 'dsx:glob path="."' + String.fromCharCode(62) + '*.md' + String.fromCharCode(60) + '/dsx:glob' + String.fromCharCode(62);

function sseResponse(delta) {
  const payload = {
    records: [{ seq_num: 0, timestamp: 0, body: JSON.stringify({ data: { type: 'start', messageId: 'msg-9' }, id: 'a' }) },
      { seq_num: 1, timestamp: 0, body: JSON.stringify({ data: { type: 'text-delta', id: 'tc', delta }, id: 'b' }) }],
    tail: { seq_num: 2, timestamp: 0 },
  };
  const body = 'event: batch\nid: 0,1,0\ndata: ' + JSON.stringify(payload) + '\n\n';
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

test('the agent event stream is wrapped and its tag is taken out', async () => {
  await withArenaOnAgent(() => Promise.resolve(sseResponse(SSE_TAG)), async () => {
    const events = [];
    const posts = [];
    const Arena = require('../../extension/providers/arena/net.js');
    Arena.install(makeCore(events, posts));
    const response = await globalThis.fetch('https://arena.ai/api/chat/01a1eb9b-f455-7682-8d70-9cc40f65d1e4/events', {
      headers: { accept: 'text/event-stream' },
    });
    const text = await response.text();
    assert.ok(!text.includes('dsx:glob'), 'the page never receives the tag');
    const call = posts.find((post) => post.type === 'tool-call');
    assert.ok(call, 'the tag is reported as a tool call');
    assert.strictEqual(call.tool, 'glob');
    assert.strictEqual(call.command, '*.md');
    assert.ok(events.find((event) => event.type === 'first-token'), 'the reply is reported as started');
  });
});

test('an unrelated GET on the same site is left alone', async () => {
  let called = 0;
  await withArenaOnAgent(() => { called += 1; return Promise.resolve(new Response('{}', { status: 200 })); }, async () => {
    const Arena = require('../../extension/providers/arena/net.js');
    Arena.install(makeCore([], []));
    await globalThis.fetch('https://arena.ai/api/me/pulse');
    assert.strictEqual(called, 1);
  });
});

test('an agent chat asks for the sandbox note, a comparison does not', async () => {
  await withArenaOnAgent(() => Promise.resolve(new Response(SAMPLE, { status: 200 })), async () => {
    const sent = [];
    const Arena = require('../../extension/providers/arena/net.js');
    Arena.install(makeCore([], [], sent));
    await globalThis.fetch('https://arena.ai/nextjs-api/stream/create-chat', {
      method: 'POST',
      body: agentBody('ping'),
      headers: { 'content-type': 'text/plain;charset=UTF-8' },
    });
    assert.strictEqual(sent[0].onlyTools, true, 'the agent surface has a sandbox to point away from');
  });

  await withArena(() => Promise.resolve(new Response(SAMPLE, { status: 200 })), async () => {
    const sent = [];
    const Arena = require('../../extension/providers/arena/net.js');
    Arena.install(makeCore([], [], sent));
    await globalThis.fetch('https://arena.ai/nextjs-api/stream/post-to-evaluation/01a1e891-00d9-7c46-8e3d-8614a57c2333', {
      method: 'POST',
      body: JSON.stringify({ id: '01a1e891-00d9-7c46-8e3d-8614a57c2333', userMessage: { content: 'ping' } }),
      headers: { 'content-type': 'text/plain;charset=UTF-8' },
    });
    assert.strictEqual(sent[0].onlyTools, false, 'a direct chat has no sandbox to name');
  });
});

// ---- Hardening ------------------------------------------------------------------------------------
// The filter sits between the page and its own stream. Anything it cannot do must cost the feature, never the
// message: a throw from the prompt builder or a setting turned off has to leave the page with what it sent.

test('a prompt builder that throws still sends the message as the page wrote it', async () => {
  let seen = null;
  await withArenaOnAgent((input, init) => { seen = init && init.body; return Promise.resolve(new Response(SAMPLE, { status: 200 })); }, async () => {
    const Arena = require('../../extension/providers/arena/net.js');
    Arena.install({
      emit: () => {},
      post: () => {},
      streamStarted: () => {},
      streamEnded: () => {},
      rewritePrompt: () => { throw new Error('boom'); },
    });
    const body = agentBody('ping');
    const response = await globalThis.fetch('https://arena.ai/nextjs-api/stream/create-chat', {
      method: 'POST',
      body,
      headers: { 'content-type': 'text/plain;charset=UTF-8' },
    });
    assert.strictEqual(response.status, 200, 'the caller still gets a response');
    assert.strictEqual(seen, body, 'and the body went out exactly as it was built');
  });
});

test('with agentTools off the agent message is left alone and the reply is still observed', async () => {
  let seen = null;
  await withArenaOnAgent((input, init) => { seen = init && init.body; return Promise.resolve(new Response(SAMPLE, { status: 200 })); }, async () => {
    const sent = [];
    const events = [];
    const Arena = require('../../extension/providers/arena/net.js');
    Arena.install({
      config: { agentTools: false },
      agentToolsEnabled: () => false,
      emit: (event) => events.push(event),
      post: () => {},
      streamStarted: () => {},
      streamEnded: () => {},
      rewritePrompt: (request, prompt, options) => { sent.push({ prompt, options }); return `${prompt} WRAPPED`; },
    });
    const body = agentBody('ping');
    const response = await globalThis.fetch('https://arena.ai/nextjs-api/stream/create-chat', {
      method: 'POST',
      body,
      headers: { 'content-type': 'text/plain;charset=UTF-8' },
    });
    await response.text();
    assert.strictEqual(sent.length, 0, 'nothing is wrapped');
    assert.strictEqual(seen, body, 'the message goes out as the page wrote it');
    // The reply is not on this response: it arrives on the events stream, which is wrapped whatever the setting says.
    assert.strictEqual(events.length, 0, 'and nothing is read out of the chat-opening response');
  });
});

test('with agentTools on the same message is wrapped', async () => {
  const sent = [];
  await withArenaOnAgent(() => Promise.resolve(new Response(SAMPLE, { status: 200 })), async () => {
    const Arena = require('../../extension/providers/arena/net.js');
    Arena.install({
      config: { agentTools: true },
      agentToolsEnabled: () => true,
      emit: () => {},
      post: () => {},
      streamStarted: () => {},
      streamEnded: () => {},
      rewritePrompt: (request, prompt, options) => { sent.push({ prompt, options }); return `${prompt} WRAPPED`; },
    });
    await globalThis.fetch('https://arena.ai/nextjs-api/stream/create-chat', {
      method: 'POST',
      body: agentBody('ping'),
      headers: { 'content-type': 'text/plain;charset=UTF-8' },
    });
    assert.strictEqual(sent.length, 1, 'the setting turns it back on');
  });
});

test('a tool the page ran is reported to the content script', async () => {
  const payload = { records: [{ seq_num: 0, body: JSON.stringify({ data: { type: 'tool-input-available', toolCallId: 'tc_1', toolName: 'bash', input: {} } }) }], tail: {} };
  const body = 'event: batch\nid: 0,1,0\ndata: ' + JSON.stringify(payload) + '\n\n';
  let closeBody;
  const source = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(body));
      closeBody = () => controller.close();
    },
  });
  await withArenaOnAgent(() => Promise.resolve(new Response(source, { status: 200 })), async () => {
    const events = [];
    const Arena = require('../../extension/providers/arena/net.js');
    Arena.install(makeCore(events, []));
    const response = await globalThis.fetch('https://arena.ai/api/chat/01a1eb9b-f455-7682-8d70-9cc40f65d1e4/events', { headers: { accept: 'text/event-stream' } });
    const reader = response.body.getReader();
    const firstChunk = await reader.read();
    assert.equal(firstChunk.done, false, 'the page still receives the native tool event');
    const foreign = events.find((event) => event.type === 'foreign-tool');
    assert.ok(foreign, 'the call is reported');
    assert.strictEqual(foreign.name, 'bash');
    assert.equal(events.find((event) => event.type === 'reply-end'), undefined, 'the tool does not end the reply');
    assert.ok(events.find((event) => event.type === 'page-tool-ran'), 'the repair trigger does not wait for a finish event or stream close');
    closeBody();
    await reader.read();
  });
});

// A call to a tool the page does not have — the model trying to reach our tools through the page's list — has to
// reach the content script too, or nothing corrects it and the model repeats the call.
test('a tool call that reached nothing is reported to the content script', async () => {
  const payload = {
    records: [
      { seq_num: 0, body: JSON.stringify({ data: { type: 'start', messageId: 'msg-1' } }) },
      { seq_num: 1, body: JSON.stringify({ data: { type: 'tool-input-available', toolCallId: 'tc_1', toolName: 'dsx_shell', input: {} } }) },
      { seq_num: 2, body: JSON.stringify({ data: { type: 'tool-output-error', toolCallId: 'tc_1', errorText: 'The tool failed.' } }) },
      { seq_num: 3, body: JSON.stringify({ data: { type: 'finish' } }) },
    ],
    tail: {},
  };
  const body = 'event: batch\nid: 0,1,0\ndata: ' + JSON.stringify(payload) + '\n\n';
  await withArenaOnAgent(() => Promise.resolve(new Response(body, { status: 200 })), async () => {
    const events = [];
    const Arena = require('../../extension/providers/arena/net.js');
    Arena.install(makeCore(events, []));
    const response = await globalThis.fetch('https://arena.ai/api/chat/01a1eb9b-f455-7682-8d70-9cc40f65d1e4/events', { headers: { accept: 'text/event-stream' } });
    await response.text();
    const miss = events.filter((event) => event.type === 'native-tool-miss');
    assert.equal(miss.length, 1, 'the attempt and its failure are one miss');
    assert.equal(miss[0].name, 'dsx_shell');
    assert.equal(miss[0].reason, 'not-a-tool', 'a tool the page does not have');
    // This subscription was not asked for by a message, so it is a stored chat being read, not a reply: the
    // correction must not fire on a transcript that is only being opened.
    assert.equal(miss[0].live, false, 'a stored turn is not a live miss');
  });
});

// The result sender has to know whether the page is still working, and the stream counter is not that answer: Arena
// ends a run at its review card and never closes the stream. The Stop control is drawn for exactly as long as a run
// is live, so it is the answer.
test('the page is asked whether it is still running', async () => {
  await withArenaOnAgent(() => Promise.resolve(new Response('{}', { status: 200 })), async () => {
    const Arena = require('../../extension/providers/arena/net.js');
    const api = Arena.install(makeCore([], []));
    const saved = globalThis.document;
    try {
      globalThis.document = { querySelector: () => null };
      assert.strictEqual(api.isGenerating(), false, 'no stop control means the run is over');
      globalThis.document = { querySelector: (selector) => (selector.includes('Stop generation') ? {} : null) };
      assert.strictEqual(api.isGenerating(), true, 'the old label is recognised');
      globalThis.document = { querySelector: (selector) => (selector.includes('Stop generating') ? {} : null) };
      assert.strictEqual(api.isGenerating(), true, 'and the live label, which is "Stop generating"');
      delete globalThis.document;
      assert.strictEqual(api.isGenerating(), false, 'a page with no document cannot be generating');
    } finally {
      if (saved === undefined) delete globalThis.document; else globalThis.document = saved;
    }
  });
});

// A subscription hands back the whole log, so the stored turn before this one ends first — while the page is already
// writing the new run. Counting that end closed the stream the result sender waits on, the sender then typed into a
// live run, and Arena answered with a stop: the run was killed and its result landed in a chat that had ended.
test('the stored turn\'s end does not close the stream of the run being written', async () => {
  const frame = (events) => 'event: batch\nid: 0,1,0\ndata: ' + JSON.stringify({
    records: events.map((event, index) => ({ seq_num: index, body: JSON.stringify({ data: event, id: 'x' }) })),
    tail: {},
  }) + '\n\n';
  const stored = frame([
    { type: 'start', messageId: 'stored-turn' },
    { type: 'text-delta', id: 'tc', delta: 'the previous answer' },
    { type: 'finish' },
  ]);
  const live = frame([{ type: 'start', messageId: 'new-turn' }, { type: 'text-delta', id: 'tc', delta: 'working' }, { type: 'finish' }]);
  let push;
  const source = new ReadableStream({
    start(controller) { push = (text) => controller.enqueue(new TextEncoder().encode(text)); },
  });
  await withArenaOnAgent(() => Promise.resolve(new Response(source, { status: 200 })), async () => {
    const events = [];
    let ended = 0;
    const core = makeCore(events, []);
    core.streamEnded = () => { ended += 1; };
    const Arena = require('../../extension/providers/arena/net.js');
    Arena.install(core);
    const saved = globalThis.document;
    // The run is live while the stored turn's end arrives, and over by the time the new turn ends.
    const stop = { querySelector: (selector) => (selector.includes('Stop generation') ? {} : null) };
    const idle = { querySelector: () => null };
    try {
      globalThis.document = stop;
      const response = await globalThis.fetch('https://arena.ai/api/chat/01a1eb9b-f455-7682-8d70-9cc40f65d1e4/events', { headers: { accept: 'text/event-stream' } });
      const reader = response.body.getReader();
      push(stored);
      await reader.read();
      assert.equal(ended, 0, 'the stored turn did not close a stream the page is still writing');
      const storedEnd = events.find((event) => event.type === 'reply-end');
      assert.equal(storedEnd.live, false, 'and it is not reported as a reply this page asked for');
      globalThis.document = idle;
      push(live);
      await reader.read();
      assert.equal(ended, 1, 'the run that really ended closed it, once');
    } finally {
      if (saved === undefined) delete globalThis.document; else globalThis.document = saved;
    }
  });
});

// Nothing else sends reply-end for this site, and every repair in the content script hangs off it.
test('the end of an agent reply reaches the content script', async () => {
  const payload = { records: [{ seq_num: 0, body: JSON.stringify({ data: { type: 'finish' } }) }], tail: {} };
  const body = 'event: batch\nid: 0,1,0\ndata: ' + JSON.stringify(payload) + '\n\n';
  await withArenaOnAgent(() => Promise.resolve(new Response(body, { status: 200 })), async () => {
    const events = [];
    const Arena = require('../../extension/providers/arena/net.js');
    Arena.install(makeCore(events, []));
    const response = await globalThis.fetch('https://arena.ai/api/chat/01a1eb9b-f455-7682-8d70-9cc40f65d1e4/events', { headers: { accept: 'text/event-stream' } });
    await response.text();
    const end = events.find((event) => event.type === 'reply-end');
    assert.ok(end, 'the end of the reply is reported');
    // The page fetched this chat without asking anything in it, so its last turn is a record rather than a reply:
    // reported, and left out of the repairs. See the test below for the same frame after a question.
    assert.strictEqual(end.live, false);
    assert.strictEqual(end.sessionId, '01a1eb9b-f455-7682-8d70-9cc40f65d1e4');
  });
});

// Asking a question in the chat is what turns that endpoint into an answer. The submit and the subscription are the
// two halves of one request, so the frame under test is the same as the read above.
test('the end of a reply the page asked for is live', async () => {
  const payload = { records: [{ seq_num: 0, body: JSON.stringify({ data: { type: 'finish' } }) }], tail: {} };
  const sse = 'event: batch\nid: 0,1,0\ndata: ' + JSON.stringify(payload) + '\n\n';
  const chatId = '01a1eb9b-f455-7682-8d70-9cc40f65d1e4';
  await withArenaOnAgent(async (input) => {
    const url = String(typeof input === 'string' ? input : (input && input.url) || '');
    if (url.includes('/events')) return new Response(sse, { status: 200 });
    return new Response(JSON.stringify({ id: chatId }), { status: 200 });
  }, async () => {
    const events = [];
    const Arena = require('../../extension/providers/arena/net.js');
    Arena.install(makeCore(events, []));
    await globalThis.fetch(`https://arena.ai/nextjs-api/stream/post-to-chat/${chatId}`, {
      method: 'POST',
      body: JSON.stringify({ id: chatId, userMessage: { content: 'ping' } }),
    });
    const response = await globalThis.fetch(`https://arena.ai/api/chat/${chatId}/events`, { headers: { accept: 'text/event-stream' } });
    await response.text();
    const end = events.find((event) => event.type === 'reply-end');
    assert.ok(end, 'the reply that was asked for is reported');
    assert.strictEqual(end.live, true, 'and the repairs are allowed to act on it');
  });
});

// Arena titles a chat from its first message. The block riding on the user's own text puts it in the title, so on the
// agent surface it travels as a part of its own.
test('the agent block rides in a part of its own', async () => {
  let seen = null;
  await withArenaOnAgent((input, init) => { seen = init && init.body; return Promise.resolve(new Response(SAMPLE, { status: 200 })); }, async () => {
    const Arena = require('../../extension/providers/arena/net.js');
    Arena.install(makeCore([], []));
    await globalThis.fetch('https://arena.ai/nextjs-api/stream/create-chat', { method: 'POST', body: agentBody('ping'), headers: { 'content-type': 'text/plain;charset=UTF-8' } });
    const body = JSON.parse(seen);
    assert.strictEqual(body.message.parts.length, 2, 'the block is its own part');
    assert.strictEqual(body.message.parts[0].text, 'ping', 'the user text is untouched');
    assert.match(body.message.parts[1].text, /<dsx:system>/, 'and the block is the second part');
  });
});

// ---- Findings from the branch review --------------------------------------------------------------
// A message that carries a tool result is not the user typing: the page sends the marker, and the builder answers
// with the result block. Slicing that against the marker cut it in half and the model got gibberish.
test('a tool result on the agent surface reaches the model whole', async () => {
  let seen = null;
  await withArenaOnAgent((input, init) => { seen = init && init.body; return Promise.resolve(new Response('{"id":"x"}', { status: 200 })); }, async () => {
    const Arena = require('../../extension/providers/arena/net.js');
    Arena.install({
      config: { agentTools: true },
      agentToolsEnabled: () => true,
      emit: () => {}, post: () => {}, streamStarted: () => {}, streamEnded: () => {},
      rewritePrompt: (request, prompt) => (prompt.startsWith('dsx-result:') ? '<dsx:result id="1" status="ok">OUT</dsx:result>' : `${prompt}\n\n<dsx:system>hidden</dsx:system>`),
    });
    const body = JSON.stringify({ message: { id: 'm', role: 'user', parts: [{ type: 'text', text: 'dsx-result:abc' }] }, cx: 'c' });
    await globalThis.fetch('https://arena.ai/nextjs-api/stream/create-chat', { method: 'POST', body, headers: { 'content-type': 'text/plain' } });
    const sent = JSON.parse(seen);
    assert.strictEqual(sent.message.parts.length, 1, 'the result replaces the marker rather than following it');
    assert.strictEqual(sent.message.parts[0].text, '<dsx:result id="1" status="ok">OUT</dsx:result>');
  });
});

test('with agentTools off a tool result is still delivered', async () => {
  let seen = null;
  await withArenaOnAgent((input, init) => { seen = init && init.body; return Promise.resolve(new Response('{"id":"x"}', { status: 200 })); }, async () => {
    const Arena = require('../../extension/providers/arena/net.js');
    Arena.install({
      config: { agentTools: false },
      agentToolsEnabled: () => false,
      emit: () => {}, post: () => {}, streamStarted: () => {}, streamEnded: () => {},
      rewritePrompt: (request, prompt) => '<dsx:result id="1" status="ok">OUT</dsx:result>',
    });
    const body = JSON.stringify({ message: { id: 'm', role: 'user', parts: [{ type: 'text', text: 'dsx-result:abc' }] }, cx: 'c' });
    await globalThis.fetch('https://arena.ai/nextjs-api/stream/create-chat', { method: 'POST', body, headers: { 'content-type': 'text/plain' } });
    assert.strictEqual(JSON.parse(seen).message.parts[0].text, '<dsx:result id="1" status="ok">OUT</dsx:result>', 'the setting does not swallow results');
  });
});

test('opening an agent chat does not count as a reply stream', async () => {
  let started = 0;
  await withArenaOnAgent(() => Promise.resolve(new Response('{"id":"01a1eb9b-f455-7682-8d70-9cc40f65d1e4"}', { status: 200 })), async () => {
    const Arena = require('../../extension/providers/arena/net.js');
    Arena.install({
      config: { agentTools: true },
      agentToolsEnabled: () => true,
      emit: () => {}, post: () => {}, streamStarted: () => { started += 1; }, streamEnded: () => {},
      rewritePrompt: (request, prompt) => `${prompt} BLOCK`,
    });
    await globalThis.fetch('https://arena.ai/nextjs-api/stream/create-chat', { method: 'POST', body: agentBody('ping'), headers: { 'content-type': 'text/plain' } });
    assert.strictEqual(started, 0, 'the reply arrives on the events stream, not on this response');
  });
});

// Five reads written in one reply are five tags in one text delta. The page then waits on the tool and never sends
// its own finish, so a tag has to end the stream — but ending it on the first tag told content.js the reply was over
// while four calls had not been reported yet. It sent one result, the model re-asked, and the other four came back
// in the next turn. The settle after the last frame is what puts all five in the same batch.
test('five tags in one reply end the stream once, after every call is reported', async () => {
  const LT = String.fromCharCode(60);
  const GT = String.fromCharCode(62);
  const tag = (i) => `${LT}dsx:read path="f${i}.js"${GT}${LT}/dsx:read${GT}`;
  const delta = [0, 1, 2, 3, 4].map(tag).join('\n');
  const payload = {
    records: [
      { seq_num: 0, timestamp: 0, body: JSON.stringify({ data: { type: 'start', messageId: 'msg-5' }, id: 'a' }) },
      { seq_num: 1, timestamp: 0, body: JSON.stringify({ data: { type: 'text-delta', id: 'tc', delta }, id: 'b' }) },
    ],
    tail: { seq_num: 2, timestamp: 0 },
  };
  const frame = `event: batch\nid: 0,1,0\ndata: ${JSON.stringify(payload)}\n\n`;
  let controller;
  const encoder = new TextEncoder();
  const body = new ReadableStream({ start(c) { controller = c; } });

  await withArenaOnAgent(() => Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })), async () => {
    const log = [];
    const Arena = require('../../extension/providers/arena/net.js');
    Arena.install({
      config: { agentTools: true },
      agentToolsEnabled: () => true,
      emit: () => {},
      post: (event) => log.push(event.type),
      streamStarted: () => {},
      streamEnded: () => log.push('stream-end'),
      rewritePrompt: (request, prompt) => prompt,
    });
    const response = await globalThis.fetch('https://arena.ai/api/chat/01a1eb9b-f455-7682-8d70-9cc40f65d1e4/events', {
      headers: { accept: 'text/event-stream' },
    });
    const reader = response.body.getReader();
    controller.enqueue(encoder.encode(frame));
    await reader.read();
    // The settle is 250 ms; wait past it without closing the stream, which is what a tool wait looks like.
    await new Promise((resolve) => setTimeout(resolve, 420));

    const calls = log.filter((type) => type === 'tool-call');
    assert.strictEqual(calls.length, 5, 'all five tags are reported');
    assert.strictEqual(log.filter((type) => type === 'stream-end').length, 1, 'the stream ends once');
    assert.strictEqual(log[log.length - 1], 'stream-end', 'and only after the fifth call');
    await reader.cancel();
  });
});

test('TURBOPACK blocker overrides Direct Battle decision helpers on CJS and ESM modules', async () => {
  const saved = {
    turbopack: Object.getOwnPropertyDescriptor(globalThis, 'TURBOPACK'),
    fetch: globalThis.fetch,
    location: globalThis.location,
    stream: globalThis.DsxArenaStream,
  };
  delete globalThis.TURBOPACK;
  globalThis.DsxArenaStream = require('../../extension/providers/arena/stream.js');
  globalThis.fetch = () => Promise.resolve(new Response(''));
  globalThis.location = { href: 'https://arena.ai/c/01a1e891-00d9-7c46-8e3d-8614a57c2333' };
  const netPath = require.resolve('../../extension/providers/arena/net.js');
  delete require.cache[netPath];
  try {
    const Arena = require(netPath);
    Arena.install(makeCore([], []));
    assert.strictEqual(globalThis.TURBOPACK, undefined, 'pre-runtime TURBOPACK remains undefined until page initializes it');

    // Simulate pre-runtime array queue followed by Turbopack runtime assignment { push }.
    const queued = [];
    globalThis.TURBOPACK = queued;
    let decideOut = { serveBattle: true, reason: 'draw' };
    const cjsFactory = (_ctx, mod, exportsArg) => {
      exportsArg.decideDirectBattleTurn = () => decideOut;
      exportsArg.getNextBIDTurn = () => 'battle';
    };
    queued.push([null, 441552, cjsFactory]);

    const registeredChunks = [];
    globalThis.TURBOPACK = {
      push(chunk) {
        registeredChunks.push(chunk);
        return chunk.length;
      },
    };

    const mod = { exports: {} };
    queued[0][2]({}, mod, mod.exports);
    assert.deepStrictEqual(mod.exports.decideDirectBattleTurn(), { serveBattle: false, reason: 'blocked_by_harness' });
    decideOut = { serveBattle: true, reason: 'unvoted_battle' };
    assert.deepStrictEqual(mod.exports.decideDirectBattleTurn(), { serveBattle: true, reason: 'unvoted_battle' });
    assert.strictEqual(mod.exports.getNextBIDTurn(), 'direct');

    // Also verify post-runtime ESM ctx.s chunk registration (including DIRECT_BATTLE_SKIP_DELAY_MS).
    let esmBindings = null;
    const esmFactory = (ctx) => {
      const fnDecide = () => ({ serveBattle: true, reason: 'draw' });
      const fnNext = () => 'battle';
      ctx.s(['decideDirectBattleTurn', () => fnDecide, 'getNextBIDTurn', () => fnNext, 'DIRECT_BATTLE_SKIP_DELAY_MS', 0, 30000]);
    };
    globalThis.TURBOPACK.push([null, 622515, esmFactory]);
    assert.strictEqual(registeredChunks.length, 1);
    registeredChunks[0][2]({
      s(entries) { esmBindings = entries; },
    }, { exports: {} }, {});
    assert.deepStrictEqual(esmBindings[1]()(), { serveBattle: false, reason: 'blocked_by_harness' });
    assert.strictEqual(esmBindings[3]()(), 'direct');
    assert.strictEqual(esmBindings[6], 0);
  } finally {
    delete globalThis.TURBOPACK;
    if (saved.turbopack) Object.defineProperty(globalThis, 'TURBOPACK', saved.turbopack);
    globalThis.fetch = saved.fetch;
    if (saved.location === undefined) delete globalThis.location; else globalThis.location = saved.location;
    globalThis.DsxArenaStream = saved.stream;
    delete require.cache[netPath];
  }
});

test('skip-direct-battle and retry-evaluation-session-message streams rewrite dsx tool calls and emit reply-end', async () => {
  const LT = String.fromCharCode(60);
  const GT = String.fromCharCode(62);
  const bodyWithTool = [
    `a0:${JSON.stringify(`Running ${LT}dsx:read${GT}README.md${LT}/dsx:read${GT}`)}`,
    'ad:{"finishReason":"stop"}',
  ].join('\n') + '\n';
  await withArena(() => Promise.resolve(new Response(bodyWithTool, { status: 200 })), async () => {
    const events = [];
    const posts = [];
    const Arena = require('../../extension/providers/arena/net.js');
    Arena.install(makeCore(events, posts));

    const skipRes = await globalThis.fetch('https://arena.ai/nextjs-api/stream/skip-direct-battle/01a1e891-00d9-7c46-8e3d-8614a57c2333', {
      method: 'POST',
      body: JSON.stringify({ messageAId: 'msg-a', messageBId: 'msg-b', modelAMessageId: 'msg-skip-1' }),
      headers: { 'content-type': 'text/plain;charset=UTF-8' },
    });
    const skipOut = await skipRes.text();

    const retryRes = await globalThis.fetch('https://arena.ai/nextjs-api/stream/retry-evaluation-session-message/01a1e891-00d9-7c46-8e3d-8614a57c2333/messages/msg-retry-2', {
      method: 'POST',
      body: JSON.stringify({}),
      headers: { 'content-type': 'text/plain;charset=UTF-8' },
    });
    const retryOut = await retryRes.text();

    assert.ok(!skipOut.includes(`${LT}dsx:read`), 'skip-direct-battle strips dsx tags');
    assert.ok(!retryOut.includes(`${LT}dsx:read`), 'retry strips dsx tags');
    const ends = events.filter((e) => e.type === 'reply-end');
    assert.strictEqual(ends.length, 2, 'both skip and retry emit reply-end');
    assert.strictEqual(ends[0].messageId, 'msg-skip-1');
    assert.strictEqual(ends[1].messageId, 'msg-retry-2');
    assert.strictEqual(posts.filter((p) => p.type === 'tool-call').length, 2, 'tool calls inside skip and retry streams execute');
  });
});
