'use strict';

// The user's instruction files travel in every opening message. A folder near the top of a
// drive can carry a hundred kilobytes of them, and a site that caps the query string refuses
// the message outright. The cap keeps the start and the end, where the rules are, and says
// what was dropped so a trim cannot be mistaken for the whole file.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const Protocol = require(path.join(__dirname, '..', '..', 'extension', 'lib', 'protocol.js'));

test('truncateExtra leaves short text untouched', () => {
  const text = 'short instructions';
  assert.equal(Protocol.truncateExtra(text), text);
});

test('truncateExtra caps a huge text and keeps both ends', () => {
  const head = 'TOP-RULES '.repeat(2000);
  const middle = 'MIDDLE '.repeat(20000);
  const tail = 'TAIL-RULES '.repeat(2000);
  const text = head + middle + tail;
  const out = Protocol.truncateExtra(text);
  assert.ok(out.length <= Protocol.EXTRA_BUDGET_CHARS + 200, 'cap holds with the note added');
  assert.ok(out.startsWith('TOP-RULES'), 'the head survives');
  assert.ok(out.includes('TAIL-RULES'), 'the tail survives');
  assert.equal(out.slice(-100), text.slice(-100), 'the last characters match the original tail');
  assert.ok(/characters of additional instructions omitted/.test(out), 'the note names what was dropped');
});

test('truncateExtra survives an empty or missing value', () => {
  assert.equal(Protocol.truncateExtra(''), '');
  assert.equal(Protocol.truncateExtra(null), '');
  assert.equal(Protocol.truncateExtra(undefined), '');
});

test('injectPrompt caps env.extra in the outgoing prompt', () => {
  const huge = 'x'.repeat(200000);
  const env = { assistant: 'the assistant', cwd: 'F:/x' };
  const out = Protocol.injectPrompt('hi', env, { full: true, compact: true, agents: true, extra: huge, mcp: null });
  assert.ok(out.length < 20000, 'a 200k instruction file cannot reach the wire');
  assert.ok(/characters of additional instructions omitted/.test(out), 'the note survives into the final prompt');
  assert.ok(out.length > 1000, 'the prompt is still substantial');
});

test('injectPrompt passes an under-budget extra through unchanged', () => {
  const small = 'be brief';
  const env = { assistant: 'the assistant', cwd: 'F:/x' };
  const out = Protocol.injectPrompt('hi', env, { full: true, compact: true, agents: true, extra: small, mcp: null });
  assert.ok(out.includes('be brief'), 'short instructions reach the prompt whole');
});

// Google AI Mode refuses a large query outright, so it asks for a budget of 0. That is a different
// outcome from a trimmed file: nothing is sent and no note claims anything was dropped.
test('truncateExtra with a budget of 0 sends nothing', () => {
  assert.equal(Protocol.truncateExtra('be brief', 0), '');
  assert.equal(Protocol.truncateExtra('x'.repeat(50000), 0), '');
});

test('truncateExtra honours a budget smaller than the default', () => {
  const text = 'A'.repeat(4000);
  const out = Protocol.truncateExtra(text, 1000);
  assert.ok(out.length <= 1000 + 200, 'the smaller cap holds with the note added');
  assert.ok(/characters of additional instructions omitted/.test(out), 'the note still names what was dropped');
});

test('injectPrompt with extraBudget 0 leaves the instruction files off the wire', () => {
  const huge = 'x'.repeat(12000);
  const env = { assistant: 'the assistant', cwd: 'F:/x' };
  const out = Protocol.injectPrompt('hi', env, { full: true, compact: true, agents: true, extra: huge, mcp: null, extraBudget: 0 });
  assert.ok(!out.includes('Additional instructions from the user'), 'no instruction block at all');
  assert.ok(out.length < 3000, 'the prompt is only the query and the reminder');
  assert.equal(out.startsWith('hi'), true, 'the user text still leads');
});

test('injectPrompt still sends a budgeted extra when the budget is not zero', () => {
  const env = { assistant: 'the assistant', cwd: 'F:/x' };
  const out = Protocol.injectPrompt('hi', env, { full: true, compact: true, agents: true, extra: 'be brief', mcp: null, extraBudget: 500 });
  assert.ok(out.includes('be brief'), 'a small budget keeps the text whole');
});