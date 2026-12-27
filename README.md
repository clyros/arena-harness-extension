<p>
  <img src="docs/assets/readme-hero.png" alt="Arena Harness and Storm Folio inside the Arena Agent Mode composer" width="820">
</p>

# Arena Harness

**Local files, shell commands, and MCP tools inside Arena chats.**

[![tests](https://github.com/clyros/arena-harness-extension/actions/workflows/ci.yml/badge.svg)](https://github.com/clyros/arena-harness-extension/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-84d5a0?style=flat-square&labelColor=07140d)](LICENSE) [![Chrome + Firefox](https://img.shields.io/badge/browser-Chrome%20%2B%20Firefox-e5b76d?style=flat-square&labelColor=07140d)](#install) [![Tests](https://img.shields.io/badge/tests-1125%20pass-84d5a0?style=flat-square&labelColor=07140d)](#development) [![Version](https://img.shields.io/badge/version-1.3.3-e5b76d?style=flat-square&labelColor=07140d)](https://github.com/clyros/arena-harness-extension/releases)

Arena Harness is a browser extension for working on a local project from an Arena chat. Search and edit files, run commands, and track background jobs without an Arena API key. It pairs a Chromium or Firefox extension with a small Node.js native host, keeps approvals inside the chat, and includes an optional painted workspace appearance called Storm Folio.

Arena Harness is unofficial and unaffiliated with Arena. It depends on Arena's private web API and page structure, so site changes can break it. Check Arena's terms of use before relying on it.

## What it does

1. **Choose a workspace** above the chat box. Start with **Read Only** and try asking "Read this project's README and summarize the setup steps."
2. **Review tool calls** on cards in the chat. Your [permission preset](#permissions-and-approvals) determines which calls run automatically, ask for approval or get blocked.
3. **Continue in Arena.** The browser sends allowed calls to the **native host**, a Node.js program that runs local tools. The extension returns the results to the model through Arena's composer.

**MCP is optional.** The host makes tools from your [Model Context Protocol servers](docs/features/mcp-servers.md) available in chat. It reads `~/.dsx/mcp.json`, `~/.claude.json` and `~/.codex/config.toml` by default. Type `/status` to see server names, tool counts and errors.

> **Choose a folder you trust.** Local commands run with your user permissions. Tool results, including file contents and command output, go to Arena and may contain secrets.

## Install

### Prerequisites

- **Node.js 18+** for the native host and **Git** for the clone command below. The extension has no npm dependencies to install.
- **A Chromium-based desktop browser or Firefox 140+** with access to [Arena.ai](https://arena.ai).
- **Windows, macOS or Linux** for host registration.

The [documented browser test](docs/providers/arena.md) used **Chrome on Windows**. The [CI workflow](.github/workflows/ci.yml) runs automated checks on Windows and Ubuntu with Node.js 20 and 22.

### 1. Register the native host

Use a regular terminal on Windows. A terminal inside a packaged desktop app can write to a private registry that your browser cannot see.

```bash
git clone https://github.com/clyros/arena-harness-extension.git
cd arena-harness-extension
node host/install.js
```

Keep this folder in place. The launcher stores absolute paths to Node.js and `host/host.js`. The installer registers the host for every browser it lists on your platform by default. To narrow the list, use `node host/install.js --browsers brave,chrome` instead.

### 2. Load the extension

- **Chromium.** Open `chrome://extensions`, `brave://extensions` or `edge://extensions`. Enable **Developer mode**, click **Load unpacked** and select `extension/`. Restart the browser.
- **Firefox.** Run `node installer/build-firefox.js` to build a package with Firefox's background scripts. Extract the unsigned Firefox ZIP in `dist/<version>/`. Open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on** and select the extracted `manifest.json`.

### 3. Check the connection

Open [Arena Agent Mode](https://arena.ai/agent) and look for **Shell · Connected** at the top right. Use **Add workspace...** above the composer to select a project folder for this chat.

## Permissions and approvals

Open the permission menu above the composer. For **Workspace Write** or **Full access**, first connect the host, open an existing chat or send your first message, then choose a folder for that chat.

| Preset | What the model can do |
|---|---|
| **Read Only**, default | Read and search workspace files automatically. Sensitive files, paths outside the workspace, writes, edits, shell commands and MCP calls require approval. |
| **Plan Mode** | Read and search as in Read Only. Shell commands ask first. Writes, edits and MCP calls are blocked while you review the plan. |
| **Workspace Write** | Also write and edit ordinary files inside the workspace automatically. Sensitive files, outside paths, shell commands and MCP calls still ask first. |
| **Full access** | Run tools without routine approval, including shell commands that can reach beyond the workspace. |

Check the command, file diff or MCP arguments on the card. Choose **Run** or **Allow** to approve that request once in the current workspace, or **Reject** to decline it.

When offered, **Always allow in this chat** can skip later prompts for other tools too. Reloading the page, switching chats or changing workspaces clears that permission.

By default, one message allows 20 tool calls, including reads. **Stop when tasks complete** blocks further calls once the model marks its task list complete. See [permission modes](docs/permissions.md) and read the [security notes](docs/security.md) before enabling Full access.

## Appearance

Arena Harness includes an optional painted workspace called **Storm Folio**. It adds a public-domain storm painting, deep olive surfaces, warm ivory type, and quieter controls to Arena.

Open the extension's appearance settings to switch between **Storm Folio** and **Original site appearance**. Toggle **Interactive lighting** for pointer effects, or select **Quiet motion** for a still background. Choose **Apply appearance** to save. System reduced-motion settings also keep the background still.

## Troubleshooting

| Status | What to do |
|---|---|
| **Not connected** | Run `node host/install.js` from this project, check that your browser was included and restart the browser. `npm run smoke-host` tests the host directly, independently of browser registration. |
| **Reload page** | Reload the Arena tab so the page hook and extension reconnect. |
| **Host outdated** | Register the host from the same version as the extension and restart the browser. |
| **Slow background animation** | Open the extension's appearance settings. Leave **Interactive lighting** off to avoid WebGL, or select **Quiet motion** for a still background. Choose **Apply appearance** to save. |

## Update or uninstall

- **Update.** Pull the latest changes with `git pull --ff-only` or replace the source files. Rerun `node host/install.js` if the folder or Node.js path changed. Reload the unpacked Chromium extension or rebuild and reload the Firefox add-on, then refresh Arena.
- **Uninstall.** Remove the extension in your browser and run `node host/install.js --uninstall` from the project root to remove the host registration. Do this before deleting the project folder.

## Extension and host IDs

| Component | Value |
|---|---|
| Name | Arena Harness |
| Version | `1.3.3` |
| Firefox ID | `arena-harness@local` |
| Chromium ID | `liojabmcfljghbjbocnkjjflokkmhbnn` |
| Native host | `com.arena.harness.host` |

This build has its own key, native-host name and Firefox ID, so it can sit beside the upstream extension without either taking over the other's registration. The host must be registered from this tree even if another harness is already installed.

## Development

| Command | Purpose |
|---|---|
| `npm run verify` | manifest, registry, host wiring and bridge guards |
| `npm run smoke-host` | one real native-messaging frame to `host/host.js` |
| `npm test` | Arena-focused unit suite |
| `npm run release -- --setup` | full gate, Firefox and Chromium packages, Windows setup, `SHA256SUMS` |

Adjust **Tool-call limit** and **Stop when tasks complete** in the permission menu. Check both with `/status`.

In the Chromium service worker console, `chrome.storage.local.set({ agentTools: false })` turns off the hidden prompt on `/agent`. For large reads, `chrome.storage.local.set({ maxMessageChars: 60000 })` raises the default 20,000-character result limit.

### How the extension handles tool calls

The extension reads the RSC "flight" stream in Direct chats and the `/api/chat/<id>/events` SSE batches in Agent Mode. It strips tool tags before rendering. A result stays unconfirmed until Arena consumes its marker, so you can resend a saved result without running the tool again.

The page hook and content script exchange a random secret over a `MessageChannel` at `document_start`. The extension drops messages that lack the secret.

## Limits

- Arena's Agent Mode gives the model its own sandbox tools. The prompt asks for `<dsx:…>` tags for your machine, but the model can still choose the sandbox even when the native host is connected.
- Attachments through Arena's own file input and history rewriting for plain RSC replies remain limited.
- The bridge secret protects against page scripts. A different extension injecting a MAIN-world `document_start` listener before this one is outside this threat model.

## Further reading

[Installation](docs/installation.md) · [Usage](docs/usage.md) · [Task list](docs/features/task-list.md) · [Side terminal](docs/features/side-terminal.md) · [Slash commands](docs/features/slash-commands.md) · [Projects](docs/features/projects.md) · [Architecture](docs/architecture.md) · [Arena provider](docs/providers/arena.md) · [Changes](docs/CHANGES.md)

---

MIT © 2026 [Clyros](https://github.com/clyros) and Arena Harness contributors. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
