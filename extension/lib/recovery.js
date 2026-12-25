// What the main chat does by itself when a step of the loop is lost, so a long job does not stop and wait for the
// user to type "continue". Two things go wrong in practice:
//
//   - a call is cut off before its closing tag (the site ended the reply early), so nothing runs and nothing is
//     sent back;
//   - the site refuses the message that carries a result (too many messages a minute, too many chats at once),
//     so the model never sees the result.
//
// This only decides. The content script does the sending. The older per-turn repairs are bounded and reset only
// when the user starts a new turn. The autonomous continuation path is different: a real tool call resets its
// no-progress streak, so a long job keeps going without the person typing "continue", while a hard cap on total
// automatic replies and a cap on consecutive replies with no work keep it from running for ever.
(function (root) {
  'use strict';

  const DEFAULT_MAX_INCOMPLETE = 3;
  const DEFAULT_MAX_REFUSALS = 4;
  const DEFAULT_MAX_NUDGES = 2;
  // One user message may drive this many automatic continuation messages. Each one is a real message sent to
  // the chat site, so this is also a cost ceiling. A fresh user message starts the count again.
  const DEFAULT_MAX_AUTO_REPLIES = 40;
  // Consecutive automatic replies with no accepted tool call in between. A model that only talks is handed
  // back to the person after this many; a model that keeps calling tools never reaches it.
  const DEFAULT_MAX_STALL_STREAK = 3;
  // A reply that ends with no call and no answer at all is the other shape a stall takes: the model thought,
  // wrote nothing, and the site closed the reply. One "carry on" is enough; a model that does it again is left
  // with the user.
  const DEFAULT_MAX_EMPTY = 2;
  // A page that runs its own agent tools can answer in the wrong place entirely: the work happens in the site's
  // sandbox, not on the user's machine. One correction per miss, and only two per chat — a model that will not
  // take the hint is left to the user rather than answered for ever.
  const DEFAULT_MAX_SANDBOX = 2;
  // A reply that ends on a question is waiting for the user, not stalled.
  const ENDS_ON_QUESTION = /[?\uFF1F]\s*$/;
  const DEFAULT_RETRY_MS = 15000;
  // Each further try in a row waits a bit longer than the one before: 1x, 1.5x, 2x, ...
  const BACKOFF_STEP = 0.5;
  // Some refusals are about what the message says, not about how fast it came: DeepSeek shows a policy
  // validation banner and ends the reply. The same text would be refused again however long it waits, so
  // these are reported once instead of being sent again. The words are matched loosely because each site
  // names it differently and renames it without warning.
  const TERMINAL_REFUSAL = /polic|content[_ -]?filter|moderation|safety|sensitive|violat|inappropriat|违规|政策|审核|敏感/i;

  function createRecovery({ maxIncomplete = DEFAULT_MAX_INCOMPLETE, maxRefusals = DEFAULT_MAX_REFUSALS, maxNudges = DEFAULT_MAX_NUDGES, maxEmpty = DEFAULT_MAX_EMPTY, maxSandbox = DEFAULT_MAX_SANDBOX, maxAutoReplies = DEFAULT_MAX_AUTO_REPLIES, maxStallStreak = DEFAULT_MAX_STALL_STREAK, retryMs = {}, defaultRetryMs = DEFAULT_RETRY_MS } = {}) {
    let incomplete = 0;
    let refusals = 0;
    let nudges = 0;
    let sandbox = 0;
    let empty = 0;
    let autoReplies = 0;
    let stallStreak = 0;
    let terminal = null;

    return {
      // A call was cut off. True when the model should be told to write it again. A reply the user stopped, or a
      // reply that is no longer the live one, is never answered, and neither is the call after too many in a row.
      allowIncomplete({ aborted = false, live = true } = {}) {
        if (aborted || !live) return false;
        if (incomplete >= maxIncomplete) return false;
        incomplete += 1;
        return true;
      },

      // The site refused a message, for `reason`. Returns how many milliseconds to wait before sending the last
      // result again, or null when it will not be sent again: either it has been tried enough, or the reason is
      // about what the message says and no wait can clear it. A reason of that kind is kept for the chat to
      // report, so the user is told why the job stopped rather than left with a banner and no next step.
      refusal(reason) {
        if (isTerminalRefusal(reason)) {
          terminal = reason;
          return null;
        }
        if (refusals >= maxRefusals) return null;
        const base = Number(retryMs[reason]) || defaultRetryMs;
        const wait = Math.round(base * (1 + BACKOFF_STEP * refusals));
        refusals += 1;
        return wait;
      },

      // The reason of the last refusal that no wait can clear, or null. Cleared by a reply that goes through,
      // or by the user writing something, which starts the chat over.
      terminalReason() {
        return terminal;
      },

      // A reply ended without a tag. True when the model should be reminded that the task list is not finished: the
      // reply was a live one that went through, it called nothing and did not end on a question, the list has open
      // tasks, and the list belongs to this work — either the model wrote it during the user's current turn, or it
      // still marks a task as being worked on, which is a claim about the present rather than an earlier job's
      // history. The user did not stop the reply, and plan mode (which waits for the user's approval) is off.
      // At most maxNudges reminders per user turn; tool work cannot re-arm this budget.
      allowNudge({ live = true, toolCalled = false, failed = false, answer = '', openTasks = 0, listTouched = false, listStale = false, stopped = false, plan = false } = {}) {
        if (!live || toolCalled || failed || stopped || plan || openTasks < 1) return false;
        // The list has to belong to this work: the model wrote it just now, or it still marks a task as being
        // worked on. A task left at [~] after the reply ended is a claim about the present, not an earlier job's
        // history, so it is worth the one reminder either way.
        if (!listTouched && !listStale) return false;
        if (ENDS_ON_QUESTION.test(String(answer).trim())) return false;
        if (nudges >= maxNudges) return false;
        nudges += 1;
        return true;
      },

      // A reply ended with nothing in it: no call, no answer, only thinking that never became either. That is a
      // stall with no call to point at, so the reminder has nothing to list and the model is simply told to carry
      // on. True when it should be told. A reply the user stopped is never answered, and neither is the third one
      // in a row: a model that keeps ending on nothing is left with the user, like the other repairs.
      allowEmpty({ aborted = false, live = true, plan = false } = {}) {
        if (aborted || !live || plan) return false;
        if (empty >= maxEmpty) return false;
        empty += 1;
        return true;
      },

      // A reply ended with prose but no tool call. The job is not finished, so the harness may send one
      // automatic "keep working" message. Bounded by a hard cap on automatic replies per user message and
      // by a streak of replies that produced no tool work; a question is the person being asked, not a stall.
      // `progress()` below clears the streak, so a long job that keeps calling tools never hits it.
      allowAutoReply({ live = true, stopped = false, plan = false, answer = '' } = {}) {
        if (!live || stopped || plan) return false;
        if (ENDS_ON_QUESTION.test(String(answer).trim())) return false;
        if (autoReplies >= maxAutoReplies) return false;
        if (stallStreak >= maxStallStreak) return false;
        autoReplies += 1;
        stallStreak += 1;
        return true;
      },

      // A real tool call landed. Work happened, so the automatic loop is making progress and the streak
      // ends. This does not refill the hard cap: 40 automatic messages per user message is still 40.
      progress() {
        stallStreak = 0;
        incomplete = 0;
        empty = 0;
        sandbox = 0;
      },

      // A call arrived whole: the cut-off ones are behind us.
      callCompleted() {
        incomplete = 0;
      },

      // Work clears the empty-reply streak, but not the nudge budget for this user turn.
      workDone() {
        empty = 0;
      },

      // Only a newly accepted live call can clear the cut-off count. A replayed id cannot reset recovery state.
      // A real task-list call is not work and cannot clear the empty-reply streak. A real call is progress for
      // the autonomous loop, so it also ends the no-work streak.
      toolCall({ accepted = false, tool } = {}) {
        if (!accepted) return false;
        incomplete = 0;
        stallStreak = 0;
        if (tool !== 'todo') empty = 0;
        return true;
      },

      // A reply went through without a refusal: the site is accepting messages again.
      replyOk() {
        refusals = 0;
        terminal = null;
      },

      // The user wrote something themselves, which starts a new count.
      userTurn() {
        incomplete = 0;
        refusals = 0;
        nudges = 0;
        empty = 0;
        sandbox = 0;
        autoReplies = 0;
        stallStreak = 0;
        terminal = null;
      },

      // A reply that ran the page's own tools instead of writing a tag. The tag already having landed settles it:
      // the work happened on the user's machine and there is nothing to correct. A reply the user stopped, a turn
      // that is no longer live, and plan mode are all left alone, and so is the call after too many in a row.
      allowSandbox({ live = true, usedPageTools = false, calledTag = false, stopped = false, plan = false } = {}) {
        if (!live || !usedPageTools || calledTag || stopped || plan) return false;
        if (sandbox >= maxSandbox) return false;
        sandbox += 1;
        return true;
      },

      counts() {
        return { incomplete, refusals, nudges, empty, sandbox };
      },

      // The autonomous loop's own counters, read by /status so a person can see why it stopped.
      autonomy() {
        return { autoReplies, stallStreak, maxAutoReplies, maxStallStreak };
      },

      // Stored settings arrive after this object is built, so the caps are set once they are read.
      configure({ maxAutoReplies: replies, maxStallStreak: streak } = {}) {
        if (Number.isFinite(replies) && replies >= 0) maxAutoReplies = replies;
        if (Number.isFinite(streak) && streak >= 0) maxStallStreak = streak;
      },
    };
  }

  // Whether a refusal is about what the message says, so no wait and no resend can clear it.
  function isTerminalRefusal(reason) {
    return TERMINAL_REFUSAL.test(String(reason));
  }

  // How long to wait before trying the background script again. A tab whose port keeps dying used to retry
  // every second for as long as the page stayed open, which turned one failure into a storm of them. The wait
  // doubles and stops at half a minute, so a tab that cannot connect goes quiet instead of filling the console.
  const RECONNECT_BASE_MS = 1000;
  const RECONNECT_MAX_MS = 30000;

  function reconnectDelay(attempt) {
    const step = Math.max(1, Math.floor(Number(attempt) || 1));
    return Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * Math.pow(2, step - 1));
  }

  const api = { createRecovery, isTerminalRefusal, reconnectDelay, DEFAULT_MAX_INCOMPLETE, DEFAULT_MAX_REFUSALS, DEFAULT_MAX_AUTO_REPLIES, DEFAULT_MAX_STALL_STREAK };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DsxRecovery = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
