'use strict';

// A chat that is reloaded shows its past calls again, read back out of the transcript. The answer each one was given is
// in that transcript too, as the result message the model received, so the card can show what the call did instead of
// reading like a failure. These tests cover the two halves: the result block survives a round trip, and both sides
// pass it across.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const Protocol = require('../../extension/lib/protocol.js');

const read = (name) => fs.readFileSync(path.join(__dirname, '..', '..', 'extension', name), 'utf8');
const CONTENT = read('content.js');
const HOOK = read('page-hook.js');

test('a result block carries the call it answers and what it did', () => {
  const block = Protocol.buildResultMessage({
    id: 'message-abc-1',
    tool: 'shell',
    command: 'echo hi',
    status: 'ok',
    code: 0,
    durationMs: 745,
    output: 'hi',
  });
  const [result] = Protocol.parseResultMessages(block);
  assert.equal(result.id, 'message-abc-1');
  assert.equal(result.status, 'ok');
  assert.equal(result.code, 0);
  assert.equal(result.durationMs, 745);
  assert.equal(result.output, 'hi');
  assert.equal(result.command, 'echo hi');
});

test('a batch of results is read back one block at a time', () => {
  const batch = [
    { id: 'm-1', status: 'ok', code: 0, durationMs: 12, output: 'one' },
    { id: 'm-2', status: 'failed', code: 1, durationMs: 30, output: 'two' },
  ].map((result) => Protocol.buildResultMessage(result)).join('\n\n');
  const results = Protocol.parseResultMessages(batch);
  assert.deepEqual(results.map((result) => result.id), ['m-1', 'm-2']);
  assert.deepEqual(results.map((result) => result.status), ['ok', 'failed']);
});

test('the content script hands the transcript results to the hook', () => {
  assert.match(CONTENT, /function collectResultText\(\)/, 'the results are gathered from the rendered messages');
  assert.match(CONTENT, /const resultText = collectResultText\(\);/, 'once per pass, not once per row');
  assert.match(CONTENT, /type: 'adopt-text',\n\s*adoptId,\n\s*text,\n\s*resultText,/, 'and travel with the text');
});

test('the hook gives an adopted call the answer that names it', () => {
  assert.match(HOOK, /const recovered = new Map\(\);/, 'answers are keyed by the call they answer');
  assert.match(HOOK, /Protocol\.parseResultMessages\(resultText\)/);
  assert.match(HOOK, /\.\.\.\(answer \? \{ result: answer \} : \{\}\)/, 'and only a call with an answer carries one');
});

test('a call this tab already ran reads as history, not as a failure', () => {
  assert.match(CONTENT, /if \(executedIds\(\)\.has\(event\.id\)\) \{[\s\S]{0,400}status: 'replayed'/);
  assert.match(CONTENT, /event\.result/, 'a recovered answer is stored before that check, so it wins');
  const CARDS = read('cards.js');
  assert.match(CARDS, /replayed: \(\) => \(\{ iconName: 'clock'.*from history/);
});
