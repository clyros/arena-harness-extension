# Google AI Mode: Read the Shape It Actually Sends Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the three guesses in the AI Mode provider — the answer framing, the user-turn selector and the history payload — with the shapes a signed-in session actually sends.

**Architecture:** The provider is already wired end to end (registry, manifest, net half, ui half, scanner). What it does not have is a capture: `docs/providers/aimode.md` records that the `adl` body was truncated, that the user's own turn was never located, and that `/async/bgasy` was never parsed. Each task captures one artifact first, then writes the code against it, so the parser is derived rather than assumed.

**Tech Stack:** Plain ES2018 in two browser worlds (no build step), Chrome DevTools Protocol for the captures, `node:test` for the tests.

**Spec:** `docs/providers/aimode.md` (what is wired and what is not), `docs/architecture.md` (the two worlds, the provider contract, the tool syntax), `target_google_aimode/notes/2026-11-17-query-pass.md` (the baseline session).

## Global Constraints

- Tool syntax is `<dsx:shell timeout="30">command</dsx:shell>`; a missing timeout falls back to 120 seconds, the maximum is 600.
- The results of one reply share a 20,000-character budget.
- The tool scanner is `createToolScanner` from `lib/tool-scanner.js`. There is no `Scanner.scan`.
- A call id is `${String(sessionId).slice(0, 8)}-${messageId ?? 'x'}-${callCount}`, counting from 1 per reply.
- A replayed stream passes `live: false` and must never auto-run.
- No file may be named in both the page world and the extension's world in `extension/manifest.json`.
- The extension loads on `https://www.google.com/search*` only, never on the whole of Search.
- The page must never be given a raw `<dsx:` tag: a call is replaced by the sentinel `\n\n```dsx-tool\ndsx-tool:<id>\n```\n\n`.
- `test/unit/providers.test.js` must stay green: two manifest entries per site, `net.js`/`ui.js`/`page.css` present, `content.js` last.

## Review Focus

These are the conditions the spec implies but no current test exercises. Each is pinned to a task below.

1. **A compressed body.** Claude's completion body began arriving gzipped and the hook silently passed every request through, so no card ever appeared (0.15.5). If `/async/folif` is compressed, the capture must record `content-encoding` and the parser must either read it or pass the request through whole — never half-read it.
2. **A framing that re-sends the whole answer per frame.** Already handled by the `seen`/`shown` pair; a new parser must keep that property, or every frame mints another card for the same call. Pinned by Task 2 Step 4, and by the existing `a field that is re-sent whole does not mint a second call`.
3. **A tag split across two frames.** The page must never be handed `<dsx:rea` on its way to `<dsx:read …>`. Pinned by the existing `a tag split across chunks is held back`, which Task 2 Step 5 requires to stay green.
4. **A frame that carries answer text in more than one field.** Walking one field per frame loses text the model wrote; the walker must visit every string that reads as answer text.
5. **A user turn drawn inside the answer root.** If `messages.selector` matches both, `hideResultMessages` hides the answer instead of the result marker.

---

### Task 1: Capture the `/async/folif` body

**Files:**
- Create: `tmp/capture-folif.mjs`
- Create: `target_google_aimode/captures/2026-11-17-folif-body.txt` (the artifact, redacted)
- Create: `target_google_aimode/notes/2026-11-17-framing.md` (the grammar, written by hand from the artifact)

**Interfaces:**
- Produces: the artifact path above, and a note that names the framing: how one frame is delimited, which field holds the answer text, whether a frame is a delta or a snapshot, and the value of `content-type` and `content-encoding`.

- [ ] **Step 1: Write the capture script**

`tmp/capture-folif.mjs <targetId> <outFile>`, modelled on `tmp/nudge-audit.mjs` (it reads `DevToolsActivePort`, attaches flat, and exits on its own):

