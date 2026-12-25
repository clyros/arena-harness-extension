'use strict';

// DeepSeek rejects the long opening prompt as "Content is too long" but accepts the short reminder its
// retry path sends. The compact first prompt is the same reminder with the model named.

const test = require('node:test');
const assert = require('node:assert/strict');
const Protocol = require('../../extension/lib/protocol.js');

const ENV = {
  platform: 'win32',
  defaultShell: 'pwsh',
  shells: ['pwsh'],
  home: 'C:\\u',
  cwd: 'C:\\w',
  features: ['attachments'],
  assistant: 'DeepSeek V4.1 Flash',
  extra: '',
  mcp: [],
};

test('the compact first prompt is short, keeps every tool tag, and still strips back to the user text', () => {
  const full = Protocol.injectPrompt('hey', ENV, { full: true });
  const compact = Protocol.injectPrompt('hey', ENV, { full: true, compact: true });
  assert.ok(compact.length < 4000, `compact prompt is ${compact.length} chars`);
  assert.ok(compact.length < full.length);
  assert.match(compact, /You are DeepSeek V4\.1 Flash\./);
  for (const tag of ['read', 'write', 'edit', 'glob', 'grep', 'shell', 'poll', 'kill']) {
    assert.match(compact, new RegExp(`<dsx:${tag}\\b`));
  }
  assert.equal(Protocol.stripInjected(compact), 'hey');
});

test('the full prompt still has the detailed tool examples', () => {
  const full = Protocol.injectPrompt('hey', ENV, { full: true });
  assert.match(full, /Run a command:/);
  assert.match(full, /Replace exact text in a file/);
});
