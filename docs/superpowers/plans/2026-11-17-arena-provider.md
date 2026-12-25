# Arena.ai Provider: Full DeepSeek Parity Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add `arena.ai` as a first-class provider, reaching parity with `deepseek` on every user-visible feature — workspace access (`read`/`write`/`shell`/`glob`/`grep`), tool-call cards, result batching, thinking collapse, context meter, projects, attachments, export, auto-recover, auto-nudge, helpers — for any `model_a=` value the Direct comparison page accepts.

**Architecture:** Follow the established two-world provider contract. `extension/providers/arena/` holds `net.js` (page MAIN world, published as `DsxProviderNet`), `stream.js` (wire format → `DsxArenaStream`), `ui.js` (isolated world, `DsxProviders.define('arena', { ui })`), `page.css`. The extension's shared `page-hook.js` already supplies the workspace bridge, result queue, prompt injection, and composer driving; the provider only rewrites arena's traffic and describes arena's DOM.

**Tech Stack:** Plain ES2018 in two browser worlds (no build step), Chrome DevTools Protocol for captures, `node:test` for tests, `gh` CLI not applicable (issues disabled — tickets live in this file).

**Spec (inline — GitHub issues are disabled on `clyros/arena-harness`):**
- URL shape `https://arena.ai/text/direct?model_a=<model-slug>` selects a single model for comparison.
- Composer is a plain `<textarea name="message" placeholder="Ask anything…">` inside a `<form>`; send is `button[aria-label="Send message"]`.
- Attachments flow through `input[type="file"]` accepting png/jpg/webp/pdf — reuse for `read` on binary files.
- Model is chosen by the `model_a` query param, not a stored setting.
- A **direct** comparison has one assistant turn; the room also offers battle/side-by-side modes — the provider must work on `direct`.

## Global Constraints

- Tool syntax is `<dsx:shell timeout="30">command</dsx:shell>`; a missing timeout falls back to 120 s, maximum 600. Do not change `extension/lib/protocol.js` sentinels.
- One reply's tool results share a 20,000-character budget.
- The tool scanner is `createToolScanner` from `lib/tool-scanner.js`; do not fork it.
- The hidden prompt is injected by `page-hook.js`; provider `net.js` only strips tool syntax from responses and reports what it sees.
- Documentation in UK English; `CHANGELOG.md` entry; `docs/providers/arena.md` page; `docs/README.md` table row; `README.md` supported list; `extension/providers/registry.js` entry; two `content_scripts` blocks + one `host_permissions` entry in `manifest.json`; nothing else names `arena`.
- No manual `manifest.json` version bump.

---

## Task graph

```
T1 wire capture  ──▶ T2 stream.js ──▶ T3 net.js ──▶ T4 ui.js ──▶ T5 registry+manifest ──▶ T6 registry tests
                                    │                                │
                                    └────────▶ T7 host/workspace  ───┴──▶ T8 end-to-end parity test
                                                                        │
                                                                        └──▶ T9 docs + changelog
```

T7 (workspace bridge) is the **critical path for the user's stated priority** — it depends on T2/T3 only, not on UI polish, so it can ship early.

---

### T1 — Capture the wire (blocking everything else)

**Why:** Without the real send request and stream shape, `stream.js` is guesswork. The DOM probe already showed the composer; what is missing is what happens when a message goes.

**Steps**
- [ ] With the user's permission, send the single probe message `"Reply with the single word: pong"` on the open `arena.ai/text/direct?model_a=gemini-4-argon-high` tab.
- [ ] Capture every response body: `tmp/ask-and-capture-all.mjs 93E1FDE4A44D39A5DFBBEC76A6AD4086 "Reply with the single word: pong" target_google_aimode/captures/arena/` (reuse the aimode capture script).
- [ ] Record in `docs/providers/arena.md`: the send endpoint (path + method + body shape), the stream framing (SSE `data:` vs chunked JSON), the first-token event, the reply-end marker, the usage/token field if present, the thread-id field.
- [ ] Save one trimmed sample under `test/fixtures/arena-stream.sample` (no cookies/tokens) for replay in `test/unit/arena-stream.test.js`.
- [ ] **Do not** proceed until the sample is in hand.

**Deliverable:** `target_google_aimode/captures/arena/*.body`, `test/fixtures/arena-stream.sample`, notes in `docs/providers/arena.md`.

