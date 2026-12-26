# What is copied and what changed

Source: WebChat Harness 0.15.7 (including its uncommitted Arena / Agent Mode work). Target: this standalone Arena-only build.

## Copied verbatim (behaviour preserved)

Every shared file the Arena content-script blocks load, plus the native host and its tools:

- `page-hook.js`, `content.js`, `cards.js`, `menus.js`, `page-controls.js`, `sidebar-projects.js`, `slash-commands.js`, `terminal.js`, `think-collapse.js`, `think-tokens.js`, `page.css`, `background.js` (see edits below).
- `lib/`: protocol, tool scanner, chip hider, chat stats, format tokens, chat export, adopt ids, terminal core, agent view, todo, recovery, projects, agent pool/registry, script hash, update check, slash match.
- `providers/arena/`: `net.js`, `ui.js` (see edits below), `page.css`, `stream.js` (see edits below).
- `host/`: the whole Node native host — `host.js`, `tools.js`, `instructions.js`, `mcp*.js`, `toml.js`, `pick-folder.ps1`, `audit.js`, `dashboard.js`.
- `installer/check-extension.js`, `build-firefox.js`, `Setup.cs`, `build.ps1`, `release.ps1`.
- The Arena-relevant unit tests and `test/fixtures/arena-stream.sample`.

Removed: `providers/{deepseek,qwen,claude,mimo,aimode,gemini}/`, the tests that exercise those transports, and `test/e2e` (which mocks DeepSeek). All text sources were normalised from CRLF to LF; three upstream source-text tests had been failing purely because of CRLF and now pass.

## Identity

| Field | Upstream | This build |
| --- | --- | --- |
| Name / version | WebChat Harness 0.15.7 | Arena Harness 1.2.2 |
| Chromium id | `hacpjcoldiccblakbdgcnccmlehckaek` | `liojabmcfljghbjbocnkjjflokkmhbnn` |
| Native host | `com.dsx.shell_host` | `com.arena.harness.host` |
| Firefox id | `deepseek-web-agent@itsdaxi` | `arena-harness@local` |
| Host permissions | seven origins | `https://arena.ai/*` |
| Content-script blocks | fourteen | four |
| Update check | on by default, upstream GitHub releases | off by default |

## 1.3.3 — lighter Arena startup

- Storm Folio starts with a still image and delays animation until after page load. The artwork now ships as separate local files so the browser can skip unused images.
- Removed a hidden WebGL animation and grouped repeated layout checks during page loading into one per animation frame.
- **Interactive lighting** is now optional in the extension’s appearance settings. It limits rendering resolution and frame rate. **Quiet motion** and system reduced motion keep the background still.

This update changes the extension only. Reload the updated extension and refresh open Arena tabs.

## 1.3.2 — tool recovery and undo

- A partial reply can finish an edit or append another tool call without repeating a read already recovered from the same row.
- When the native host reconnects, the extension retries approved commands that never left the page and still belong to the active context. Commands awaiting an acknowledgment stay paused.
- New checkpoints record a high-resolution time to order changes made in the same millisecond. Undo and cleanup use the same ordering. Existing checkpoints remain readable.
- The README explains setup, permissions, MCP, troubleshooting and updates. Regression tests cover reply recovery, reconnects, attachment routing, chat budgets and checkpoint ordering.

