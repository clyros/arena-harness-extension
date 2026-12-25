'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { executionFixture } = require('./execution-regression-fixture.cjs');
const CONTENT = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'content.js'), 'utf8');

test('duplicate tool events are rejected before they can reset recovery state', () => {
  const start = CONTENT.indexOf("case 'tool-call':");
  const end = CONTENT.indexOf("case 'adopt-end':", start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const handler = CONTENT.slice(start, end);

  assert.match(handler, /const accepted = handleToolCall\(message\);/);
  assert.match(handler, /if \(!accepted\) break;/);
  assert.match(handler, /recovery\.toolCall\(\{ accepted, tool: message\.tool \}\);/);
  assert.ok(
    handler.indexOf('const accepted = handleToolCall(message);') < handler.indexOf('recovery.toolCall('),
    'the call handler must decide first, so replayed ids do not count as work',
  );
});

test('local tool activity is reported so the page can clear a blocking continuation card', () => {
  assert.match(CONTENT, /function reportToolWorkState\(sessionId\)/);
  assert.match(CONTENT, /type: 'tool-work-state', pending, sessionId: activeSession/);
  assert.match(CONTENT, /reportToolWorkState\(message\.sessionId \|\| chatSessionId\(\)\)/);
  assert.match(CONTENT, /reportToolWorkState\(sessionId\);[\s\S]*type: 'send-results'/);
});

test('equal command text in a later reply is not evidence of a duplicate', () => {
  const h = executionFixture();
  h.run({ id: 'first', command: 'npm test', cwd: 'client' }); h.finish('client: 4 passed', { id: 'first' });
  h.b.turn.id = 'turn-2';
  h.run({ id: 'second', command: 'npm test', cwd: 'server' }); h.finish('server: 7 passed', { id: 'second' });
  h.run({ id: 'third', command: 'npm test', cwd: 'client' }); h.finish('client: 5 passed', { id: 'third' });
  assert.deepEqual(h.posted.map(m => [m.command, m.cwd]), [['npm test','client'], ['npm test','server'], ['npm test','client']]);
  assert.deepEqual(h.sent.map(m => m.output), ['client: 4 passed', 'server: 7 passed', 'client: 5 passed']);
});

test('a reused card ID cannot serve cached output for a changed execution payload', () => {
  const shell = { kind: 'shell', command: 'echo same', shell: 'sh', cwd: 'client', attributes: {} };
  const grep = { kind: 'grep', command: 'alpha', path: 'src', attributes: { path: 'src', glob: '*.js', context: '1' } };
  for (const [first, change] of [
    [shell, { command: 'echo  same' }], [shell, { shell: 'bash' }], [shell, { cwd: 'server' }],
    [shell, { timeoutSeconds: 45 }], [shell, { attributes: { background: 'true' } }],
    [grep, { kind: 'glob' }], [grep, { command: 'beta' }],
    [grep, { attributes: { ...grep.attributes, glob: '*.ts' } }],
    [grep, { attributes: { ...grep.attributes, context: '3' } }],
  ]) {
    const h = executionFixture();
    h.run(first); h.finish('old answer'); h.b.turn.id = 'turn-2'; h.run({ ...first, ...change });
    assert.equal(h.sent.length, 1, `must not replay old answer for ${JSON.stringify(change)}`);
    assert.equal(h.posted.length, 2, 'dispatch lets the host compare its journal claim');
  }
});

test('task-review dismissal waits until local result delivery is complete', () => {
  assert.match(CONTENT, /const pendingResultSessions = new Map\(\);/);
  assert.match(CONTENT, /function hasPendingToolWork\(sessionId\)[\s\S]*pendingResultSessions\.values\(\)/);
  assert.match(CONTENT, /pendingResultSessions\.set\(tool\.id, tool\.sessionId \|\| chatSessionId\(\)\)/);
  assert.match(CONTENT, /pendingResultSessions\.delete\(message\.id\)\) reportToolWorkState\(\)/);
  assert.match(CONTENT, /function dismissProviderPrompt\(root\)/);
  // The card is settled even while a result is waiting to be delivered: it is what blocks the next turn.
  assert.match(CONTENT, /ui\.dismissPrompt\(root, \{ localToolWorkPending: hasPendingToolWork\(chatSessionId\(\)\) \}\)/);
});

test('a new user turn does not inherit a stale task-list auto-nudge flag', () => {
  const start = CONTENT.indexOf("case 'user-turn':");
  const end = CONTENT.indexOf("case 'stream-start':", start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const handler = CONTENT.slice(start, end);

  assert.match(handler, /todoTouchedThisTurn = false;/);
  // Clearing the last job's list is allowed here, but a new turn must never arm the automatic nudge.
  assert.doesNotMatch(handler, /todoTouchedThisTurn = true/);
});

test('a reported page tool takes the sandbox repair path before empty and todo nudges', () => {
  const start = CONTENT.indexOf('  function mainReplyEnd(message) {');
  const end = CONTENT.indexOf('\n  // A reply that ended without a tag', start);
  assert.notEqual(start, -1);
  assert.ok(end > start);
  const handler = CONTENT.slice(start, end);
  const pageTool = handler.indexOf('if ((pageToolsThisTurn || nativeMissThisTurn) && !dsxTagThisTurn)');
  const correction = handler.indexOf('sandboxCorrectionLater(message);');
  const todoNudge = handler.indexOf('if (nudgeLater(message))');
  const emptyNudge = handler.indexOf('emptyReplyLater(message);');
  assert.ok(pageTool >= 0 && correction > pageTool, 'a native page tool is corrected first');
  assert.ok(todoNudge > correction && emptyNudge > todoNudge, 'the same reply cannot also schedule todo or empty recovery');
});

test('a stale result marker only exposes resend for undelivered local tool cards', () => {
  const start = CONTENT.indexOf("case 'result-marker-stale':");
  const end = CONTENT.indexOf("case 'result-failed':", start);
  assert.notEqual(start, -1);
  assert.ok(end > start);
  const handler = CONTENT.slice(start, end);
  assert.match(handler, /Array\.isArray\(message\.missingIds\)/);
  assert.match(handler, /if \(!store\.get\(id\)\) continue;/);
  assert.match(handler, /store\.set\(id, \{ sendFailed: true \}\)/);
});
