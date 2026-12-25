'use strict';

// A tool result is not a new turn. The whole reminder rode on every delivery — measured 2026-12-03, 4,001 characters
// for a Linear result, and one session's evidence log holds 518 deliveries, which is about 2 MB of hidden text the
// model re-reads on every call. The contract is already in the conversation, so a result now carries one line saying
// what to do next, plus the two blocks this site cannot do without, and the full reminder returns every fifth time.

const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../../extension/lib/protocol.js');

const ENV = {
  platform: 'win32', cwd: 'F:/work', home: 'C:/Users/me', defaultShell: 'bash', shells: ['bash'],
  permissionMode: 'workspace', tools: ['read', 'write', 'edit', 'glob', 'grep', 'shell', 'mcp', 'plan', 'todo'],
};
const LINEAR = { ...ENV, assistant: 'Linear Agent' };
const RESULT = '<dsx:result id="a">ok</dsx:result>';

test('a result envelope is a fraction of the reminder it replaces', () => {
  const full = P.injectPrompt(RESULT, LINEAR, { full: false, assertAccess: true, tagStyle: 'space' });
  const envelope = P.injectPrompt(RESULT, LINEAR, { full: false, assertAccess: true, tagStyle: 'space', reminder: false, envelope: true });
  // Half was the line when the envelope was a bare "continue"; the directive that names the tags added ~100. The
  // point is the order of magnitude — a result is not a re-run of the contract — not a magic number.
  assert.ok(envelope.length < full.length * 0.6, `envelope ${envelope.length} chars against ${full.length}`);
  assert.match(envelope, /Result received\. Continue the task/);
  // The line that was missing on 2026-12-03, when the agent described what it would do instead of writing a tag.
  assert.match(envelope, /The tags are how you reach this machine/);
});

test('an envelope keeps the blocks a site cannot do without', () => {
  const envelope = P.injectPrompt(RESULT, LINEAR, { full: false, assertAccess: true, tagStyle: 'space', reminder: false, envelope: true });
  // Linear's own agent otherwise answers that it cannot reach the machine, which ends the job.
  assert.match(envelope, /not a native model tool/);
  // And an attribute-less tag is autolinked on this site, so the bracket is gone before the scanner sees it.
  assert.match(envelope, /space before the closing bracket/);
});

test('a site with neither block still gets told to continue', () => {
  // `reminder:false` on its own sends the result and nothing else, which reads as a conversation ending.
  const envelope = P.injectPrompt(RESULT, ENV, { full: false, reminder: false, envelope: true });
  assert.match(envelope, /Continue the task/);
  assert.ok(envelope.length < 400, `${envelope.length} chars`);
});

test('every third delivery carries the reminder again', () => {
  // Every fifth until 2026-12-03: a chat answered two plain requests with prose instead of a tag, and the cheaper
  // schedule is not worth a model that forgets it has hands.
  const due = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((n) => P.resultReminderDue(n));
  assert.deepEqual(due, [true, false, false, true, false, false, true, false, false, true, false]);
  // An unreadable count is not a reason to drop the contract.
  assert.equal(P.resultReminderDue(0), true);
  assert.equal(P.resultReminderDue(undefined), true);
});
