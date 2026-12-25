<p align="center">
  <img src="docs/assets/logo.svg" width="96" alt="Arena Harness">
</p>

<h1 align="center">Arena Harness</h1>

<p align="center">
  <sub>ARENA.AI&nbsp;&nbsp;·&nbsp;&nbsp;AGENT MODE&nbsp;&nbsp;·&nbsp;&nbsp;DIRECT CHATS</sub><br><br>
  <strong>Your tools, inside Arena.</strong><br>
  <sub>Files · Shell · MCP — on your machine, not in a sandbox.</sub>
</p>

---

`v1.3.1` &nbsp;·&nbsp; Firefox + Chromium &nbsp;·&nbsp; MIT &nbsp;·&nbsp; Node.js 18+ for the native host

Arena Harness is a browser extension for [Arena.ai](https://arena.ai). It gives the chat you already use access to your local files, shell and MCP servers through a small native host — no API key, no separate app. Approvals, diffs, tasks and status live in Arena's own page.

Unofficial and unaffiliated with Arena. It relies on Arena's private web API and page structure, so a site update can break it. Check Arena's terms of use before relying on it.

---

## 01 — Install

```bash
git clone https://github.com/clyros/arena-harness-extension.git
cd arena-harness-extension

node host/install.js   # register the native host for this extension ID
npm run verify         # structural checks
npm run smoke-host     # one real native-messaging frame
npm test               # unit suite
```

Then load the `extension/` folder in your browser:

- **Chromium:** `chrome://extensions` → Developer mode → **Load unpacked**
- **Firefox:** `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on** → `extension/manifest.json`

Restart the browser and open https://arena.ai/agent.
The pill at the top right should read **Shell · Connected**.

A ready-built unsigned package is attached to each [GitHub Release](https://github.com/clyros/arena-harness-extension/releases).

`host/install.js` writes a launcher pointing at this tree's `host/host.js`. Re-run it if you move the folder or change your Node installation. It registers all Chromium browsers and Firefox by default; pass `--browsers brave,chrome` to narrow that. `--uninstall` removes it.

---

## 02 — What it does

- **Files** — `read`, `write`, `edit`, `glob`, `grep`
- **Shell** — commands, background jobs, `poll`, `kill`
- **MCP** — local MCP servers and their tools
- **Plan & tasks** — plan mode, a task list above the composer, attachments and instruction files
- **Approvals** — cards with diffs; presets: Plan · Read Only · Workspace Write · Full access
- **Interface** — side terminal, slash commands, context meter, chat export, projects

Arena's two wire formats are handled — the RSC “flight” stream on Direct chats and the Agent Mode `/api/chat/<id>/events` SSE batches. Tags are stripped before the page renders them; results return through Arena's own composer.

---

## 03 — Safety

- **Forged tool calls are refused.** The page hook and content script agree on a random secret over a `MessageChannel` at `document_start`; messages from page scripts without it are dropped.
- **Exact-payload approvals.** A card approves one command, in one workspace, once.
- **Budgets.** `maxToolSteps` defaults to 20 per user message — reads included — and `stopAfterTasks` ends a job when its task list is complete.
- **Recoverable delivery.** A result stays unconfirmed until Arena consumes its marker; saved results can be resent or rerun deliberately.

Read [docs/security.md](docs/security.md) before allowing commands without asking.

---

## 04 — Identity

| | |
|---|---|
| Name | Arena Harness |
| Version | `1.3.1` |
| Firefox ID | `arena-harness@local` |
| Chromium ID | `liojabmcfljghbjbocnkjjflokkmhbnn` |
| Native host | `com.arena.harness.host` |

This build has its own key, native-host name and Firefox ID, so it can sit beside the upstream extension without either taking over the other's registration. The host must be registered from this tree even if another harness is already installed.

---

## 05 — Develop

| Command | Purpose |
|---|---|
| `npm run verify` | manifest, registry, host wiring and bridge guards |
| `npm run smoke-host` | one real native-messaging frame to `host/host.js` |
| `npm test` | Arena-focused unit suite |
| `npm run release -- --setup` | full gate, Firefox/Chromium packages, Windows setup, `SHA256SUMS` |

Budgets and toggles are in the composer's permission menu (**Tool-call limit**, **Stop when tasks complete**); `/status` reports both. In the service-worker console, `chrome.storage.local.set({ agentTools: false })` turns the hidden prompt off on `/agent`, and `chrome.storage.local.set({ maxMessageChars: 60000 })` raises the 20,000-character result cap for large reads.

Further reading: [architecture](docs/architecture.md) · [installation](docs/installation.md) · [usage](docs/usage.md) · [permissions](docs/permissions.md) · [Arena provider](docs/providers/arena.md) · [changes](docs/CHANGES.md)

---

## 06 — Limits

- Arena's Agent Mode gives the model its own sandbox tools. The prompt asks for `<dsx:…>` tags for your machine, but the model can still choose the sandbox — that is the site's tool list winning, not a transport failure.
- Attachments through Arena's own file input and history rewriting for plain RSC replies remain limited.
- The bridge secret protects against page scripts. A different extension injecting a MAIN-world `document_start` listener before this one is outside this threat model.

---

<p align="center">
  <sub>MIT · © 2026 Clyros (github.com/clyros) and Arena Harness contributors · See <a href="LICENSE">LICENSE</a> and <a href="NOTICE">NOTICE</a></sub>
</p>
