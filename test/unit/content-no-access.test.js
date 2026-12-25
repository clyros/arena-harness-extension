'use strict';

// Measured on Linear 2026-11-26: asked to find a file in the configured workspace, the agent answered "I don't have
// access to F:\Project\extension here. Upload manifest.json…" — it had read the path out of the prompt and still
// handed the command back to the person. The page's own agent persona outranks a reminder block, so the reply is
// answered with a correction written as a result, the same way a page-tool miss is.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const CONTENT = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'content.js'), 'utf8');

test('a reply that claims the machine is out of reach is answered', () => {
  assert.ok(CONTENT.includes('message.handBack === true'), 'the verdict comes from the hook, which has the protocol');
  // The content script's world does not load lib/protocol.js: reaching for it there threw
  // "Uncaught ReferenceError: Protocol is not defined" on every reply-end, measured live 2026-11-26.
  assert.ok(!CONTENT.includes('Protocol.isHandBack'), 'and it is never called from a world that cannot see it');
  assert.ok(CONTENT.includes('command: \'no-access\''), 'the correction goes back through the composer');
});

test('the correction only fires where it cannot be the truth about a result', () => {
  assert.ok(CONTENT.includes('message.toolCalled || toolSteps !== 0'), 'a job that already ran something is left alone');
  assert.ok(CONTENT.includes('!message.toolCalled'), 'a reply that wrote a tag is not a refusal');
  assert.ok(CONTENT.includes("if (settings.agentTools === false) { console.debug('[dsx] hand-back: tags are off')"), 'a site with the tags switched off is left alone');
  assert.ok(CONTENT.includes('if (attachmentsThisTurn > 0)'), 'and a file the person really did attach is asked for, not corrected');
  assert.ok(CONTENT.includes('NO_ACCESS_GAP_MS'), 'one correction per chat per window, so a stubborn model cannot loop');
});

test('correction explains the external protocol',()=>{assert.ok(CONTENT.includes('external execution protocol, not native model tools'));assert.ok(CONTENT.includes('do not claim success before receiving its result'));});
test('a reply the site rewrote is answered too, without being counted as a turn', () => {
  // The verdict is read from the message text, and Linear replaces that text after the turn closes. The rewritten
  // message arrives as `reply-updated`, which answers the refusal without touching the turn counters.
  const body = CONTENT.slice(CONTENT.indexOf("case 'reply-updated'"), CONTENT.indexOf("case 'stream-end'"));
  assert.ok(body.includes('repairHandBack(message)'));
  assert.ok(!body.includes('chatStats'), 'it is the same turn, not a new one');
  assert.ok(!body.includes('liveMessageIds'), 'and it does not widen adoption');
});

test('the correction hands over the file instead of arguing', () => {
  // Measured 2026-11-27, after the correction told it exactly what to write: "Writing those tags would not give me
  // filesystem access in this chat, so I can't honestly claim to run them." The answer to a model that does not
  // believe the tags run is not a better sentence, it is the file's own text.
  assert.ok(CONTENT.includes('async function fetchForHandBack()'));
  assert.ok(CONTENT.includes("runHostTool('glob'"), 'a bare file name is searched for in the workspace');
  assert.ok(CONTENT.includes("runHostTool('read'"), 'and a path is read directly');
  assert.ok(CONTENT.includes('const pendingFetches = new Map();'));
  assert.ok(CONTENT.includes('const waitingFetch = pendingFetches.get(message.id);'), 'the answer comes back as an exit');
  assert.ok(CONTENT.includes('The local client completed a read of'));
  assert.ok(CONTENT.includes('This read does not establish write permission or test success'), 'read evidence is not write or test evidence');
});

test('a ready MCP server the model says it cannot reach is called and handed back', () => {
  // Measured 2026-11-27, with xt-forge ready and named in the prompt: "I still can't reach XT Forge from this chat,
  // so no test ran… send its MCP server URL". A model that routes MCP through its own connector directory will not
  // call it, so the harness makes the call — the same repair a file gets.
  assert.ok(CONTENT.includes('function mcpHandBackFor(answer)'));
  assert.ok(CONTENT.includes("server.status !== 'ready'"), 'only a server that is actually up');
  assert.ok(CONTENT.includes('function discoveryToolOf(server)'), 'the tool that says what the server can do');
  assert.ok(CONTENT.includes("runHostTool('mcp', '{}'"), 'the call goes through the host');
  assert.ok(CONTENT.includes('I ran ${tool.name} on ${server.name} myself'));
  assert.ok(CONTENT.includes('command: \'mcp-hand-back\''));
  assert.ok(CONTENT.includes('function repairHandBack(message)'), 'and one entry point decides between it and the file');
});

test('a refusal that arrives before the server list is waited for, not dropped', () => {
  // The host builds its list of servers when the page loads, and the first reply of a session can beat it: measured
  // 2026-11-27, the first two refusals of a new chat arrived with no server known, and the hand-back said nothing.
  assert.ok(CONTENT.includes('function waitForMcpList(timeoutMs)'));
  assert.ok(CONTENT.includes('if (!mcpServers.length && /\\bmcp\\b|forge/i.test(ask'), 'the empty list is the case to wait on');
  assert.ok(CONTENT.includes('waitForMcpList(20000).then('), 'bounded, and it retries once');
});

test('the request decides, not the apology', () => {
  // Measured 2026-11-27, twice in a row: "I don't have access to your local F://Project//extension folder" got nothing
  // because it did not contain the word "upload", while the same request phrased with "upload" got its file. The ask
  // is the signal; how the model apologised is noise.
  assert.ok(CONTENT.includes('const ask = lastUserText();'));
  assert.ok(CONTENT.includes('const target = fetchTarget(ask);'), 'a file named in the request is looked up');
  assert.ok(CONTENT.includes('const REFUSES_ACCESS ='));
  assert.ok(CONTENT.includes("const server = mcpHandBackFor(answer) || mcpHandBackFor(ask);"), 'and a server named in either');
});

test('no proof mutations',()=>{assert.ok(CONTENT.includes('refusalRecovery.claim'));assert.ok(!CONTENT.includes('async function proveWrite(message)'));});