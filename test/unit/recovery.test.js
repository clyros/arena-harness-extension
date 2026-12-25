'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createRecovery } = require('../../extension/lib/recovery.js');

const RETRY = { parallel_chat_limit: 20000, rate_limit_reached: 45000 };

test('a cut-off call is answered, but only a few in a row', () => {
  const recovery = createRecovery({ maxIncomplete: 3 });
  assert.equal(recovery.allowIncomplete(), true);
  assert.equal(recovery.allowIncomplete(), true);
  assert.equal(recovery.allowIncomplete(), true);
  assert.equal(recovery.allowIncomplete(), false);
});

test('a call that arrives whole starts the count again', () => {
  const recovery = createRecovery({ maxIncomplete: 2 });
  recovery.allowIncomplete();
  recovery.allowIncomplete();
  assert.equal(recovery.allowIncomplete(), false);
  recovery.callCompleted();
  assert.equal(recovery.allowIncomplete(), true);
});

test('a reply the user stopped, or one that is not live, is left alone and not counted', () => {
  const recovery = createRecovery({ maxIncomplete: 1 });
  assert.equal(recovery.allowIncomplete({ aborted: true }), false);
  assert.equal(recovery.allowIncomplete({ live: false }), false);
  assert.deepEqual(recovery.counts(), { incomplete: 0, refusals: 0, nudges: 0, empty: 0, sandbox: 0 });
  assert.equal(recovery.allowIncomplete(), true);
});

test('a refusal waits as long as the site asks, then longer each time, then gives up', () => {
  const recovery = createRecovery({ maxRefusals: 3, retryMs: RETRY, defaultRetryMs: 15000 });
  assert.equal(recovery.refusal('rate_limit_reached'), 45000);
  assert.equal(recovery.refusal('rate_limit_reached'), 67500);
  assert.equal(recovery.refusal('rate_limit_reached'), 90000);
  assert.equal(recovery.refusal('rate_limit_reached'), null);
});

test('a reason the site never named gets the default wait', () => {
  const recovery = createRecovery({ retryMs: RETRY, defaultRetryMs: 15000 });
  assert.equal(recovery.refusal('something_new'), 15000);
});

test('a reply that goes through clears the refusals', () => {
  const recovery = createRecovery({ maxRefusals: 1, retryMs: RETRY });
  assert.equal(recovery.refusal('parallel_chat_limit'), 20000);
  assert.equal(recovery.refusal('parallel_chat_limit'), null);
  recovery.replyOk();
  assert.equal(recovery.refusal('parallel_chat_limit'), 20000);
});

test('the user writing something starts both counts again', () => {
  const recovery = createRecovery({ maxIncomplete: 1, maxRefusals: 1, retryMs: RETRY });
  recovery.allowIncomplete();
  recovery.refusal('rate_limit_reached');
  assert.deepEqual(recovery.counts(), { incomplete: 1, refusals: 1, nudges: 0, empty: 0, sandbox: 0 });
  recovery.userTurn();
  assert.deepEqual(recovery.counts(), { incomplete: 0, refusals: 0, nudges: 0, empty: 0, sandbox: 0 });
});

// ---- The reminder that the task list is not finished -----------------------------------------------

const STALLED = { live: true, toolCalled: false, failed: false, answer: 'I have updated the parser.', openTasks: 2, listTouched: true, stopped: false, plan: false };

test('a reply with no tag and open tasks is reminded of them', () => {
  assert.equal(createRecovery().allowNudge(STALLED), true);
});

test('nothing is said when the reply was not a stall', () => {
  const recovery = createRecovery({ maxNudges: 99 });
  assert.equal(recovery.allowNudge({ ...STALLED, toolCalled: true }), false, 'the reply held a call');
  assert.equal(recovery.allowNudge({ ...STALLED, failed: true }), false, 'the site refused it; that has its own repair');
  assert.equal(recovery.allowNudge({ ...STALLED, live: false }), false, 'a resumed reply is not the live one');
  assert.equal(recovery.allowNudge({ ...STALLED, openTasks: 0 }), false, 'the list is finished');
  assert.equal(recovery.allowNudge({ ...STALLED, listTouched: false }), false, 'a list left open by an earlier job');
  assert.equal(recovery.allowNudge({ ...STALLED, stopped: true }), false, 'the user stopped the reply');
  assert.equal(recovery.allowNudge({ ...STALLED, plan: true }), false, 'plan mode waits for the user on purpose');
  assert.deepEqual(recovery.counts(), { incomplete: 0, refusals: 0, nudges: 0, empty: 0, sandbox: 0 }, 'none of these used up a reminder');
});

