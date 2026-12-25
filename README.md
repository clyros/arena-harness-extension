<p align="center">
  <img src="docs/assets/logo.svg" width="112" alt="Arena Harness">
</p>

<h1 align="center">Arena Harness</h1>

<p align="center"><strong>Your own tools, inside Arena's chat.</strong><br>
Files, shell and MCP on the machine in front of you — not the site's sandbox.</p>

A standalone browser extension for [Arena.ai](https://arena.ai) — built for Arena's **Agent Mode (`/agent`)**, keeping Direct chats (`/c/<id>`) working. It gives the chat you already use tools to read, search and edit files, run commands and use MCP servers on your own computer. No API key, no separate app: cards, approvals, the task list and the status pill live in the site's own page.

This build began as a one-site copy of `webchat-harness-fork` 0.15.7. Its Arena behaviour is preserved; the other providers are removed. See [docs/CHANGES.md](docs/CHANGES.md) for exactly what is byte-identical and what was improved.

Unofficial and unaffiliated with Arena. It relies on Arena's private web API and page structure, so a site update can break it. Check Arena's terms of use before relying on it. Read [docs/security.md](docs/security.md) before allowing commands without asking.

## Install from source (Windows, macOS, Linux)

Node.js 18 or newer is needed for the native host only.

```bash
cd arena-harness
node host/install.js                 # registers com.arena.harness.host for this extension id
npm run verify                       # structural check
npm run smoke-host                   # one real native-messaging frame to the host
npm test                             # unit suite
npm run release -- --setup           # full gate + Chromium/Firefox zips + Windows setup + SHA256SUMS
```

1. Open `chrome://extensions` (or `brave://extensions` / `edge://extensions`), turn on **Developer mode**, **Load unpacked**, and select the `extension/` folder of this project.
2. Restart the browser and open `https://arena.ai/agent`. The pill at the top right should read **Shell · Connected**.

On Windows you can also build a standalone installer (`dist/<version>/dsx-<version>-setup.exe`, bundling Node.js and the computed host payload) with `npm run release -- --setup` or `installer/build.ps1`. It installs under `%LOCALAPPDATA%\ArenaHarness` so it sits beside any upstream install.

`host/install.js` writes a launcher that points at this project's `host/host.js`, so run it again if you move the folder or change your Node installation. It registers all Chromium browsers and Firefox by default; pass `--browsers brave,chrome` to narrow that. `--uninstall` removes it.

**Identity.** This build has its own key and its own native host name, so it can sit next to the upstream extension without either taking over the other's registration.

| | |
| --- | --- |
| Chromium extension id | `liojabmcfljghbjbocnkjjflokkmhbnn` |
| Native host name | `com.arena.harness.host` |
| Firefox id | `arena-harness@local` |
| Version | `1.3.1` |

Because the id is new, the host must be registered from this tree even if the upstream host is already installed.

## What it does

- The fork's tools: `read`, `write`, `edit`, `glob`, `grep`, `shell` (including background jobs, `poll`, `kill`), `mcp`, `plan`, `todo`, attachments and instruction files. The `<dsx:agent>` helper tool has been removed entirely: there is no sub-agent, no Agents menu and no helper tabs.
- Approval cards with diffs, four permission presets (Plan / Read Only / Workspace Write / Full access), a task list above the composer, a context meter, a side terminal, slash commands, chat export and projects.
- Arena's two wire formats: the RSC "flight" stream on Direct chats and the Agent Mode `/api/chat/<id>/events` SSE batches. Tags are stripped before the page renders them and results go back through Arena's own composer.

The rest of the docs (`docs/`) came from the upstream fork and describe the same features; where they list other chat sites, read "Arena" — the registry and manifest here carry Arena only. [docs/providers/arena.md](docs/providers/arena.md) is the site-specific reference.

## What is better than the copy

1. **Forged tool calls are refused.** The upstream finding was a High-severity integrity bug: any page script could `postMessage` a fake `tool-call` and write a file inside the workspace with no card and no prompt. The two worlds now agree on a random secret over a `MessageChannel` at `document_start`, before page scripts run, and the content script drops every page message without it.
2. **Results stay recoverable until confirmed.** With durable delivery, a cleared composer, an HTTP success or a new stream does not prove the result reached the conversation. Arena retains the batch as unconfirmed until the page consumes its marker. Check the conversation before choosing **Already received** or **Send saved result again**. Neither action runs the underlying command. **Run again** creates a new execution attempt and uses the current approval rules. If the browser reloads before saving a result, a compatible native host can offer the recorded outcome for review in its original workspace and conversation.
3. **A refused first connection heals.** `chrome.runtime.connect` is wrapped in a paced retry and the watchdog reconnects a missing port, instead of leaving the tab at "Not connected" until a manual reload.
4. **A closing `</dsx:result>` inside command output is escaped and restored**, so it cannot end the result block early.
5. **Live-verified selectors (2026-11-24, signed-in Chrome).** Agent Mode's `a[href="/agent"]` "New Chat" link is found; the model row reads Arena's own mode/model control instead of claiming "Arena Direct"; chat titles in the sidebar no longer show the hidden `<dsx:system>` block.
6. **Agent-first paths.** Chats open on `/agent` instead of Arena's landing root, and project links use the right surface's own href when it is in the sidebar.
7. **Cleaner Agent Mode stream parser.** The fork's `arena/stream.js` had `flushTools`, `pageTools.clear` and the tool-input/output branches pasted 14–16 times each. 295 duplicated lines are gone; behaviour is unchanged and covered by tests.
8. **Standalone identity.** Own key, own native host name, own Firefox id, and the upstream release/update polling is off by default so another project's releases cannot trigger a reload here.
9. **The helper subsystem is gone.** `<dsx:agent>`, its prompt section, the Agents menu, the background helper tabs, `lib/agent-pool.js`, `lib/agent-registry.js`, `lib/agent-view.js` and their messages were removed. Nothing opens a second tab or runs a task without the user watching it.
10. **A past chat cannot run its old commands.** Adoption is limited to a chat this page saw live (`liveSessions`), to a message whose end it saw (`liveMessageIds`), and to a DOM boundary drawn when the job's first live reply began (`liveBoundary`). A reply Arena recovered without the stream filter seeing it still runs; a chat opened from history does not.
11. **Repairs and titles stay where they belong.** Hiding the tab or changing chats bumps `recoveryEpoch`, so a nudge, correction or watchdog armed for the old reply cannot wake the agent on return; `cleanTitle` keeps `<dsx:result …>` markers and half tags such as `hey <` out of sidebar titles, tooltips and accessible names.
12. **One message cannot call tools forever.** `maxToolSteps` (default 20) counts *every* tool call from a user message — reads included — and `stopAfterTasks` ends the job when the model's own closing list says everything is done. A stopped call is answered with a clear "summarise and ask" result instead of a paused card. Only a real user message or a manual approval resets the budgets.
13. **Result markers never reach the page.** Hiding used to look only for prose rows, so a right-aligned user bubble showing `dsx-result:<id>+<id>…` stayed visible — even a nine-id batch after the run had stopped. The hide pass now covers message wrappers and user rows, and stranded marker text is swept from stored messages so a re-render cannot bring it back.
14. **A quiet stream does not permanently block a result.** Ten seconds without incoming bytes frees a pinned result for delivery; it does not mark it received. Both the hook and the content script reset their counters together. A stalled task list can request one continuation for the originating user turn.
15. **Direct chats are found without a message id.** `/c/` pages have no `[data-chat-message-id]` at all (measured: 0), so the harness used to see an empty transcript there. The selector now also matches prose that is a direct child of the raised message bubble — 50 of 50 on the live page, no nesting, no `not-prose` false positives — while `/agent` keeps its wrapper path.
16. **A raw tag is cut only after adoption has had it.** `scrubRenderedTags()` runs *after* `adoptRawTags` and cuts a complete `<dsx:…>` block only from rows adoption left behind (no `data-dsx-adopted`, no card, not hidden, not the composer, not a user turn). Running it before adoption was wrong on both surfaces: on Agent Mode every thinking row matches `MESSAGE_SELECTOR` so the old skip made the scrub a no-op (5 reasoning blocks stayed literal), and on a Direct battle the answer columns do *not* match, so their tags were cut before adoption could read them and the call was lost.
17. **The stale-script guard can actually read.** It hashes the five files a tab runs, but `web_accessible_resources` listed only `FEEDBACK.md`, so all five fetches were denied, the hash stayed `null` and the "reload this tab" state could never appear. The five files are listed now — the guard that catches a tab running old code finally works.

## Diagnosing

- `npm run verify` — manifest/registry/host wiring, bridge guards and script parsing.
- `npm run smoke-host` — sends a real `hello` frame to `host/host.js` and checks the answer, so a broken launcher is caught before the browser says "Not connected".
- `npm test` — the Arena-focused unit suite.
- In the page: the status pill says what is wrong (host down, page hook missing, stale script). In the service worker console, `chrome.storage.local.set({ agentTools: false })` turns the hidden prompt off on `/agent` if Arena's own sandbox tools keep winning; `autoRecover`, `autoNudge`, `resultGapMs` and `batchWindowMs` still work as upstream.
- Budgets: the composer's permission menu → **Tool-call limit** offers 20 / 50 / 100 / No limit and a **Stop when tasks complete** toggle; `/status` reports both. The same plain storage keys still work from the service worker console: `chrome.storage.local.set({ maxToolSteps: 0 })` removes the 20-call cap, and `{ stopAfterTasks: false }` lets a model keep calling tools after its task list is complete. A refused card can be retried by hand. Hidden result rows carry `data-dsx-result-marker` in the DOM inspector.
- Large file reads: `chrome.storage.local.set({ maxMessageChars: 60000 })` raises the 20,000-character result cap so a batch of `Get-Content -Raw` calls is not marked `truncated="true"` (which makes the model re-read the same files). Reading one file per shell call is cheaper. Bigger values mean bigger requests to the chat site.

## Known limits

- Arena's Agent Mode hands the model a sandbox with its own shell and file tools. The extension's prompt tells the model to use `<dsx:…>` tags for the user's real machine, and the parser corrects a call that names a `dsx_*` tool through Arena's list, but the model can still choose the sandbox. This is the site's tool list winning, not a transport failure.
- Attachments through Arena's own file input (`attachFiles()`) and history rewriting for replies stored as plain RSC HTML remain as upstream: limited / not wired.
- The bridge secret is safe against scripts on the page, which run after both content scripts. A different extension injecting a MAIN-world `document_start` listener before this one could observe the offer; that is outside this threat model.
- A full tool round trip on Arena with this extension id remains unverified.
- The agent's expanded **thinking** text is still not scanned for **calls**. A `<dsx:…>` block written as a plan in reasoning is cut from the display (1.2.2) and is still never adopted or run — only answer text is. What it is now is **reported**: Arena's `reasoning-delta` on Agent Mode, and the hidden row on both surfaces, tell the empty-reply repair where the call went, so it answers "that call was written in your thinking, write it in your reply" instead of the generic "your reply was empty" that a planning model simply repeated (measured 2026-12-07: two blank turns under "Thought for 2 seconds"). When no repair may be sent, a one-line notice says why the turn is blank. A reply whose only content became its task list is no longer a blank turn either: the words after a list or a plan are kept on the page (a command still holds its own narration back), a call's sentinel block is not counted as answer text, and the list reminder — now sent once per user turn, and reachable after the reminder budget is spent — is what the model gets instead of the generic "your reply was empty". Arena draws its own collapsed thinking block, which the extension does not manage (`ui.thinking: null`); this is about tags inside the reasoning stream, not about the `[sig]` prose in an answer.
- On a Direct **battle** chat the four answer rows live in the battle columns (`bg-surface-primary`, `basis-1/2`) and do not match `ui.messages.selector`, so adoption and result-hiding do not see them; live calls still work through the page hook's stream path. A selector for those columns needs its own live study.
- The 1.1.9 step budget's refusal note can produce a second, unsolicited follow-up ("Budget still exhausted…") about a minute later. The refusal itself works; why it re-turns is undiagnosed.
- The 1.2.0 quiet gate is proven by tests, not yet by a live reproduction: a normal tool round trip closes its stream, so `RESULT_QUIET_MS` only matters in the "review card without a stream close" case. That scenario still needs scripting.


## License

MIT. See [LICENSE](LICENSE).
