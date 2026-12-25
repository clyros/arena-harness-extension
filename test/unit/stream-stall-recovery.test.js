'use strict';

// The Direct-chat stall was a deadlock: a pinned stream counter plus a Stop control that Arena keeps on
// screen during a tool wait meant a finished result never left the queue. This runs the shipped pump
// decision with stubs, so the fix is measured rather than only described.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const HOOK = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'page-hook.js'), 'utf8');
const CONTENT = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'content.js'), 'utf8');
const START = HOOK.indexOf('        if (activeStreams > 0) {');
const END = HOOK.indexOf('        const [entry] = resultQueue.splice(index, 1);', START);
assert.ok(START > 0 && END > START, 'the pump decision remains extractable');
// The decision uses `break` to leave the queue loop; wrapping it in a loop of one makes that valid here.
const SOURCE = `for (;;) {\n${HOOK.slice(START, END)}\nbreak;\n}`;

function decide({ activeStreams, quietMs }) {
  const now = 1000000;
  const posted = [];
  const waits = [];
  const ctx = {
    activeStreams,
    lastStreamAt: now - quietMs,
    RESULT_QUIET_MS: 10000,
    currentSession: 'chat-1',
    Date: { now: () => now },
    post: (message) => posted.push(message),
    scheduleStallCheck: (ms) => waits.push(ms),
  };
  vm.createContext(ctx);
  vm.runInContext(SOURCE, ctx);
  return { posted, waits, activeStreams: ctx.activeStreams };
}

test('a reply still receiving bytes holds the queue without resetting', () => {
  const { posted, waits, activeStreams } = decide({ activeStreams: 1, quietMs: 2000 });
  assert.equal(activeStreams, 1, 'the live stream is still counted');
  assert.equal(posted.length, 0, 'nothing is forced into the live run');
  assert.deepEqual(waits, [8250], 'the pump comes back before the quiet window ends');
});

test('ten seconds of byte silence frees a pinned result and tells the content script', () => {
  const { posted, waits, activeStreams } = decide({ activeStreams: 1, quietMs: 30000 });
  assert.equal(activeStreams, 0, 'the dead stream no longer holds the sender');
  assert.equal(waits.length, 0, 'no further stall timer is armed');
  assert.equal(posted.length, 1, 'one reset is reported');
  assert.equal(posted[0].type, 'stream-stall-reset');
  assert.equal(posted[0].sessionId, 'chat-1');
  assert.equal(posted[0].quiet, 30000);
});

test('a balanced counter never triggers a reset', () => {
  const { posted, waits, activeStreams } = decide({ activeStreams: 0, quietMs: 60000 });
  assert.equal(activeStreams, 0);
  assert.equal(posted.length, 0);
  assert.equal(waits.length, 0);
});

test('the Stop control is not consulted anywhere in the decision', () => {
  assert.doesNotMatch(HOOK.slice(START, END), /isGenerating|pageGenerating|Stop generation/);
});

test('the result cap is wired so a batch of reads need not be truncated', () => {
  // Seen live: four `Get-Content -Raw` calls in one shell command produced a `truncated="true"` result,
  // and the model spent the next several turns re-reading each file "to make sure nothing was truncated".
  assert.match(CONTENT, /maxMessageChars: 0,/, 'the opt-in setting has a default');
  assert.match(CONTENT, /maxMessageChars: Number\(settings\.maxMessageChars\) \|\| 0/, 'content.js sends it');
  assert.match(HOOK, /const cap = Number\(config\.maxMessageChars\) \|\| 0;/, 'and the hook honours it');
});

test('streamActivity moves the quiet clock', () => {
  const start = HOOK.indexOf('  function streamActivity() {');
  const end = HOOK.indexOf('\n  function scheduleStallCheck', start);
  assert.ok(start > 0 && end > start);
  let clock = 0;
  const ctx = { lastStreamAt: 0, Date: { now: () => 4242 } };
  vm.createContext(ctx);
  vm.runInContext(`${HOOK.slice(start, end)}\n;streamActivity();`, ctx);
  clock = ctx.lastStreamAt;
  assert.equal(clock, 4242);
});