test('a reply that ends on a question is waiting for the user', () => {
  const recovery = createRecovery();
  assert.equal(recovery.allowNudge({ ...STALLED, answer: 'Should I use the old API or the new one?' }), false);
  assert.equal(recovery.allowNudge({ ...STALLED, answer: 'Should I go on?  \n' }), false);
  assert.equal(recovery.allowNudge({ ...STALLED, answer: 'Should I go on？' }), false);
  assert.equal(recovery.allowNudge({ ...STALLED, answer: 'What next? I will carry on.' }), true, 'a question mid-text is not the end');
  assert.equal(createRecovery().allowNudge({ ...STALLED, answer: '' }), true, 'an empty reply is a stall too');
});

test('a work call cannot reopen the nudge budget before the user starts a new turn', () => {
  const recovery = createRecovery({ maxNudges: 2 });
  assert.equal(recovery.allowNudge(STALLED), true);
  assert.equal(recovery.allowNudge(STALLED), true);
  assert.equal(recovery.allowNudge(STALLED), false);
  recovery.callCompleted();
  assert.equal(recovery.allowNudge(STALLED), false, 'a completed call does not reset the user-turn budget');
  recovery.workDone();
  assert.equal(recovery.allowNudge(STALLED), false, 'repeated calls cannot make an auto-nudge loop unbounded');
  recovery.userTurn();
  assert.equal(recovery.allowNudge(STALLED), true, 'a new user turn starts a fresh budget');
});

test('a replayed call does not reset any recovery budget', () => {
  const recovery = createRecovery({ maxNudges: 1, maxIncomplete: 2 });
  recovery.allowIncomplete();
  recovery.allowNudge(STALLED);

  assert.equal(recovery.toolCall({ accepted: false, tool: 'read' }), false);
  assert.deepEqual(recovery.counts(), { incomplete: 1, refusals: 0, nudges: 1, empty: 0, sandbox: 0 });
  assert.equal(recovery.allowNudge(STALLED), false, 'a duplicate event cannot re-arm the nudge');

  assert.equal(recovery.toolCall({ accepted: true, tool: 'read' }), true);
  assert.equal(recovery.counts().incomplete, 0, 'an accepted call clears the cut-off count');
  assert.equal(recovery.counts().nudges, 1, 'even new work cannot re-arm this user-turn nudge budget');
});

test('the user writing something starts the reminders again', () => {
  const recovery = createRecovery({ maxNudges: 1 });
  recovery.allowNudge(STALLED);
  assert.equal(recovery.allowNudge(STALLED), false);
  recovery.userTurn();
  assert.equal(recovery.allowNudge(STALLED), true);
});

// ---- A reply that ends with nothing in it ----------------------------------------------------------

// The other shape the stall takes, and the one a long DeepSeek chat produces: the thinking fragment fills with
// the next step, the site closes the reply, and neither a call nor an answer was ever written. There is no list to
// remind the model of, so the reminder has nothing to point at — the model is simply told to carry on.

test('a reply with no call and no answer is told to carry on, a few times at most', () => {
  const recovery = createRecovery({ maxEmpty: 2 });
  assert.equal(recovery.allowEmpty(), true);
  assert.equal(recovery.allowEmpty(), true);
  assert.equal(recovery.allowEmpty(), false);
});

test('an empty reply the user stopped, or one that is not live, is left alone and not counted', () => {
  const recovery = createRecovery({ maxEmpty: 1 });
  assert.equal(recovery.allowEmpty({ aborted: true }), false);
  assert.equal(recovery.allowEmpty({ live: false }), false);
  assert.equal(recovery.allowEmpty({ plan: true }), false, 'plan mode waits for the user on purpose');
  assert.equal(recovery.counts().empty, 0, 'none of these used up a reminder');
  assert.equal(recovery.allowEmpty(), true);
});