1. `Target.attachToTarget`, then `Network.enable` on that session.
2. Keep every `Network.responseReceived` whose `response.url` matches `/\/async\/folif/`: store `requestId` and `response.headers`.
3. On `Network.loadingFinished` for one of those ids, call `Network.getResponseBody` with `{ requestId }` and write `result.body` to `<outFile>`.
4. Print the stored headers, `body.length`, and whether `result.base64Encoded` was true (if it was, decode before writing).
5. Exit 0 after the first completed body. Print nothing else.

- [ ] **Step 2: Run it against a fresh query**

Start the script first — it needs to be listening before the request is made, because the body is only readable once the response has finished. Then open a new AI Mode thread and submit one short question.

Run: `node tmp/capture-folif.mjs <targetId> target_google_aimode/captures/2026-11-17-folif-body.txt`

Expected: within about a minute the script exits 0; the file exists and is more than 1,000 bytes; the printed `content-type` contains `text/event-stream` or `application/json`.

- [ ] **Step 3: Redact and record the grammar**

Strip `mstk`, `srtst`, `_xsrf`, `elrc` and any account identifier from the artifact — replace each with `<REDACTED>`. Then write `target_google_aimode/notes/2026-11-17-framing.md` with exactly these headings, each answered from the artifact: **Frame delimiter**, **Field that holds answer text**, **Delta or snapshot**, **Compression**, **First 200 bytes**.

- [ ] **Step 4: Commit**

```bash
git add tmp/capture-folif.mjs target_google_aimode/captures/2026-11-17-folif-body.txt target_google_aimode/notes/2026-11-17-framing.md
git commit -m "Capture the body AI Mode answers on"
```

---

### Task 2: Read the captured framing

**Files:**
- Modify: `extension/providers/aimode/stream.js` (`createRewriter`, and `rewriteLine` which it replaces)
- Create: `test/fixtures/aimode-folif.txt` (the first 20 KB of the redacted artifact)
- Modify: `test/unit/aimode-stream.test.js` (add the fixture case)

**Interfaces:**
- Consumes: the grammar note from Task 1.
- Produces: unchanged public shape — `createRewriter({ sessionId, live, onEvent }) → { transformer, state, finish }`, `transformer.transform(chunk, controller)`, `transformer.flush(controller)`, and `finish()` returning the trailing text. `state.tools` stays an array of `{ id, tool, command, attributes }`.

- [ ] **Step 1: Add the fixture**

Copy the first 20 KB of the redacted artifact to `test/fixtures/aimode-folif.txt`. Confirm it holds at least one complete `<dsx:` call and the closing frame.

- [ ] **Step 2: Write the failing test**

Append to `test/unit/aimode-stream.test.js`. Set `opening` to the first sentence of the model's answer as it appears in the fixture — the exact words, copied from the artifact:

```js
test('the body a signed-in session sends is read as it is framed', () => {
  const body = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'aimode-folif.txt'), 'utf8');
  const opening = 'THE FIRST SENTENCE OF THE ANSWER, COPIED FROM THE FIXTURE';
  const { calls, text, events } = run([body]);

  assert.equal(calls.length, 1, 'the call in the capture was found exactly once');
  assert.equal(calls[0].tool, 'read');
  assert.equal(text.includes('<dsx:read'), false, 'no tag reached the page');
  assert.match(text, /dsx-tool:/, 'the sentinel took its place');
  assert.ok(text.includes(opening), 'the answer text is not lost');
  assert.equal(events.filter((event) => event.type === 'reply-end').length, 1, 'the reply ends once');
});
```

Add `const fs = require('node:fs');` and `const path = require('node:path');` to the test's requires.

- [ ] **Step 3: Run it to watch it fail**

Run: `node --test test/unit/aimode-stream.test.js`

Expected: FAIL — the new case reports `calls.length` of 0, because the fixture is not newline-delimited JSON.

- [ ] **Step 4: Replace `rewriteLine` with the captured reader**

Keep `readAnswerText` and the `seen`/`shown` pair exactly as they are: the snapshot and split-tag properties come from them, not from the framing. Replace only the part that turns bytes into frames — the `state.buffer` split and `rewriteLine` — with a reader that follows the grammar note. Two rules the note may contradict, and how to resolve each:

- **Compressed** (`content-encoding: gzip` or `br` in the capture): the body must be decompressed before parsing. If the browser already hands back decoded bytes, record that in the note and leave the reader alone. If it does not, pass the response through unread — a half-read body is worse than none.
- **Snapshot framing**: keep feeding only the fresh part to `scanner.push`, and keep returning the whole field from `shown`.

- [ ] **Step 5: Run the tests, then pin the property the framing must not break**

Run: `node --test test/unit/aimode-stream.test.js`

Expected: PASS, all 8 cases.

Then add the case that holds the walker to the rule "a frame is read for every string in it, not for one field". Write `frameOf(fields)` in the test file next to `run`, with the signature `frameOf(fields: Record<string, string>): string`, rendering one frame in the captured framing:

```js
test('every text field of a frame is read, not just the first', () => {
  const frames = `${frameOf({ answer: 'one <dsx:read path="a.txt"></dsx:read>' })}${frameOf({ summary: 'two' })}`;
  const { calls, text } = run([frames]);
  assert.equal(calls.length, 1);
  assert.equal(text.includes('<dsx:read'), false);
  assert.ok(text.includes('two'), 'the second field was not dropped');
});
```

If the capture shows one frame carrying two text fields at once, use that shape instead of two frames.

Run: `node --test test/unit/aimode-stream.test.js`

Expected: PASS, all 9 cases.

- [ ] **Step 6: Commit**

```bash
git add extension/providers/aimode/stream.js test/fixtures/aimode-folif.txt test/unit/aimode-stream.test.js
git commit -m "Read the framing AI Mode answers with"
```

---

### Task 3: Find the user's own turn and the history payload

**Files:**
- Modify: `extension/providers/aimode/ui.js` (`messages.selector`, `messages.rowOf`, `transcript.selector`)
- Modify: `extension/providers/aimode/stream.js` (`rewriteHistory`, `looksLikeAnswerText` if the payload needs it)
- Create: `target_google_aimode/captures/2026-11-17-user-turn.txt` (the outerHTML of one sent message and of one answer)
- Create: `test/fixtures/aimode-bgasy.json`
- Modify: `test/unit/aimode-stream.test.js` (history case against the real payload)
- Modify: `test/unit/providers.test.js` (the selector assertion)

**Interfaces:**
- Consumes: the mounted composer from Task 2's provider.
- Produces: `ui.messages.selector` (string) that matches the answer root **and** the user's turn but no other part of the page; `ui.messages.rowOf(node)` returning the element to hide for a result marker; `rewriteHistory(payload) → { tools, results, sessionId, tokens }` with `tools` non-empty for a payload that holds calls.

- [ ] **Step 1: Capture the DOM and the history payload**

In the AI Mode tab, with a message already sent and answered, evaluate a script that writes `document.querySelector('[data-lf-root]').outerHTML` and the sent message's `outerHTML` to `target_google_aimode/captures/2026-11-17-user-turn.txt`. Separately capture one `/async/bgasy` body through the same `Network.getResponseBody` route as Task 1, redact it, and save it as `test/fixtures/aimode-bgasy.json`.

Expected: the user-turn file names the element that holds the sent query; the bgasy fixture parses as JSON.

- [ ] **Step 2: Write the failing test for the history payload**

In `test/unit/aimode-stream.test.js`:

```js
test('the history payload a signed-in session sends gives its calls back', () => {
  const payload = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'aimode-bgasy.json'), 'utf8'));
  const before = JSON.stringify(payload);
  const { tools } = Aimode.rewriteHistory(payload);

  assert.ok(tools.length >= 1, 'the calls in the payload were found');
  assert.equal(tools[0].tool, 'read');
  assert.notEqual(JSON.stringify(payload), before, 'the payload was rewritten in place');
  assert.equal(JSON.stringify(payload).includes('<dsx:'), false, 'no raw tag is left in it');
});
```

- [ ] **Step 3: Run it to watch it fail**

Run: `node --test test/unit/aimode-stream.test.js`

Expected: FAIL — `tools.length` is 0, because the walker does not know this payload's shape.