---

### T2 — `extension/providers/arena/stream.js`

**Why:** Turns arena's stream into the shared event contract (tool-open, tool-call, first-token, usage, reply-end), so `page-hook.js` can drive tool execution.

**Pattern:** Copy `extension/providers/deepseek/stream.js` shape: `createSseRewriter({ sessionId, live, onEvent })` that strips `<dsx:...>` tags via `createToolScanner`, plus `rewriteHistory(payload)` for the reload path.

**Steps**
- [ ] Write `test/unit/arena-stream.test.js` first, replaying `test/fixtures/arena-stream.sample` through `createSseRewriter` and asserting: `pong` arrives as text, no `<dsx:` leaks, a tool call in the stream fires `onCall` once, `reply-end` fires on the site's terminator.
- [ ] Implement `stream.js` against that test.
- [ ] Add `rewriteHistory(payload)` that strips injected prompt + parses result markers from user turns; mirror `deepseek/stream.js:283-334`.
- [ ] Handle truncated replies: if `reply-end` arrives with no tool call and no answer text, emit the same "carry on" nudge that `deepseek` uses.

**Deliverable:** `extension/providers/arena/stream.js`, `test/unit/arena-stream.test.js`, fixture.

---

### T3 — `extension/providers/arena/net.js`

**Why:** Wraps arena's fetch/XHR, injects nothing (the hook does that), rewrites the response body through `T2`, and reports `first-token`, `usage`, `reply-end`, `history`, `stream-error`.

**Pattern:** Copy `extension/providers/claude/net.js` (fetch-based, same shape as `aimode/net.js`). Endpoint regexes go at the top, named as in `aimode/net.js:18-20`.

**Steps**
- [ ] Write `test/unit/arena-net.test.js`: mock `globalThis.fetch`, assert `net.install(core)` intercepts only the observed arena endpoints, calls `core.post({type:'first-token'})` on first chunk, posts `reply-end` on terminator.
- [ ] Implement `net.js`.
- [ ] `attachFiles(files)` must drive the composer's `<input type="file">` — same pattern as `deepseek` (`ownAttachButton: true`) — so `read` on an image/PDF reaches the model.
- [ ] `deleteChats()` — find the sidebar's delete call in the capture; if arena has none, `return Promise.resolve({ ok: false, error: 'unsupported on arena' })` and say so in `docs/providers/arena.md`.

**Deliverable:** `extension/providers/arena/net.js`, `test/unit/arena-net.test.js`.

---

### T4 — `extension/providers/arena/ui.js`

**Why:** The extension's own world describes arena's DOM: composer, send button, message rows, thinking blocks, sidebar, model picker.

**Pattern:** Copy `extension/providers/deepseek/ui.js` structure. Selectors live **only** here.

**Steps**
- [ ] `composer.mount()` — insert the dsx toolbar above the `<form>`; `ownAttachButton: true` so the paperclip drives arena's own file input.
- [ ] `modelName()` — read the `[role="combobox"]` text ("Direct" / model name) or the `model_a` query param; display in the model panel.
- [ ] `messages.selector` — the assistant turn container. Identify from the capture.
- [ ] `thinking.container` / `thinking.content` — only if arena renders reasoning; if not, omit and document "no thinking blocks".
- [ ] `sidebar.linkSelector` / `idOf` — chats are reached via `/text/<mode>?model_a=...`; if arena has no per-chat URL, `sidebar.findList` returns `null` and projects stay hidden.
- [ ] `modelName()` fallback for battle mode (two model_a params) — report both.

**Deliverable:** `extension/providers/arena/ui.js`, `extension/providers/arena/page.css`.

---

### T5 — Registry + manifest wiring

**Steps**
- [ ] Add to `extension/providers/registry.js` `SITES`:
  ```js
  arena: {
    id: 'arena',
    name: 'Arena',
    host: 'arena.ai',
    origin: 'https://arena.ai',
    chatPath: '/text/direct?model_a={id}',
    newChatPath: '/text/direct',
    assistant: 'Arena',
    model: 'Direct comparison',
    contextWindow: 200000,
  },
  ```
