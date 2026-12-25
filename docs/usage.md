# Usage

## What the extension does

The extension adds a hidden prompt to your messages that teaches the model six tools: `read`, `write`, `edit`, `glob`, `grep` and `shell`. On top of those it adds:

- the tools of your MCP servers: [MCP servers](features/mcp-servers.md)
- a mode that makes the model show a plan before it changes anything: [Plan mode](features/plan-mode.md)
- a task list that stays above the composer: [Task list](features/task-list.md)

`read` also works on images, PDFs and Office documents: see [Images, PDFs and documents](features/attachments.md).

When the model uses a tool, the extension takes the call out of the response before the page draws it, shows a card in its place, and runs the call through a small native program on your machine. The result goes back to the model as a hidden message.

The hidden prompt is added to outgoing requests and removed from the history again, so it never shows up in the chat. The chat site's own features, such as web search and thinking, keep working.

## Where the controls are

All controls sit in the composer of the chat page. The extension has no toolbar popup. To turn it off, disable the extension in the browser.

The exact layout depends on the site, so it is described on each [provider](providers/README.md)'s page: [DeepSeek](providers/deepseek.md#controls-in-the-page), [Qwen](providers/qwen.md#controls-in-the-page) and [Claude](providers/claude.md#controls-in-the-page).

What every provider has in common:

- A **workspace**, the working directory. Its menu lists the folders you used before, and "Add workspace..." opens your system's folder dialog.
- A **permission preset**: Plan Mode, Read Only, Workspace Write or Full access. See [Permission modes](permissions.md).
- A **status pill** at the top right that reads `Shell · Connected` when the native host is running.
- The [`/` menu](features/slash-commands.md) in the composer.

## Budgets on a job

One user message can start many tool calls. Three independent limits stop a loop, and the composer's permission menu holds all three:

- **Tool-call limit** (default 20) counts *every* call from one message, reads included. **Tool-call limit** offers 20, 50, 100 or No limit.
- **Stop when tasks complete** (default on) refuses later calls once the model marks every task in its own list done. The toggle is in the same submenu.
- **Pause after** (default 25 changes) asks for approval after that many *changes* in a row. "No limit" here does **not** turn off the tool-call limit.

`/status` prints all three. Only a new message from you, a manual approval, or switching chats resets the counters — a tool result never does. A refused card can be retried by hand.

They are plain `chrome.storage.local` keys (`maxToolSteps`, `stopAfterTasks`, `maxAutoTurns`), so they can also be set from the extension's service worker console, for example `chrome.storage.local.set({ maxToolSteps: 0 })`.

## Commands and timeouts

The model writes `<dsx:shell timeout="30">command</dsx:shell>`. The model chooses the timeout of each command, up to 600 seconds. Each command is a new process with no stdin, so a `cd` does not carry over to the next one.

## Read next

- [Permission modes](permissions.md) and [Security](security.md) before you turn on Full access.
- [Instruction files](features/instruction-files.md) to give the model standing instructions.
