# Architecture

```
page-hook.js (page world)  <->  content.js + cards.js (isolated world)  <->  background.js  <->  host/host.js  <->  shell
```

The page hook and the content script are the two halves that run on the chat page, in two separate JavaScript worlds. What they do not share, they pass as messages. Which part of them depends on the chat site is kept in a [provider](#providers).

## Files

| File | Role |
| --- | --- |
| `extension/lib/protocol.js` | The hidden prompt, the tool syntax and the format of result messages |
| `extension/lib/tool-scanner.js` | Finds the tool tags in what the model writes and takes them out. Shared by every provider |
| `extension/lib/chat-stats.js` | The figures of the stats line under the composer: turns, steps, time, speed and tokens |
| `extension/lib/chip-hider.js` | Keeps the thumbnail of a file the model read out of the composer |
| `extension/lib/todo.js` | Reads the model's task list and says how far it is |
| `extension/lib/projects.js` | Ties each chat to its folder and groups the chats into projects |
| `extension/page-hook.js` | The part of the page hook that does not depend on the site: the hidden prompt that goes out with a message, the queue of results, and sending them through the page's own composer |
| `extension/content.js` | Approval decisions, the life of each command, and changes to the page |
| `extension/cards.js` | Draws the tool cards |
| `extension/terminal.js` | The side terminal panel |
| `extension/lib/terminal-core.js` | What a lone `cd` means, the prompt and the history of the side terminal |
| `extension/page-controls.js` | The status pill, the composer buttons, tooltips and the mode animation |
| `extension/menus.js` | The workspace, permission and model menus |
| `extension/sidebar-projects.js` | The projects section in the site's sidebar |
| `extension/think-collapse.js` | Keeps the thinking blocks collapsed, on a site that has blocks to fold |
| `extension/think-tokens.js` | Shows the reasoning token count in each thinking block, on the same sites |
| `extension/background.js` | Connects tabs to the native host |
| `extension/providers/` | One folder per chat site, and the registry. See [Providers](#providers) |
| `host/host.js` | Runs commands and tools, streams output, enforces timeouts and kills |
| `host/tools.js` | The `read`, `write`, `edit`, `glob` and `grep` tools, and the check that decides a file is attached rather than printed |
| `host/instructions.js` | Finds the `AGENTS.md` and `CLAUDE.md` files for the working folder |
| `host/mcp-config.js` | Reads the MCP servers set up for Claude Code (`~/.claude.json`), Codex (`~/.codex/config.toml`) and `~/.dsx/mcp.json` |
| `host/mcp.js` | The MCP client: starts the servers (stdio or streamable HTTP), lists their tools and calls them |
| `host/toml.js` | A small TOML reader for Codex's config |
| `host/pick-folder.ps1` | The folder dialog on Windows |
| `host/install.js` | Registers and removes the native host when installing from source |
| `installer/` | The Windows setup, the Firefox package, and the build and release scripts |

## Providers

A provider is a chat site. Everything the extension does, from the tool cards to the permission modes, is the same on every site. What differs is how the extension reads and writes the page, and that lives in `extension/providers/`, one folder per site:

```
extension/providers/
  registry.js            the site and where its provider plugs in
  arena/
    net.js               page world: requests, both stream formats, history
    stream.js            Arena's flight rows and Agent Mode SSE batches
    ui.js                extension world: composer, sidebar, model row, messages
    page.css             what only Arena's page needs
```

**The registry.** `registry.js` lists the sites: their host, their origin, where a chat lives (`/a/chat/s/{id}` or `/c/{id}`), the name the model is told it has and the name of its model. The ui half registers in its entry with `define(id, { ui })`, and the net half publishes itself as `DsxProviderNet`. The background script reads the list to know which origins to trust.

**The net half** runs in the page's world, from `page-hook.js`, which gives it a `core` and gets back what it needs. It does not use the registry, because Chrome injects a file once per extension and the registry is already loaded in the extension's world:

| The core gives | The net half does |
| --- | --- |
| `rewritePrompt(request, text, { first })`: the text that really goes out, with the hidden prompt or the result the model waits for | Finds the user's message in the site's own request and replaces its text |
| `streamStarted`, `streamEnded` and `emit(event)` | Rewrites the answer as a stream and reports each tool call, the tokens and the end of the reply |
| `makeTransfer(files)`, `findComposer()` | Attaches the files the model read, the way the site expects them |
| `post(message)` | Reports the history, the context limit and the result of deleting chats |

It returns `attachFiles(files)`, `deleteChats(id, ids)` and, when Enter does not send, `findSendButton()`.

**The ui half** runs in the extension's world. It gives the shared code an object to ask:

| Property | What it answers |
| --- | --- |
| `composer.mount(parts, state)`, `composer.sync(state)`, `composer.openFileDialog()` | Where the permission and model buttons, the workspace row, the task list and the stats line go in the site's composer, and how the site's own toggles are kept in step |
| `sidebar` | Which element is a chat in the sidebar, its id, where the projects section goes, and the "New chat" button |
| `messages` | How a code block that holds a tool call is recognised and replaced by a card, and which messages carry results and are hidden |
| `thinking` | What the site's thinking blocks look like, or `null` when there is nothing to fold |
| `retry` | How long to wait after the site refuses a message, by the reason it gives |
| `modelName()` | The name of the model in use |

**What a site's `page.css` is for.** The extension draws its own controls with colour tokens. Arena's page does not define them, so `providers/arena/page.css` does it for its palette.

**The two worlds.** The manifest loads, for each site, the net half and `page-hook.js` in the page's world, and the registry, the ui half and the rest of the content script in the extension's world, so a site only ever gets its own files. A test checks that no file is named in both worlds.

## Tool syntax

The model writes `<dsx:shell timeout="30">command</dsx:shell>`, with optional `cwd` and `shell` attributes. Each command is a new process with no stdin, so a `cd` does not carry over to the next one. If the model leaves out the timeout it falls back to 120 seconds, and the maximum is 600.

A reply can hold several tool tags. They run one at a time, in the order the model wrote them, so a batch that touches the same files behaves predictably. All the results go back in one message, and the 20,000-character budget is shared between them, keeping the start and the end of each.

`<dsx:mcp server="..." tool="...">` calls a tool of an MCP server. See [MCP servers](features/mcp-servers.md).

`<dsx:shell background="true">` starts something that keeps running, such as a dev server, and answers at once with a job id like `job-1`. `<dsx:poll id="job-1" wait="30">` returns what the job printed since the last poll, waiting up to 60 seconds for something new, and says whether it is still running. `<dsx:kill id="job-1">` stops it. Background jobs have no timeout, keep their last 512 KB of output, and stop when the browser closes the connection. The Stop button on a running card ends the job too.

## When a step of a long job is lost

The loop is: the model writes a call, the call runs, its result goes back to the model as the next message. If one link is lost, nobody sends anything and the model waits until the user writes "continue". The chat repairs two of these by itself (`lib/recovery.js` decides, `content.js` sends).

- **A call cut off before its closing tag.** The model is told to write the whole call again. Not done when the page reports that the reply was stopped, when the user clicked or pressed Escape while the reply was coming in, or when another reply has started. At most 3 in a row; a call that arrives whole starts the count again.
- **A result the site refused** (`rate_limit_reached`, `parallel_chat_limit`). The same result is sent again after the wait the provider names (`ui.retry.byReason`), a bit longer each time, up to 4 times. It is not sent again if the user wrote something in the meantime.
- **A refusal about what the message says** (a policy validation banner, `content_filter`, a moderation stop) is not a limit: the same text is refused however long it waits. It is reported once and never resent, so a long job does not spend four more messages proving it. `isTerminalRefusal` asks the same question and gives up at once.
- **An account the site has stopped serving.** When the site draws its own banner saying the account is suspended for breaking its policies, nothing goes out at all: results already queued, a held turn and a nudge all wait. The banner is read from the provider's `ui.alerts` selector and matched on its text, so an ordinary warning is not mistaken for it. When the banner goes, the queue is pumped again and the held turn is sent.
- **A reply with no tag while the task list has open tasks** gets a reminder of the open tasks, sent as the result of a `todo` call. See [Task list](features/task-list.md).
- **Results from one assistant turn are grouped for up to 1.2 seconds** (`batchWindowMs`) before delivery. Separate result messages are paced at least 4.5 seconds apart (`resultGapMs`), so a long job does not send faster than a site accepts. A reply that takes longer than the gap is not slowed down.

All of this can be changed in the extension's service worker console: `chrome.storage.local.set({ autoRecover: false })` turns the first two repairs off, `chrome.storage.local.set({ autoNudge: false })` turns the reminder off, `chrome.storage.local.set({ batchWindowMs: 1200 })` sets the batching window, and `chrome.storage.local.set({ resultGapMs: 0 })` turns the pacing off.
