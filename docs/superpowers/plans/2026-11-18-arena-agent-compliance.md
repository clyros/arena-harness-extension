# Arena Agent Mode compliance — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On Arena's Agent Mode, a turn where the page's own tools ran instead of a `dsx` tag is corrected without the user typing anything.

**Architecture:** The reply stream already names the page's own tool calls. That becomes an event the content script can see; it marks the turn, and if no tag lands by the time the reply ends it sends one hidden follow-up through the sender that already carries tool results. A tightened prompt note lowers how often that is needed. Two smaller items ride along: a stale tab announces itself, and the injected block stops polluting the chat title.

**Tech Stack:** Plain ES2020 in IIFE modules with a CommonJS tail, Chrome MV3, `node --test` for unit tests, CDP probes for live checks.

**Spec:** `docs/superpowers/specs/2026-11-18-arena-agent-compliance-design.md`

## Global Constraints

- Provider files never name another provider's site. Anything site-specific lives in `extension/providers/arena/`.
- `extension/lib/` stays provider-agnostic; every site depends on it.
- Selectors for a site live in that site's `ui.js`, never in `content.js` or `cards.js`.
- Do not change the tool syntax in `extension/lib/protocol.js`.
- Tests: `node --test test/unit/<file>.test.js`, one file at a time. The glob form is blocked in this sandbox.
- Comments explain why, in one or two plain sentences.
- UK English in docs and comments.
- Never raise `version` in `extension/manifest.json` by hand.
- Nothing here may cost the page its message or its reply: a path that throws falls back to what the page sent.

## Review Focus

- **A reply that writes a tag *and* runs the page's tools.** A correction would be wrong; the tag already did the work. `calledTag` must win over `usedPageTools`.
- **A reply the user stopped.** No correction is sent into a chat the user has taken over.
- **A prose-only answer that never needed a tool** ("what does this repo do?"). No page tools ran, so nothing should fire.
- **Two misses in one chat.** Arena gates on a reCAPTCHA after a run of quick turns; the cap must hold at two.
- **A healthy tab.** The stale-tab notice must not appear when the hash matches, and must not appear at all before the first hash arrives.

---

### Task 1: The stream reports the page's own tool calls

**Files:**
- Modify: `extension/providers/arena/stream.js` (inside `createEventRewriter`)
- Test: `test/unit/arena-stream.test.js`

**Interfaces:**
- Consumes: nothing new.
- Produces: `onEvent({ type: 'foreign-tool', name: string })`, where `name` is the record's `data.toolName` (`'bash'`, `'read_file'`, …). Emitted once per `tool-input-start` or `tool-input-available` record, in the same way `text` and `reply-end` are emitted.

- [ ] **Step 1: Write the failing test**

```js
test('a tool call the page runs itself is reported', () => {
  const { events } = runEvents([
    sseFrame([{ type: 'tool-input-start', toolCallId: 'tc_1', toolName: 'bash' }]),
    sseFrame([{ type: 'tool-input-available', toolCallId: 'tc_1', toolName: 'bash', input: { command: 'ls' } }]),
    sseFrame([{ type: 'finish' }]),
  ]);
  const names = events.filter((e) => e.type === 'foreign-tool').map((e) => e.name);
  assert.deepStrictEqual(names, ['bash', 'bash']);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/unit/arena-stream.test.js`
Expected: FAIL — `names` is `[]`.

- [ ] **Step 3: Implement in `rewriteFrameUnguarded`**