- [ ] **Step 4: Fix the history walker**

Adjust `rewriteHistory` to the shape the fixture shows, keeping `looksLikeAnswerText` as the gate for which strings are text and the id shape from Global Constraints. If the payload nests its turns differently, walk that nesting; do not add a second generic walker.

Run: `node --test test/unit/aimode-stream.test.js`

Expected: PASS.

- [ ] **Step 5: Write the selector assertion from the capture**

The user-turn capture names the element that holds the sent query. Add to the ui-half test in `test/unit/providers.test.js`, for aimode only, an assertion that `ui.messages.selector` contains that element's attribute or class as a literal string — for example, if the capture shows `<div data-turn="user">`, then:

```js
  // The user's own turn is where a result marker is drawn, so the selector has to reach it.
  assert.ok(Providers.SITES.aimode && providersUi('aimode').messages.selector.includes('[data-turn="user"]'), 'aimode reaches the user turn');
```

`providersUi(id)` is a three-line helper that loads `registry.js` and `providers/<id>/ui.js` in a `vm` sandbox the way the existing test already does, and returns `DsxProviders.current().ui`. Reuse the loop that is already in that test rather than writing a second sandbox.

- [ ] **Step 6: Run it to watch it fail, then fix the selector**

Run: `node --test test/unit/providers.test.js`

Expected: FAIL — the selector does not name the user turn yet.

Set `messages.selector` to a comma-separated list of the answer root and the user-turn container named by the capture. Set `transcript.selector` the same way so `/export` keeps working. Keep `rowOf` returning the element that must be hidden for a result marker.

- [ ] **Step 7: Run the tests**

Run: `node --test test/unit/aimode-stream.test.js test/unit/providers.test.js`

Expected: PASS.

- [ ] **Step 8: Run the whole suite**

Run: `npm test`

Expected: 0 failing. `test/unit/host.test.js` may fail on a Windows background-poll timing; it fails the same way on a clean tree and is not this plan's business.

- [ ] **Step 9: Commit**

```bash
git add extension/providers/aimode/ui.js extension/providers/aimode/stream.js test/fixtures/aimode-bgasy.json test/unit/aimode-stream.test.js test/unit/providers.test.js target_google_aimode/captures/2026-11-17-user-turn.txt
git commit -m "Find AI Mode's own turns and read its history"
```

---

## Not in this plan

Independent subsystems, each worth its own plan. Listed with the evidence, so nothing here is lost.

| Open item | Evidence | What unblocks it |
|---|---|---|
| **Five provider sheets define a palette nothing reads.** `--dsx-accent`, `--dsx-surface`, `--dsx-text`, `--dsx-border` are declared under `[data-dsx-ui]` in all five `providers/*/page.css`, and no element carries `data-dsx-ui`; `extension/page.css` reads only `--dsx-terminal-width`. `docs/architecture.md:82` says the controls are drawn with these tokens. | `grep -rn "\-\-dsx-accent" extension/` returns definitions only | A decision: wire the tokens into the chrome (and set the attribute on its roots), or delete the five blocks. Ready to plan now — no capture needed. |
| **DeepSeek's batch budget has never been on the wire.** Commit `99ee0e4` answered the site's 16-result query ceiling with one message per batch; `test/unit/protocol-result-batch.test.js` covers the text, not the send. | session note: "never live-tested" | One task with more than 16 results, then read the transcript for a single result message carrying all of them. |
| **MiMo's context window is declared, not measured.** `registry.js:63` says 200,000. | the meter's own note | The studio's model settings payload, read the way `deepseek/context-usage.js` reads its own. |
| **Release.** The fixed files are in `webchat-harness-fork`; Chrome loads that folder, but `webchat-harness-main` is the installed tree. | `tmp/cdp-ext-path.mjs` prints the fork's `extension` | Copy the changed files across, then `installer/release.ps1`. |
| **AI Mode cannot delete chats or attach files.** Both return `{ ok: false }` by design. | `extension/providers/aimode/net.js` | A delete endpoint and an attach-by-id route in a signed-in session. |