test('work that lands starts the empty-reply count again', () => {
  const recovery = createRecovery({ maxEmpty: 1 });
  assert.equal(recovery.allowEmpty(), true);
  assert.equal(recovery.allowEmpty(), false);
  recovery.workDone();
  assert.equal(recovery.allowEmpty(), true);
  assert.equal(recovery.allowEmpty(), false);
  recovery.userTurn();
  assert.equal(recovery.allowEmpty(), true);
});

// ---- The autonomous loop -------------------------------------------------------------------------

// The person should not have to type "continue". A reply that promises more work gets one bounded automatic
// message. Real progress clears the no-work streak, so a long job never hits it; a model that only talks does.
test('a reply that promises more work is pushed automatically, up to a hard cap', () => {
  const recovery = createRecovery({ maxAutoReplies: 3, maxStallStreak: 99 });
  assert.equal(recovery.allowAutoReply({ answer: "I'll apply the next fix." }), true);
  assert.equal(recovery.allowAutoReply({ answer: 'Next, the popup.' }), true);
  assert.equal(recovery.allowAutoReply({ answer: 'Then the offscreen page.' }), true);
  assert.equal(recovery.allowAutoReply({ answer: 'I will continue.' }), false, 'the cap holds');
  recovery.userTurn();
  assert.equal(recovery.allowAutoReply({ answer: 'I will continue.' }), true, 'a new user message starts a fresh cap');
});

test('a model that only talks is handed back after a short streak', () => {
  const recovery = createRecovery({ maxAutoReplies: 99, maxStallStreak: 2 });
  assert.equal(recovery.allowAutoReply({ answer: "I'll check the file." }), true);
  assert.equal(recovery.allowAutoReply({ answer: "I'll check it again." }), true);
  assert.equal(recovery.allowAutoReply({ answer: "I'll check it once more." }), false, 'no work, no more messages');
  recovery.progress();
  assert.equal(recovery.allowAutoReply({ answer: "I'll check it now." }), true, 'real work clears the streak');
});

test('a question, a stopped reply, plan mode and a dead turn are never pushed', () => {
  const recovery = createRecovery({ maxAutoReplies: 99, maxStallStreak: 99 });
  assert.equal(recovery.allowAutoReply({ answer: 'Which file should I change?' }), false);
  assert.equal(recovery.allowAutoReply({ answer: 'Should I? I will continue.' }), true, 'a question mid-text is not the end');
  assert.equal(recovery.allowAutoReply({ answer: "I'll continue.", stopped: true }), false);
  assert.equal(recovery.allowAutoReply({ answer: "I'll continue.", plan: true }), false);
  assert.equal(recovery.allowAutoReply({ answer: "I'll continue.", live: false }), false);
  assert.equal(recovery.autonomy().autoReplies, 1, 'refusals cost nothing');
});

test('an accepted tool call clears the no-work streak', () => {
  const recovery = createRecovery({ maxAutoReplies: 99, maxStallStreak: 1 });
  assert.equal(recovery.allowAutoReply({ answer: "I'll do it." }), true);
  assert.equal(recovery.allowAutoReply({ answer: "I'll do it." }), false);
  recovery.toolCall({ accepted: true, tool: 'read' });
  assert.equal(recovery.allowAutoReply({ answer: "I'll do it." }), true);
});

test('the caps can be set after the object is built, as stored settings arrive', () => {
  const recovery = createRecovery({ maxAutoReplies: 99, maxStallStreak: 99 });
  recovery.configure({ maxAutoReplies: 1 });
  assert.equal(recovery.allowAutoReply({ answer: "I'll do it." }), true);
  assert.equal(recovery.allowAutoReply({ answer: "I'll do it." }), false);
  assert.equal(recovery.autonomy().maxAutoReplies, 1);
});

// ---- A refusal that cannot pass -------------------------------------------------------------------

// DeepSeek also refuses a message because of what is in it, not because it came too fast: the site shows a
// policy-validation banner and ends the reply. Sending the same result again cannot clear that, so it is not
// tried again at all, and the reason is kept so the chat can say what happened.
const POLICY_REASONS = ['content_filter', 'content_policy', 'policy_validation', 'Policies validation', 'sensitive_content'];

test('a refusal about what is in the message is not sent again', () => {
  for (const reason of POLICY_REASONS) {
    const recovery = createRecovery({ retryMs: RETRY, defaultRetryMs: 15000 });
    assert.equal(recovery.refusal(reason), null, `${reason} cannot pass by waiting`);
    assert.equal(recovery.terminalReason(), reason, `${reason} is kept for the chat to report`);
    assert.deepEqual(recovery.counts(), { incomplete: 0, refusals: 0, nudges: 0, empty: 0, sandbox: 0 }, 'a terminal refusal is not a retry');
  }
});