- [ ] `extension/manifest.json`: add `"https://arena.ai/*"` to `host_permissions`; add the two `content_scripts` blocks (MAIN world: `protocol.js`, `tool-scanner.js`, `providers/arena/stream.js`, `providers/arena/net.js`, `page-hook.js`; isolated world: `providers/arena/ui.js`, `content.js`).
- [ ] **Do not** bump `version`.

**Deliverable:** registry entry, manifest blocks.

---

### T6 — Registry + providers test

**Steps**
- [ ] Extend `test/unit/providers.test.js` to assert `SITES.arena` exists with the right host/origin/paths.
- [ ] `test/unit/content-boot-order.test.js`: assert `arena` loads both worlds in the right order.
- [ ] `npm test` green.

---

### T7 — Workspace access (user's top priority)

**Why:** The user said: *"Most important is it can access into our workspace like deepseek."*

**How it works already:** `page-hook.js` injects the hidden prompt that tells the model it has `read`/`write`/`shell`/`glob`/`grep`, then watches for `<dsx:...>` tags in the assistant turn, queues them, and sends the result back through the composer. **Nothing about the workspace is provider-specific** — the host side (`host/tools.js`) does not care which site the message came from.

**What arena needs:** nothing beyond T2's stream rewriting. The moment `stream.js` strips a `<dsx:read>` tag from arena's stream and fires `onCall`, `page-hook.js` routes it to the native host, the host reads the file, and the result goes back through the composer.

**Steps**
- [ ] Write `test/unit/arena-workspace.test.js`: feed a fake stream containing `<dsx:read path="a.txt"></dsx:read>` through `createSseRewriter`; assert `onCall` fires with `{ tool: 'read', command: 'a.txt' }`; assert the tag never appears in the rewritten text.
- [ ] Repeat for `write`, `shell`, `glob`, `grep`.
- [ ] Manual check: with the extension loaded, ask arena `"Use <dsx:read path="package.json"></dsx:read> to read the package.json and reply with the version"` — the card appears, the host serves the file, the reply completes.
- [ ] **Acceptance:** workspace is reachable from arena end to end.

---

### T8 — End-to-end parity test

**Steps**
- [ ] Extend `test/e2e/mock-deepseek.html` with an arena mock, or add `test/e2e/mock-arena.html` replaying the captured stream.
- [ ] `test/e2e/run.py`: add an arena scenario covering: send, tool call card, result delivery, thinking collapse (if present), export.
- [ ] `npm test` green.

---

### T9 — Docs + changelog

**Steps**
- [ ] `docs/providers/arena.md` — same shape as `deepseek.md`: controls, files, projects (or "unsupported"), fragile spots, helper limits (note arena's reCAPTCHA, if relevant).
- [ ] `docs/README.md` — add arena row.
- [ ] `README.md` — add to supported list.
- [ ] `CHANGELOG.md` — user-visible entry.
- [ ] `AGENTS.md` — no change (no arena-specific gotcha yet; add one if the capture reveals a reCAPTCHA trap).

---

## Not in this plan

| Open item | Why | What unblocks it |
|---|---|---|
| Battle mode (`/text/battle`) and side-by-side (`/text/side-by-side`) | The user asked for `direct` specifically; other modes double the assistant turns per reply. | A second capture and a `stream.js` branch for two panes. |
| Projects sidebar for arena | Arena has no visible projects feature — nothing to project into. | An arena-side feature appearing. |
| ReCAPTCHA handling | The invisible recaptcha widget exists; a real message may need it to pass. | The T1 capture. If it fires, the provider may need to delay the first send until the widget's token is filled — check before shipping. |
| Model list refresh | `model_a=` slugs live in the page's script bundle; hardcoding them is fragile. | A capture of the model-picker's network call (if any). |
| Cross-provider helper pool | `lib/agent-pool.js` already shares helpers across sites; arena needs its rate limit captured. | T1 capture, then measure the same way `deepseek.md` did. |

---

## Execution order recommendation

Because T7 is the user's priority, ship it first:

1. **T1** → **T2** → **T3** (this is what makes `read`/`write`/`shell` work)
2. **T7** (prove it works — this is the "workspace access" milestone)
3. **T4** → **T5** → **T6** (proper UI + registration)
4. **T8** → **T9** (end-to-end polish + docs)

If the user only wants workspace access, stop after step 2. That is a working extension on arena.