Update both the extension and the native host to get all fixes. See the [update instructions](../README.md#update-or-uninstall).

## 1.3.0 — durable delivery

1. **Results stay recoverable until confirmed.** With durable delivery, a cleared composer, an HTTP success or a new stream does not prove the result reached the conversation. Arena retains the batch as unconfirmed until the page consumes its marker.

## 1.2.2 — the scrub runs after adoption, and the guard can see

A live diagnostic pass on 2026-11-24 (Agent Mode `/agent/<id>` plus a fresh Direct chat `/c/<id>`) refuted two 1.2.1 claims and found the stale-script guard dead. All findings were measured, not inferred.

1. **The reasoning scrub never fired on Agent Mode.** Measured: 22/22 prose rows matched `MESSAGE_SELECTOR` and **0** sat outside it, because the thinking body is a `.prose` **inside** `[data-chat-message-id]`. The 1.2.1 rule skipped any row matching `MESSAGE_SELECTOR`, so all 10 reasoning rows were skipped and 5 of them kept a complete `<dsx:shell>`/`<dsx:write>` block (before 5 → after 5). A 4,833-character `<dsx:write>` block also stayed literal in an **answer** row.
2. **And it could cut an answer on a Direct battle.** Measured on `/c/`: `[class*="bg-surface-raised"] > .prose` = 2, and both were user rows; the four answer rows live in the battle columns (`bg-surface-primary`, `basis-1/2`) and did **not** match the selector. Because the scrub ran immediately *before* `adoptRawTags`, a raw tag in such an answer was cut before adoption could read it — the call was lost.
3. **Both are fixed by order, not by another selector.** `scrubRenderedTags` now runs **after** `adoptRawTags` and cuts only rows adoption left behind: no `data-dsx-adopted`, no `dsx-card`, not hidden, not the composer, not a user turn. A call adoption was going to take is still in the text when adoption runs; a tag nothing will run — reasoning, history, an ineligible row — is cut from the display. The `MESSAGE_SELECTOR` skip is gone, so the rule no longer depends on which surface the row belongs to. One row can carry several blocks; the whole row is cleaned in one pass (up to eight).
4. **The stale-script guard could never fire.** `contentFileHash()` fetches the five files in `STALE_CHECK_FILES` (`content.js`, `page-hook.js`, `lib/protocol.js`, `providers/arena/stream.js`, `providers/arena/net.js`) through `chrome.runtime.getURL`, but `web_accessible_resources` listed only `FEEDBACK.md`. Live console showed five `Denying load of chrome-extension://…` errors per load, the hash stayed `null`, and `staleScript` could never become true — the pill could never say "reload this tab", which is exactly the guard for a tab running old code against a newer build. All five files are now listed. Four of them already run in the MAIN world, so only `content.js` is newly readable by the page.

Confirmed working in the same pass: the `/c/` end-to-end round trip (7 cards, a real `git status --short --branch` at `exit 0`, output returned), marker hygiene (3 marker attributes = 3 hidden nodes, 0 marker text outside the composer, 0 stall markers), and 1.2.2's build identity proved behaviourally by a synthetic prose row that was cut within 3 s.

Still open, recorded rather than fixed:
- **`/c/` battle answers are still not matched** by `ui.messages.selector`, so adoption and result-hiding do not see them; live calls work through the page hook's stream path instead. A selector for the battle columns needs its own live study — guessing at `basis-1/2` would be the same mistake twice.
- **Two unsolicited follow-ups** on `/agent` about a minute apart ("Budget still exhausted — no tools can run until you reply.") alongside results carrying `status="rejected" note="Stop…"`. That string is not in the extension; it is the model paraphrasing `STEP_LIMIT_NOTE` from 1.1.9's step budget. The refusal is working; why it produced a second turn needs its own diagnosis.
- 55 × `Unchecked runtime.lastError: Could not establish connection` in one page life; a slash command (`/status`) that reached the model as chat text in a Direct chat; an empty hidden bubble left behind; hidden-row counts are per element (3 nested nodes per hidden result), so counting `[data-dsx-result-marker]` overstates the number of messages.

## 1.2.1 — a Direct chat is a chat too

Live verification of 1.2.0 on 2026-11-24, in a Direct chat (`/c/<id>`, Chat mode, `gemini-4-argon-high`, `Full access`). The 1.2.0 fix held where it could be observed: a four-file shell probe streamed, ended, delivered `result-taken` ~3 s later and the model answered, with no stall nudge and no repeated final answer. Two limits on that result, stated plainly: both probes closed their streams normally, so the **10-second quiet gate was never exercised** (0 `stream-stall-reset` messages were seen), and the exact loaded build could not be read from page world.

The same pass found two real defects:

1. **A Direct chat has no message ids at all.** Measured: **0** `[data-chat-message-id]`, **0** `[id^="chat-message-"]`, 101 `.prose` blocks. The primary selector required that wrapper, so `adoptRawTags`, `collectResultText`, the prose half of `hideResultMessages` and `scrubRenderedTodos` all saw an empty transcript on `/c/` — the surface the user actually works on. `ui.messages.selector` now also matches the raised-bubble child: `[class*="bg-surface-raised"] > .prose`. Measured 50 of 50 bubble prose are direct children, with **0** nesting and **0** `not-prose` false positives, so the fallback cannot double-count. `/agent` keeps its wrapper path unchanged, and `contenteditable` plus `isComposerNode` still keep the composer out.
2. **Raw tags were visible — in reasoning, not in answers.** Measured: 14 prose blocks carried a `<dsx:…>` tag and **all 14 were reasoning**; answer prose had **zero**. The harness deliberately does not adopt from reasoning (a tag there is a plan, not a call), and nothing removed it from the display, so `<dsx:shell timeout="15">…</dsx:shell>` stayed on screen as literal text. `scrubRenderedTags()` now cuts a **complete** tool block from any prose row the harness will never adopt, and skips rows that match `MESSAGE_SELECTOR` — an answer row keeps its tag because adoption reads the call out of it. An opening tag with no close is left alone: that is a reply still being written. It runs on the mutation pass and both full passes, next to `scrubRenderedTodos`.

Not changed, deliberately: reasoning is still not scanned for **calls**. The 1.1.7 `reasoning-delta` scanner remains deferred; this release only stops a plan from being drawn as transport syntax.

Verification: `rendered-tag-scrub` (6, including the live strings) and an updated `arena-result-filter`; three wiring checks added. The 1.2.0 quiet gate still needs a scripted "review card without a stream close" scenario to be proven — a normal tool round trip does not exercise it.

## 1.2.0 — a finished result always goes out

Live diagnosis on 2026-11-24 in a signed-in `arena.ai/c/<id>` Direct chat (Chat mode, `gemini-4-argon-high`, `Full access`, `Shell · Connected`). The screenshot showed two shell cards returned (`exit 0`, 708 ms / 589 ms) and a third blank "Shell command" card with Stop still on screen; the final frame showed three near-identical "diagnosis complete above" answers. Network capture: three `POST /nextjs-api/stream/post-to-evaluation/<chat>` all 200 with `text/event-stream`, each terminating in `ad:`/`bd:{"finishReason":"stop"}`, no 4xx/5xx, one stream open for 128 s, several overlapping. The host was fine; Arena was fine. The harness was holding a result it had already produced.

1. **Bytes, not the Stop button, decide whether a reply is live.** `pumpResults` used to ask `pageGenerating()` → `net.isGenerating()`, which just looks for Arena's `Stop generating` control. Arena draws that control for the whole live turn **including the tool wait**, so a pinned stream counter could never be cleared and the send gate (`activeStreams === 0`) never opened. `core.streamActivity()` now stamps `lastStreamAt` on every chunk of the comparison stream — heartbeats included — and ten seconds of byte silence (`RESULT_QUIET_MS`) frees the queued result. A reply that is genuinely still writing keeps the clock fresh and is never interrupted.
2. **Cancelled streams close their accounting.** `TransformStream.flush()` is not called when the page cancels a reader (a Stop, a chat change, or one of a Direct battle's two model sides losing), so `streamStarted()` was never balanced by `streamEnded()`. Both the comparison stream and the events subscription now call `finish()` from `cancel()` as well. `finish()` is idempotent, so a terminator row plus a body close still count once.
3. **Both stream counters reset together.** `page-hook.js` posted `stream-stall-reset` and **nothing in `content.js` handled it** — the hook zeroed `activeStreams` while the content script kept `streamsOpen > 0`, so the 45-second stall nudge kept firing, `replyInFlight()` stayed true and the repairs that hang off that moment never ran. A new `case 'stream-stall-reset'` sets `streamsOpen = 0`; `ui.isGenerating()` still guards adoption, so a live reply is untouched.
4. **An unfinished tag no longer blocks its own recovery.** `recoverStalledReply()` bailed on *any* `PENDING` tool, and `flushTurn()` bails on the same set. A tag cut off mid-write leaves a card in `writing` with no result: both escape routes were blocked, which is exactly the blank third card. The guard now exempts `writing` only — a command actually running on the host, a queued call, and a paused card waiting on the person still block the nudge.
5. **The truncation amplifier is configurable.** Result blocks on the wire carried `truncated="true"` because four `Get-Content -Raw` calls in one shell command exceeded the 20,000-character cap; the model then spent turns re-reading each file "to make sure nothing was truncated". The hook already understood `config.maxMessageChars` but `content.js` never sent it. `maxMessageChars` is now a setting (default `0` = unchanged 20,000); `chrome.storage.local.set({ maxMessageChars: 60000 })` raises it. Opt-in because a bigger cap means a bigger request body. Reading one file per call remains the cheaper fix.

The `dsx-result:stall-<timestamp>` seen in the DOM was `recoverStalledReply()` (`content.js`) pressing Stop and posting a synthetic nudge — a symptom, not the cause. Also confirmed live: **1.1.9's marker fix works** — 34 result rows hidden, all 34 tagged `data-dsx-result-marker`.

New tests: `stream-stall-recovery` (6, including a VM harness that runs the shipped pump decision with a pinned counter) and a rewritten `stream-quiet` (7). Seven wiring checks added. The reasoning scanner remains deferred; this session did not reproduce a tag leak inside thinking text.

## 1.1.9 — a job knows when to stop

Observed live on 2026-11-24 in a signed-in `arena.ai/c/<id>` Direct chat (`Shell · Connected`, model `gemini-4-argon-high`, `Full access`, workspace `yt-adblock`). One user message, `hey`, grew to **3 turns · 23 steps · LLM 7m 44s** with the task list already 3/3, and had to be stopped by hand. Three snapshots taken during the run (7 steps / 51.3s → 9 / 3m 3s → 16 / 7m 10s) showed it kept issuing `read` calls after declaring the work done, and each batch of results came back as a `dsx-result:` user turn. After the run stopped, a nine-id **batched marker** was still drawn as a right-aligned user bubble.

1. **The tool-call budget now counts reads.** `maxAutoTurns` (25) only ever counted *changes*: `decide()` ran `read`, `glob` and `grep` before reaching it, so a read loop was unlimited. The new `maxToolSteps` (default **20**, `0` disables) counts every accepted tool call from one user message, reads included. When it is reached the call is refused with `STEP_LIMIT_NOTE` — a clear "summarise and ask" result — rather than a paused card, because a card waiting for a person is what makes the model write the same read again. The existing change budget is untouched and still counted separately.
2. **A completed list ends the job.** `runTodo` latches `tasksComplete` when it sees the silent closing list that already exists in the code; a later non-`todo` call is refused with `TASKS_DONE_NOTE`. A list with unfinished work clears the latch, so a model that reopens the job can carry on. `stopAfterTasks` defaults to `true` and can be switched off for models that close the list early and then keep working.
3. **Result markers are hidden in every message shape.** `hideResultMessages` used to enumerate only `[data-chat-message-id] [class*="prose"]`. A plain right-aligned user bubble has no `.prose` descendant, so the marker was never found — which is why `-1`, `-2`, `-3` and finally the nine-id batch stayed on screen. It now walks `resultRowCandidates`: prose rows, `[data-chat-message-id]` wrappers, and `ui.messages.userSelector` user rows. `isResultMarkerText` accepts a marker, a `+`-joined batch, and a short "You said …" prefix, while leaving a real message that merely quotes a marker alone.
4. **Stranded markers are swept from stored messages.** `clearStrandedMarker()` in the page hook only ever cleared the composer, so a batch stored as the user's own turn came back on every re-render. `sweepStoredMarkers()` blanks those text nodes on the mutation pass and on both full passes, the same way `trimInjected` removes the hidden prompt. Hidden rows are tagged `data-dsx-result-marker` so the fix can be confirmed in the page inspector.

Both budgets reset on a **real** `user-turn` and on a manual approval (`run` / `retry` / `allow-chat` / plan approval). A tool result never resets them, so the result-delivery chain cannot refill the budget it just spent. A refused card can be retried by hand, which is the deliberate escape hatch.

Settings are plain storage keys: `chrome.storage.local.set({ maxToolSteps: 0 })` or `{ stopAfterTasks: false }`. A blank, negative or non-numeric `maxToolSteps` falls back to 20, never to unlimited.

Not remedied here: the `reasoning-delta` strip scanner (1.1.7) is still deferred — this session did **not** reproduce a tag leak in thinking text; Arena draws its own collapsed "Thought for 3 seconds" block, and `ui.thinking: null` simply means the extension does not manage it. Also note the live tab was a Direct chat in **Chat** mode, while most of this build's live-verified fixes were measured on `/agent`.

## 1.1.8 — the guards come back, moving forward

1.1.5–1.1.7 were an experimental line that was rolled back to 1.1.4. This release re-lands the three capabilities that mattered from it **as a forward version**: the code is the fixed form, the version goes up, and the one change that is not ready is deliberately left out rather than half-applied.

Inspected live on 2026-11-24 in the signed-in `arena.ai/agent` tab with the extension connected (`Shell · Connected`): the sidebar showed `<dsx:result id="01a209a7…" tool=…`, `<dsx:result id="01a2073d…" tool="read" …`, `Anthropichey <` and `hey <` as chat titles at the same time. 1.1.4's `trimInjected` cuts only the literal `dsx:system` out of link text, so all four survived.

Included:

1. **Past chats stay past.** `liveSessions` (filled at `stream-start`) and `liveMessageIds` (filled at `reply-end`) bound adoption, and `messageIdOf` reads a row's id from `[data-chat-message-id]` or `[id^="chat-message-"]`. Opening a chat from history can no longer re-run the commands its stored `<dsx:…>` blocks name on the user's machine.
2. **Repairs do not outlive the reply.** `recoveryEpoch` is bumped on `visibilitychange` and when the chat changes; all six repair timers capture it, and `inSameSession` keeps a timer armed for another chat out of this one. The turn watchdog drops a turn belonging to a chat the user left instead of flushing it.
3. **Titles are readable.** `cleanTitle` cuts a sidebar title at `dsx:system`, `dsx-result:` or `<dsx:`, trims the half tag a truncated title leaves (`hey <` → `hey`), names a marker-only title `Tool result`, and cleans `title` / `aria-label` as well as the link text, so hover and screen readers do not read the marker.

**The boundary is not optional.** 1.1.5's first guard was too strict: it refused a reply Arena recovered and drew again without the stream filter ever seeing it, so five raw `<dsx:read>` blocks stayed on screen instead of running. 1.1.8 therefore ships adoption with the boundary-aware eligibility of the later builds — `liveBoundary` is the last answer on screen when this job's first live reply began, and a row is eligible when it is the newest answer, follows the last live row, **or** follows that boundary. A recovered reply runs; a message from before the job is still history. `test/unit/adoption-boundary.test.js` locks the guard and the boundary together so they cannot be separated again.

Not included: the `reasoning-delta` strip scanner from 1.1.7. A tag written in the agent's expanded thinking is still drawn there. That is a separate parser change and is deferred, not silently dropped.

Verification: 542 tests pass, 2 skipped; 78 wiring checks. `test/unit/sidebar-title.test.js` covers the four titles seen in the live tab. `.gitattributes` from the rollback is kept: LF for text, binary declarations for images and archives.

## 1.1.4 — the sandbox correction waits for the fallback

A model that used Arena's sandbox shell, saw its mistake and wrote the `dsx:shell` tag itself was still corrected. The page reports its own tool on one event and the dsx tag on another; when the page's report arrived after the tag, it set `pageToolsThisTurn` back to true. The correction was queued after the reply, arrived after the dsx result, and started another turn — the late answer again.

- `content.js` keeps `dsxTagThisTurn`: any accepted non-todo tag sets it. It is reset at `stream-start` and `user-turn`.
- `mainReplyEnd` does not queue the correction when the latch is set.
- `sandboxCorrectionTry` drops a correction that was already waiting when the tag lands, instead of sending it.
- A correction whose `usedPageTools` is false (the tag cleared the flag) is dropped silently. It used to call `nudgeLater`, which was the late message on its own.
- Tests: the latch before the queue, a tag landing during the wait, and a turn with no page tool left.

## 1.1.3 — the closing list no longer reaches the page

Arena stores the model's text as written and re-renders it after a tool round trip, so the raw `<dsx:todo>` block came back on screen even though the stream filter had stripped it. The adoption pass reads calls out of that text and hides the row, but it can miss a row (or hide the answer prose with it), and the tag stayed visible.

`content.js` now scrubs the rendered message directly:

- `renderedTodoRange(text)` finds the opening `<dsx:todo>` (attributes and any case) and the closing `</dsx:todo>`; a reply cut off before the close runs to the end. A different tag (`<dsx:todos>`) or no tag is left alone.
- `deleteTextRange(row, start, end)` maps those offsets to text nodes and deletes the range, so the tag and its list go across whatever elements the page split them into. The prose before the tag stays.
- `scrubRenderedTodos(root)` runs **before** `adoptRawTags` on every mutation pass and every 1.5 s full pass: adoption hides the whole row to show its cards, which would take the answer prose with it. It skips a reply that is still being written (`replyInFlight`), so a half-written tag cannot cut the rest of the answer. A message that was only the list is hidden; the task list above the composer is the record.

Tests: `todo-tag-scrub` covers the range (with prose, without a close, with attributes, and a lookalike tag) and the call sites.

## 1.1.2 — live: the Stop label, and the closing list

Inspected live in the running `arena.ai/agent` tab. The page's Stop control says **`Stop generating`**; both provider halves looked for **`Stop generation`**. Nothing matched, so `isGenerating()` always said "idle":

- results were typed while the page was writing a reply; Arena answered with "Recovering the previous message", stopped the run, and the result landed in a chat that had ended;
- a marker was left in the composer (`dsx-result:01a20a37-…` was visible in the editor), the page stayed idle, and a later press submitted it — the late result, which started another turn;
- `replyInFlight()` was false during a reply, so raw tags were adopted while the answer was still being written.

Fixes:

- `providers/arena/ui.js` and `providers/arena/net.js` accept both labels (`STOP_CONTROL` / the page-world query). `stopReply`, `isGenerating`, `pumpResults` and `replyInFlight` now see the live run.
- The **send gate** no longer uses the Stop control: Arena draws it for the whole live turn, tool wait included, so believing it blocked every result until the run ended — and the run could not end without the result. The stream counter is the writing signal: zero during a tool wait (send), positive while text is written (wait). The deferred deadline extends on `activeStreams > 0` for the same reason.
- **A closing task list is silent.** A `<dsx:todo>` written alone with every task done is applied to the task list but not answered. Answering it woke the model, which wrote the same closing list again: seen live as five identical final answers, two to four seconds apart. A list written with another call, or one with an unfinished task, is still answered.
- Tests: both Stop labels, the send gate, and the silent closing list.

## 1.1.1 — one reply, one batch

Seen live: the model wrote five `<dsx:read>` tags in one reply. All five cards ran (35 ms each), but only `manifest.json` came back. The model said so, re-asked for the rest, and those four results arrived in the next turn — each one waking another turn, with older results landing in newer replies.

Two places ended the reply early:

1. `providers/arena/net.js` called `finish()` inside the first `onCall`. Arena never sends its own finish while a turn waits on a tool, so a tag has to end the stream — but ending on the **first** tag posted `stream-end` before the other four `tool-call` messages, even when all five tags were in the same text delta.
2. `content.js` closed the turn on `stream-end` and flushed it immediately. With only the first call registered, `flushTurn` sent one result; the other four were not in the turn, so `sendResult` sent each one standalone as it finished.

Fixes:

- `net.js`: a 250 ms settle after the last frame (`TOOL_SETTLE_MS`) closes the stream once all tags of the reply have been reported; every new frame pushes it back, and the stream's own finish still closes immediately.
- `content.js`: a 600 ms turn settle (`TURN_SETTLE_MS`). `stream-end` marks the turn closed and arms the settle instead of flushing; a new call or result re-arms it; `flushTurn` clears it. A call that arrives after the end now joins the open turn instead of starting a second one, and `answerIncompleteCall` does the same.
- Tests: `arena-net` sends five tags in one delta on an open stream and asserts five `tool-call` events before one `stream-end`; `turn-settle` asserts one batch after the settle, that a new result pushes it back, and that a flush cannot send twice.

## 1.1.0 — the helper tool is removed

`<dsx:agent>` and everything that existed only for it are gone. The model is no longer offered a sub-agent, the prompt has no helper section, and no code path opens a second tab.

Removed:

- `lib/agent-pool.js`, `lib/agent-registry.js`, `lib/agent-view.js`.
- `protocol.js`: `AGENT_SECTION`, `AGENT_REMINDER`, `buildHelperTask`, the `agents` option of `buildSystemPrompt` / `buildReminder` / `buildCompactSystemPrompt` / `buildPlanBlock` / `injectPrompt`, and `'agent'` in `TOOL_NAMES`.
- `background.js`: the whole Helpers section (pool, registry, viewer tabs, owner reports, `agent-*` messages), its imports and its port hooks.
- `content.js`: the helper state and storage, `startAgent`/`finishAgent`, the helper-tab lifecycle (`helperHello`, `helperProgress`, `helperStreamStart`, `helperReplyEnd`, `helperRetry`, `helperFinish`, `sendHelperFinal`), every `if (helper)` branch, the Agents list, the `agent-*` message cases, `AGENT_BUDGET_MS`, and the `helperRetryMs` setting.
- `page-hook.js`: `sendText` and the `send-prompt` message (the helper's opening task), `config.agent`, the `agents` option at every prompt call, `'agent'` in `MUTATING_TOOLS`, and the dead `promptOptions`/`setPromptOptions`.
- `menus.js` / `page-controls.js`: the Agents panel, its rows, keyboard handling, button, count, live dot and the "Main chat" back button.
- `cards.js`: the `agent` card kind and its title/body/note branches.
- `providers/arena/ui.js`: the `helper` option of `dismissPrompt`; `ui.helpers` is renamed `ui.retry` (`byReason` / `defaultMs`), since it is only the retry policy for a refused result.
- `providers/registry.js`: `helperPath`.
- Tests `agent-pool.test.js` and `agent-view.test.js`, and the helper assertions in `todo`, `stale-call-sweep`, `content-tool-dedupe`, `stream-quiet` and `arena-ui-prompt`.
- `docs/features/helpers.md` and the helper passages in the other docs.

The 1.0.1 note below mentions helpers opening on `/agent`; that path no longer exists in 1.1.0.

## 1.0.1 — late and duplicate results

Measured live on a signed-in `arena.ai/agent` chat: a `dsx-result:<id>+<id>` marker sat in the composer for minutes, identical `Get-Content` cards ran with different durations, and the same `<dsx:todo>` turn appeared three times. Three paths were responsible:

1. `accepted = … || streamsLive()` treated Arena's long-lived events subscription as proof that the marker just typed had been taken. It had not; the marker stayed in the composer and was submitted later.
2. A deferred result did not stop the queue. The next entry typed its marker into the same composer about 250 ms later, replacing the first, so only the newest could ever be submitted.
3. The deferred window was 8 s for every site. Arena's Agent Mode has been measured taking minutes between the marker leaving the editor and `/input` arriving, so the card reported "failed" and offered "Send again" while the first submit was still on its way.

Fixes:

- `streamEpoch` counts stream starts; acceptance needs a stream that started after the press, or the request rewrite consuming the marker. `streamsLive()` is no longer proof.
- A deferred result `break`s the pump loop, so the queue waits behind it. This is a deliberate change from the fork, whose test expected the next marker to be typed over the first.
- `ui.deferredMaxMs` lets a provider set its patience; Arena uses 120 s. At 6 s the card is told the page is holding the result (`result-blocked`), and while the page is generating the deadline extends instead of failing.
- A stranded marker is swept every 10 s, recognises the `+` of a batch, and is left alone while the hook still has a body for it.
- The dead `RESULT_FORCE_MS` constant is gone; the comment now explains why nothing forces a send into a live run.

## Edits, in the order they matter

1. **Trusted bridge** (`page-hook.js`, `content.js`). At `document_start` the isolated world generates a 24-byte secret and sends it over a `MessageChannel`; the page world consumes the offer in the capture phase with `stopImmediatePropagation`, then seals every `dsx-page` message with the secret. The content script refuses a message without it. This closes the confirmed forged-write path. VM harnesses now perform the handshake through `test/unit/bridge-harness.js`.
2. **`result-taken`** (`content.js`). The hook has posted this since 0.15.7 but the content script had lost the case, so a result whose send took longer than 15 seconds was typed twice. The timer is cleared; the card stays undelivered until `result-delivered`.
3. **Port boot** (`content.js`). `chrome.runtime.connect` is inside `try`/`catch`, a failed first connect schedules one paced retry (`connectRetryTimer`), and the periodic watchdog calls `connect()` when the port is missing.
4. **Result escape** (`lib/protocol.js`). A `</dsx:result>` inside command output becomes `</dsx:result__>` and the block terminator becomes `</dsx:result_>`; `RESULT_BLOCK`'s `result_?` can no longer end the block on the escaped text. `parseResultBlock` removes exactly two underscores. Older chats whose blocks ended with the plain form still parse.
5. **Live-verified Arena UI** (`providers/arena/ui.js`). `findNewChatButton` accepts `a[href="/agent"]`; `modelName` reads `button[aria-label="Model"]` when it names a model, else the `Mode` combobox ("Agent" / "Chat"), and no longer claims "Arena Direct" on a surface that publishes no model. Measured on a signed-in `arena.ai/agent` and `arena.ai/c/<id>` page on 2026-11-24: composer `div.tiptap[contenteditable]`, send `button[aria-label="Send message"]`, mode `button[role="combobox"][aria-label="Mode"]`, model `button[aria-label="Model"]` with text `gemini-4-argon-high`, sidebar links `/agent/<uuid>` and `/c/<uuid>`.
6. **Sidebar titles** (`content.js`). `trimInjected` also cuts the hidden `<dsx:system>` block out of chat-link text, which Arena titles from the first message.
7. **Agent paths** (`providers/registry.js`, `background.js`, `content.js`). `chatPath` is now `/agent/{id}`, `directChatPath` records `/c/{id}`, helpers open at `/agent#dsx-agent=<id>`, and `openProjectChat` uses the sidebar link's real href when one exists.
8. **Stream dedup** (`providers/arena/stream.js`). 788 → 493 lines: one `flushTools()` call, one `pageTools.clear()` per turn, one tool-input and one tool-output branch. No behaviour change; `test/unit/arena-stream-dedupe.test.js` holds the line.
9. **Standalone updates** (`background.js`, `host/install.js`, `installer/Setup.cs`). New host name everywhere; `checkForUpdates` defaults to `false`.
10. **Tests**. Removed provider-specific suites, repaired two stale Arena expectations, added `bridge-auth`, `arena-agent-ui` and `arena-stream-dedupe` suites, and added `tools/verify.js` for wiring checks.

## Verification

- `npm run verify` — 58 wiring checks and every script parses.
- `npm run smoke-host` — sends a real `hello` frame to `host/host.js`; on this machine it answered `host 1.0.1 on win32`, PowerShell with 3 shells, features `read-instructions, mcp, attachments`.
- `npm test` — the Arena-focused unit suite.
- Live browser: `arena.ai/agent` and `arena.ai/c/<id>` inspected through the user's Chrome on 2026-11-24; the upstream extension was loaded and its native host connected. The findings above are from that page, not from the upstream comments.