test('a rate limit is still retried, and is not mistaken for a terminal refusal', () => {
  const recovery = createRecovery({ retryMs: RETRY, defaultRetryMs: 15000 });
  assert.equal(recovery.refusal('rate_limit_reached'), 45000);
  assert.equal(recovery.terminalReason(), null);
  assert.equal(recovery.refusal('parallel_chat_limit'), 30000, 'the second try in a row waits longer');
});

test('a reason the site never named is still retried, so a new limit is not given up on', () => {
  const recovery = createRecovery({ retryMs: RETRY, defaultRetryMs: 15000 });
  assert.equal(recovery.refusal('something_new'), 15000);
  assert.equal(recovery.terminalReason(), null);
});

test('a reply that goes through clears the terminal reason too', () => {
  const recovery = createRecovery({ retryMs: RETRY });
  recovery.refusal('content_filter');
  assert.equal(recovery.terminalReason(), 'content_filter');
  recovery.replyOk();
  assert.equal(recovery.terminalReason(), null);
});

test('the helper loop asks the same question about a reason, without a recovery object', () => {
  const { isTerminalRefusal } = require('../../extension/lib/recovery.js');
  assert.equal(isTerminalRefusal('content_filter'), true);
  assert.equal(isTerminalRefusal('Policies validation'), true);
  assert.equal(isTerminalRefusal('rate_limit_reached'), false);
  assert.equal(isTerminalRefusal('parallel_chat_limit'), false);
  assert.equal(isTerminalRefusal(''), false);
  assert.equal(isTerminalRefusal(undefined), false, 'no reason is not a terminal one');
});

test('a tab that cannot reach the background script waits longer each time, and stops at half a minute', () => {
  const { reconnectDelay } = require('../../extension/lib/recovery.js');
  assert.equal(reconnectDelay(1), 1000, 'the first retry is quick');
  assert.equal(reconnectDelay(2), 2000);
  assert.equal(reconnectDelay(3), 4000);
  assert.equal(reconnectDelay(4), 8000);
  assert.equal(reconnectDelay(5), 16000);
  assert.equal(reconnectDelay(6), 30000, 'the wait is capped');
  assert.equal(reconnectDelay(99), 30000, 'and stays capped');
  assert.equal(reconnectDelay(0), 1000, 'a missing count is treated as the first try');
  assert.equal(reconnectDelay(undefined), 1000);
});

// Arena's Agent Mode runs its own tools, so a turn can end having done the work in the wrong place. One correction
// is sent, and only when the turn really did go that way.
test('a turn that ran the page tools and wrote no tag is corrected once', () => {
  const recovery = createRecovery({ maxSandbox: 2 });
  assert.equal(recovery.allowSandbox({ usedPageTools: true }), true, 'the first miss is corrected');
  assert.equal(recovery.counts().sandbox, 1);
});

test('a correction is refused when the tag already did the work', () => {
  const recovery = createRecovery({});
  assert.equal(recovery.allowSandbox({ usedPageTools: true, calledTag: true }), false);
  assert.equal(recovery.counts().sandbox, 0, 'a refusal costs nothing');
});

test('a correction is refused for a stopped reply, a dead turn, plan mode, or no page tool', () => {
  const recovery = createRecovery({});
  assert.equal(recovery.allowSandbox({ usedPageTools: true, stopped: true }), false);
  assert.equal(recovery.allowSandbox({ usedPageTools: true, live: false }), false);
  assert.equal(recovery.allowSandbox({ usedPageTools: true, plan: true }), false);
  assert.equal(recovery.allowSandbox({ usedPageTools: false }), false, 'no page tool, no miss');
});

test('the correction cap holds, so a model that will not comply cannot loop', () => {
  const recovery = createRecovery({ maxSandbox: 2 });
  assert.equal(recovery.allowSandbox({ usedPageTools: true }), true);
  assert.equal(recovery.allowSandbox({ usedPageTools: true }), true);
  assert.equal(recovery.allowSandbox({ usedPageTools: true }), false);
  assert.equal(recovery.counts().sandbox, 2);
});