Add a branch beside the existing `text-delta` one: when `data.type` is `'tool-input-start'` or `'tool-input-available'` and `typeof data.toolName === 'string'`, call `onEvent({ type: 'foreign-tool', name: data.toolName })` and leave the frame untouched (the page keeps its own tool UI). No `continue` guard is needed beyond the existing loop.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/unit/arena-stream.test.js`
Expected: PASS, 17 tests.

- [ ] **Step 5: Commit**

```bash
git add extension/providers/arena/stream.js test/unit/arena-stream.test.js
git commit -m "Arena: report the tool calls the page runs itself"
```

---

### Task 2: The provider forwards it to the isolated world

**Files:**
- Modify: `extension/providers/arena/net.js` (`rewriteEventStream`, the `onEvent` it passes to `createEventRewriter`)
- Test: `test/unit/arena-net.test.js`

**Interfaces:**
- Consumes: `foreign-tool` from Task 1.
- Produces: `core.emit({ type: 'foreign-tool', sessionId, name })`. `page-hook.js` already forwards every `emit` to the content script as `{ source: 'dsx-page', type, ... }`, so no change is needed there.

- [ ] **Step 1: Write the failing test**

```js
test('a tool the page ran is reported to the content script', async () => {
  const payload = { records: [{ seq_num: 0, body: JSON.stringify({ data: { type: 'tool-input-available', toolCallId: 'tc_1', toolName: 'bash', input: {} } }) }], tail: {} };
  const body = 'event: batch\nid: 0,1,0\ndata: ' + JSON.stringify(payload) + '\n\n';
  await withArenaOnAgent(() => Promise.resolve(new Response(body, { status: 200 })), async () => {
    const events = [];
    const Arena = require('../../extension/providers/arena/net.js');
    Arena.install(makeCore(events, []));
    const response = await globalThis.fetch('https://arena.ai/api/chat/01a1eb9b-f455-7682-8d70-9cc40f65d1e4/events', { headers: { accept: 'text/event-stream' } });
    await response.text();
    const foreign = events.find((event) => event.type === 'foreign-tool');
    assert.ok(foreign, 'the call is reported');
    assert.strictEqual(foreign.name, 'bash');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/unit/arena-net.test.js`
Expected: FAIL — `foreign` is undefined.

- [ ] **Step 3: Implement in `rewriteEventStream`**

In the `onEvent` callback passed to `Filter.createEventRewriter`, add a third branch: `else if (event.type === 'foreign-tool') core.emit({ type: 'foreign-tool', sessionId, name: event.name })`. Leave the two existing branches as they are.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/unit/arena-net.test.js`
Expected: PASS, 16 tests.

- [ ] **Step 5: Commit**

```bash
git add extension/providers/arena/net.js test/unit/arena-net.test.js
git commit -m "Arena: forward the page's own tool calls to the content script"
```

---

### Task 3: Recovery decides whether a correction is allowed

**Files:**
- Modify: `extension/lib/recovery.js` (`createRecovery`)
- Test: `test/unit/recovery.test.js`

**Interfaces:**
- Consumes: nothing.
- Produces: `recovery.allowSandbox({ live = true, usedPageTools = false, calledTag = false, stopped = false, plan = false } = {}) -> boolean`, a `maxSandbox` option on `createRecovery` (default `2`), and `sandbox` on the object returned by `counts()`.

- [ ] **Step 1: Write the failing test**

```js
test('a turn that ran the page tools and wrote no tag is corrected once', () => {
  const recovery = createRecovery({ maxSandbox: 2 });
  assert.strictEqual(recovery.allowSandbox({ usedPageTools: true }), true, 'the first miss is corrected');
  assert.strictEqual(recovery.counts().sandbox, 1);
});

test('a correction is refused when the tag already did the work', () => {
  const recovery = createRecovery({});
  assert.strictEqual(recovery.allowSandbox({ usedPageTools: true, calledTag: true }), false);
  assert.strictEqual(recovery.counts().sandbox, 0, 'a refusal costs nothing');
});

test('a correction is refused for a stopped reply, a dead turn, or plan mode', () => {
  const recovery = createRecovery({});
  assert.strictEqual(recovery.allowSandbox({ usedPageTools: true, stopped: true }), false);
  assert.strictEqual(recovery.allowSandbox({ usedPageTools: true, live: false }), false);
  assert.strictEqual(recovery.allowSandbox({ usedPageTools: true, plan: true }), false);
  assert.strictEqual(recovery.allowSandbox({ usedPageTools: false }), false, 'no page tool, no miss');
});

test('the cap holds, so a model that will not comply cannot loop', () => {
  const recovery = createRecovery({ maxSandbox: 2 });
  assert.strictEqual(recovery.allowSandbox({ usedPageTools: true }), true);
  assert.strictEqual(recovery.allowSandbox({ usedPageTools: true }), true);
  assert.strictEqual(recovery.allowSandbox({ usedPageTools: true }), false);
  assert.strictEqual(recovery.counts().sandbox, 2);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/unit/recovery.test.js`
Expected: FAIL — `recovery.allowSandbox is not a function`.

- [ ] **Step 3: Implement in `createRecovery`**

Add `maxSandbox = DEFAULT_MAX_SANDBOX` (a new constant, `2`) to the destructured options and `let sandbox = 0` beside the other counters. `allowSandbox` returns `false` for each refusal reason above without touching the counter, and otherwise increments it and returns `true`. Add `sandbox` to what `counts()` returns.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/unit/recovery.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add extension/lib/recovery.js test/unit/recovery.test.js
git commit -m "Recovery: decide when a turn needs the sandbox correction"
```

---

### Task 4: The content script marks the turn and corrects it

**Files:**
- Modify: `extension/content.js` (`handlePageMessage` switch, the reply-end handler that already calls `emptyReplyLater`, and the tool-call branch that clears the mark)
- Test: live probe (this file has no unit harness; `test/unit/content-boot-order.test.js` only checks load order)

**Interfaces:**
- Consumes: `foreign-tool` from Task 2, `allowSandbox` from Task 3, the existing `postToPage({ type: 'send-results', … })` sender.
- Produces: nothing other tasks use.

- [ ] **Step 1: Wire the mark**

Add `let pageToolsThisTurn = false` beside the other per-turn state. In `handlePageMessage`, add `case 'foreign-tool': pageToolsThisTurn = true; break;`. In the existing `case 'tool-call'`, set `pageToolsThisTurn = false` before `handleToolCall(message)` — a tag landing means the turn did what it should. Reset it to `false` when a stream starts, beside `streamStarts`.

- [ ] **Step 2: Send the correction**

Add `sandboxCorrectionLater(message)` modelled on `emptyReplyLater`: return early unless `settings.autoRecover`, `settings.agentTools !== false` and `message.live === true`; take `startsBefore = streamStarts`; after `EMPTY_SETTLE_MS`, bail if `streamStarts !== startsBefore` or if `store.list()` holds a pending call; otherwise compute `const stopped = abortedSessions.has(message.sessionId) || interactedDuringStream` and call `recovery.allowSandbox({ live: true, usedPageTools: pageToolsThisTurn, stopped, plan: settings.mode === 'plan' })`; when it answers true, `postToPage({ type: 'send-results', sessionId: message.sessionId, results: [{ id: 'sandbox-' + String(message.messageId ?? Date.now()), status: 'ok', code: null, durationMs: 0, output: SANDBOX_CORRECTION, tool: 'todo', command: 'sandbox' }] })`.

The two repairs cannot both fire on one reply: `emptyReplyLater` needs a reply with nothing in it, and this one needs the page's tools to have run, which means there was something.

`SANDBOX_CORRECTION` is a constant in `content.js`, since it is not a protocol block: `'That ran in a sandbox on the site\'s own machine, which cannot see my computer. To reach my files, write the dsx tag for what you need in your reply — the tools are listed in the block you were given. Do not run commands with any other tool.'`

Call it from the same place that calls `emptyReplyLater`, after it, so a reply that ended with nothing at all is handled by the older path first.

- [ ] **Step 3: Check the wiring live**

Reload the extension, open `https://arena.ai/agent`, and send `What files are in this directory? List them.`
Expected: the page's own `Running commands` row appears, and then a second request goes out carrying `command="sandbox"` in its text. In the page, one extra assistant turn follows without you typing.

- [ ] **Step 4: Commit**

```bash
git add extension/content.js
git commit -m "Arena: correct a turn that ran the page's tools instead of a tag"
```

---

### Task 5: The note stops inviting the model to use both

**Files:**
- Modify: `extension/lib/protocol.js` (`SANDBOX_NOTE`, and the sentence in `buildSystemPrompt` it sits beside)
- Test: `test/unit/protocol-sandbox.test.js`

**Interfaces:**
- Consumes: nothing.
- Produces: no new API. `injectPrompt(..., { onlyTools: true })` changes what it emits.

- [ ] **Step 1: Write the failing test**

```js
test('the surface with its own sandbox is not told the tags add to everything', () => {
  const out = Protocol.injectPrompt('hi', ENV, { full: true, onlyTools: true });
  assert.ok(!out.includes('This adds to everything you can normally do'), 'the invitation is gone');
  assert.ok(out.includes('which cannot see the user'), 'and the reason is stated');
});

test('every other surface keeps the sentence', () => {
  const out = Protocol.injectPrompt('hi', ENV, { full: true });
  assert.ok(out.includes('This adds to everything you can normally do'));
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/unit/protocol-sandbox.test.js`
Expected: FAIL — the first assertion.

- [ ] **Step 3: Implement**

In `buildSystemPrompt`, make the "adds to everything / replaces none of it" sentence conditional on `!onlyTools`, and extend `SANDBOX_NOTE` with one worked example in the same shape as a real request:

```
<dsx:glob path=".">**/*.md</dsx:glob>
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/unit/protocol-sandbox.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add extension/lib/protocol.js test/unit/protocol-sandbox.test.js
git commit -m "Protocol: stop inviting the sandbox surface to use both tool sets"
```

---

### Task 6: A stale tab says so

**Files:**
- Create: `extension/lib/script-hash.js`
- Modify: `extension/background.js`, `extension/content.js`, `extension/page-controls.js`
- Test: `test/unit/script-hash.test.js`

**Interfaces:**
- Consumes: nothing.
- Produces: `DsxScriptHash.hash(text) -> string` (a small non-cryptographic digest, `'<length>:<djb2 hex>'`). Background answers a `dsx-tab` message `{ type: 'script-hash' }` with `{ type: 'script-hash', hash }` computed from `fetch(chrome.runtime.getURL('content.js'))`. `content.js` compares it with the hash it took at load and passes `stale: boolean` into `controls.update({...})`; `page-controls.js` renders the pill's status as `'Reload page'` when `stale` is true, ahead of the `alive` check.

- [ ] **Step 1: Write the failing test**

```js
test('the same text hashes the same, a changed text does not', () => {
  const { hash } = require('../../extension/lib/script-hash.js');
  assert.strictEqual(hash('abc'), hash('abc'));
  assert.notStrictEqual(hash('abc'), hash('abd'));
  assert.match(hash('abc'), /^3:[0-9a-f]+$/);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/unit/script-hash.test.js`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `script-hash.js`**

An IIFE with the usual `module.exports` tail, exporting `hash(text)` returning `` `${text.length}:${djb2.toString(16)}` `` where djb2 is the standard `hash * 33 ^ charCode` loop over the string.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/unit/script-hash.test.js`
Expected: PASS.

- [ ] **Step 5: Wire it**

Add `lib/script-hash.js` to the isolated-world content-script block of `manifest.json` for **arena only** (the surface this protects) and to `background.js`'s `scripts` array. `content.js` computes `ownHash` once at load from `fetch(chrome.runtime.getURL('content.js'))`; on each successful `connect()` it posts `{ type: 'script-hash' }` and sets `stale = reply.hash !== ownHash` when `ownHash` is known. `page-controls.js` `update()` takes `stale` and uses it for the pill's label and dot colour.

- [ ] **Step 6: Check it live**

Reload the extension with the arena tab open and **do not** reload the tab.
Expected: the pill reads `Shell · Reload page`. Reload the tab: it reads `Shell · Connected`.

- [ ] **Step 7: Commit**

```bash
git add extension/lib/script-hash.js extension/background.js extension/content.js extension/page-controls.js extension/manifest.json test/unit/script-hash.test.js
git commit -m "Notice a tab that is running an older content script"
```

---

### Task 7: The block stops polluting the chat title

**Files:**
- Modify: `extension/providers/arena/net.js` (`rewriteRequest`)
- Test: `test/unit/arena-net.test.js`, then a live check

**Interfaces:**
- Consumes: `agentTextPart` (existing).
- Produces: no new API. On the agent surface the block is sent as a second `message.parts` entry instead of being appended to the user's text.

- [ ] **Step 1: Write the failing test**

```js
test('the agent block rides in a part of its own', async () => {
  let seen = null;
  await withArenaOnAgent((input, init) => { seen = init && init.body; return Promise.resolve(new Response(SAMPLE, { status: 200 })); }, async () => {
    const Arena = require('../../extension/providers/arena/net.js');
    Arena.install(makeCore([], []));
    await globalThis.fetch('https://arena.ai/nextjs-api/stream/create-chat', { method: 'POST', body: agentBody('ping'), headers: { 'content-type': 'text/plain;charset=UTF-8' } });
    const body = JSON.parse(seen);
    assert.strictEqual(body.message.parts.length, 2, 'the block is its own part');
    assert.strictEqual(body.message.parts[0].text, 'ping', 'the user text is untouched');
    assert.match(body.message.parts[1].text, /<dsx:system>/, 'and the block is the second part');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/unit/arena-net.test.js`
Expected: FAIL — `parts.length` is 1.

- [ ] **Step 3: Implement**

In `rewriteRequest`, when the body is the agent shape, push `{ type: 'text', text: rewritten }` onto `body.message.parts` and leave `part.text` alone. When the body is the comparison shape, keep the existing assignment.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/unit/arena-net.test.js`
Expected: PASS.

- [ ] **Step 5: Check the title live**

Open a **new** `/agent` chat and send `Review project extension`. Then read the header text.
Expected: it reads `Review project extension` with no `<dsx:system>` in it. If it still carries the block, do not ship this task: revert it and take the spec's fallback — leave the first message of a new chat un-injected, and let the correction from Task 4 introduce the tools on the turn after.

- [ ] **Step 6: Commit**

```bash
git add extension/providers/arena/net.js test/unit/arena-net.test.js
git commit -m "Arena: send the agent block as its own message part"
```

---

## Self-review notes

- Spec goal 1 → Tasks 1–4. Goal 2 → Task 5. Goal 3 → Task 6. Goal 4 → Task 7.
- Task 4 is the only task without a unit test; its deliverable is checked live, which is how this project verifies content-script wiring.
- `agentTools` is checked in Task 4 only, because it is the only place that acts on the setting; the injection itself already honours it in `net.js`.
