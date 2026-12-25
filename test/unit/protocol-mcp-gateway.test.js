'use strict';

// The prompt used to paste every MCP server's catalogue into the message. Measured 2026-11-26 on this machine: REA
// alone is 272 tools, and the block was cut mid-list ("[The list was cut: more tools exist than fit here.]"). xt-forge
// is a gateway — 4 tools, 1.2 KB of schema — that lists, describes and runs the servers behind it. When one is
// mounted the block carries the gateway and names the rest with a count.

const test = require('node:test');
const assert = require('node:assert');
const Protocol = require('../../extension/lib/protocol.js');

const GATEWAY = {
  name: 'xt-forge',
  status: 'ready',
  tools: [
    { name: 'xt_discover', params: [{ name: 'query', type: 'string', required: false }], description: 'Discover tools' },
    { name: 'xt_schema', params: [{ name: 'name', type: 'string', required: true }], description: 'Schema for one' },
    { name: 'xt_call', params: [{ name: 'server', type: 'string', required: false }], description: 'Run one' },
    { name: 'xt_batch', params: [], description: 'Run several' },
  ],
};

const bigServer = (name, count) => ({
  name,
  status: 'ready',
  tools: Array.from({ length: count }, (_, i) => ({ name: `${name}_tool_${i}`, params: [{ name: 'path', type: 'string', required: true }], description: 'Does a thing with the path' })),
});

test('with a gateway mounted, its tools go in and the others are named as their own', () => {
  const text = Protocol.describeMcp([GATEWAY, bigServer('rea', 272), bigServer('brave-devtools', 30)]);
  assert.match(text, /xt_discover/);
  assert.match(text, /xt_schema/);
  assert.match(text, /xt_call/);
  // They are not behind the gateway, and saying they were cost a real call: measured 2026-11-27, told "Behind
  // xt-forge: chrome-devtools", the model asked the gateway for `chrome-devtools:evaluate_script` and was refused.
  assert.match(text, /Called by their own name, not through xt-forge: rea, brave-devtools/);
  assert.doesNotMatch(text, /Behind xt-forge: rea/, 'no false claim about what it reaches');
  assert.doesNotMatch(text, /rea_tool_0/, 'no raw catalogue');
  assert.doesNotMatch(text, /brave-devtools_tool_0/, 'none of the others either');
});

test('the gateway block is a fraction of the raw one', () => {
  const servers = [GATEWAY, bigServer('rea', 272)];
  const gatewayText = Protocol.describeMcp(servers);
  const rawText = Protocol.describeMcp([bigServer('rea', 272)]);
  assert.ok(gatewayText.length < 2000, `gateway block is ${gatewayText.length} chars`);
  assert.ok(gatewayText.length * 4 < rawText.length, `gateway ${gatewayText.length} vs raw ${rawText.length}`);
});

test('without a gateway nothing changes', () => {
  const text = Protocol.describeMcp([bigServer('rea', 3)]);
  assert.match(text, /rea_tool_0/);
  assert.match(text, /Server rea:/);
});

test('a server that merely has a discover tool is not a gateway', () => {
  const half = { name: 'half', status: 'ready', tools: [{ name: 'xt_discover', params: [] }, { name: 'search', params: [] }] };
  const text = Protocol.describeMcp([half, bigServer('rea', 3)]);
  assert.match(text, /rea_tool_0/, 'it is listed like any other');
});

test('every message names the servers, not just the first one', () => {
  // The long catalogue rides on the first message of a chat, and that message is often sent before the host has
  // finished starting the servers. The reminder used to say "the servers, which you were told about" to a model that
  // had been told nothing — measured 2026-11-27, "XT Forge isn't connected in this chat". The short list is on every
  // message, so the promise is true even when the first one missed the catalogue.
  const env = { cwd: 'F:////Project////extension', mcp: [GATEWAY, { name: 'rea', status: 'ready', tools: [{ name: 'rea_run' }] }, { name: 'dead', status: 'failed', tools: [] }] };
  const short = Protocol.injectPrompt('hello', env, { full: false });
  assert.match(short, /Ready here: xt-forge \(/, 'the gateway is named');
  assert.match(short, /rea \(rea_run\)/, 'and the others with their tools');
  assert.ok(!short.includes('dead ('), 'a server that failed is not offered');
  assert.ok(!Protocol.injectPrompt('hello', { cwd: 'x', mcp: [] }, { full: false }).includes('Ready here'), 'and nothing is said when there are none');
});

test('the reminder names at most eight tools per server', () => {
  // rea lists 272 tools. Naming them all on every message put 8 KB of prompt in front of the model on each turn, with
  // the line that mattered buried in the middle — measured 2026-11-27.
  const many = Array.from({ length: 160 }, (_, i) => ({ name: `t${i}` }));
  const short = Protocol.injectPrompt('hello', { cwd: 'x', mcp: [{ name: 'rea', status: 'ready', tools: many }] }, { full: false });
  const at = short.indexOf('Ready here:');
  const line = short.slice(at, at + 130);
  assert.match(line, /t0, t1, t2, t3, t4, t5, t6, t7, \+152 more/);
  assert.ok(!line.includes('t8,'), 'the ninth name is not listed');
});
