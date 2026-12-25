# Arena

The [Arena](https://arena.ai) text comparison page, the free one on the website. There is no API key and nothing to pay for.

This is unofficial and has nothing to do with Arena. It relies on the site's private web API and on the structure of its pages, so an Arena update can break it without warning. Check Arena's terms of use before you rely on it.

Developed and tested on Windows with Chrome 157: see [Installation](../installation.md) for the other browsers.

## Controls in the page

The extension's toolbar sits just above Arena's composer form.

- **Default workspace**, in the toolbar, is the working directory. Its menu lists the folders you used before; "Add workspace..." opens your system's folder dialog.
- The paperclip opens Arena's own file dialog, which accepts PNG, JPEG, WebP and PDF.
- The permission button (**Plan Mode**, **Read Only**, **Workspace Write**, **Full access**) opens a menu of presets. See [Permission modes](../permissions.md).
- The model row names the model the composer will send with, read from Arena's own model button and re-read whenever the page changes, so picking another model updates it. A comparison reads `a vs b`. The address is the fallback for the moment before the page has drawn the button.

### The context meter

Arena publishes no context window: the picker lists names only, and nothing in the page or in its requests carries a size. So the meter's ceiling comes from the model's family — gemini 1M, gpt 400K, claude 200K, deepseek 128K, qwen 128K, kimi and grok 256K, glm and mimo 128K — and a family it does not know answers 0, which the menu draws as the tokens used and no ceiling. The used count is Arena's own figure for the chat.

## How a reply arrives

Arena is a Next.js app and streams its answer as a React Server Components "flight" stream: newline-delimited rows of the form `<hexrowid>:<payload>`, where a model text chunk is a JSON string (`a0:"…"`) and the terminator is an object with `finishReason`. The extension wraps the page's `fetch`, reads the stream, strips any tool tag before the page renders it, and reports the tool call to the hook. `test/unit/arena-stream.test.js` replays a captured probe so the parser is derived from the real wire, not from a guess.

A message is sent as a `POST` to `/nextjs-api/stream/post-to-evaluation/<evaluation-id>` (or `/stream/create-evaluation` when the chat does not exist yet), with a `text/plain` body carrying the user message, the model id, the two message uuids, a reCAPTCHA v3 token and a `cx` id. The token and `cx` are read and replayed by the page itself; the extension does not touch them.

## Workspace access

Everything that makes `read`, `write`, `edit`, `glob`, `grep`, `shell`, `poll`, `kill`, `mcp`, `plan` and `todo` work lives in the shared `page-hook.js` and `host/tools.js`, not in the provider. The provider only has to strip the tag from the stream and report the call, which `providers/arena/stream.js` does. So the workspace is reachable from Arena exactly as it is from DeepSeek: the model writes a tag, the tag never reaches the page, the host runs it, and the result goes back through Arena's own composer.

## Files

Arena's composer has its own file input for images and PDFs. The provider does not drive it yet: `attachFiles()` returns `{ ok: false, reason: 'attach-files-not-yet-wired' }`, so `read` on a binary file is answered with the "could not be attached" note rather than a silent wait. Text files are unaffected — they are read by the host and returned inline.

## Projects

Arena has no projects feature. The sidebar lists chats by evaluation id, and the provider reports that id so a chat can be attributed to a project in the extension's own list, but nothing is drawn on Arena's sidebar.

## Agent Mode's lifecycle

Sending the prompt on `/agent` is the one part of this provider that depends on a model choosing to use tags while
the page is offering it tools of its own. It ships behind a setting so it can be withdrawn without a rebuild:

- `chrome.storage.local.agentTools` (default `true`). `false` leaves the message exactly as the page wrote it and
  only observes the reply — the behaviour this surface had before, and what every other surface still does when a
  page runs its own agent.
- The setting reaches the page through the config message (`content.js` → `page-hook.js` → `core.config`), so a
  change takes effect on the next page load.

If the tags never become reliable here, the way out is the ordinary one: flip the default to `false` (advisory), let
it sit a release, then remove what it guards — `EVENTS_PATH`/`eventsCall`/`rewriteEventStream` in `net.js`,
`createEventRewriter` in `stream.js`, the `onlyTools` option in `lib/protocol.js`, and `net.openComposer` with the
`openBlockedComposer` call in `page-hook.js`. Nothing else depends on them, and a direct chat does not touch any of
it.

## Fragile spots

- **Message scans stay inside stored chat rows.** The editor is also a ProseMirror element with a `prose` class. The scanner scopes history to `[data-chat-message-id]` and excludes the active editor, so a transient result marker cannot hide the composer that must send it.
- **Recovered tool ids are message-scoped.** Arena redraws the assistant's stored message after a tool round trip. The extension keys a recovered call by the stable message id and row position, so the executed-call guard can safely reject the same call on replay without confusing it with a new call in another chat.
- **Recovered calls close their own result batch.** A call read from stored history arrives after Arena's original event stream has ended, so the page hook reports the end of the recovered scan explicitly. Without that close event, a completed tool result waits forever for a `stream-end` that already happened.
- **Agent Mode is Arena's own agent, and it has its own tools.** `/agent` runs tasks in Arena's sandbox with its own
  file and command tools, and the page hands the model that tool list. The extension's prompt is injected there too,
  so the model is told about the `dsx` tags — and it usually ignores them. Measured on a live turn: asked to find
  the `.md` files in the workspace, the agent ran its own `bash` in `/home/user` and answered about that folder;
  asked a second time with "ignore the sandbox shell", it wrote the tag and the extension ran it on the real
  machine. A third turn spent its reasoning on whether the `<dsx:system>` block was a prompt injection and then
  refused. So the loop works on this surface when the model writes a tag, and the tools are not reliably reached
  when it does not. A workspace with no instruction files above it behaves the same way, so this is the site's own
  tool list winning, not the user's `AGENTS.md`.
- **A tag read as a tool entry fails, and used to fail silently.** A model given a tool list reads the tags as
  entries in it: it calls `dsx_shell` by name with `{}`, Arena has no such tool, and the page answers "The tool
  failed." Nothing ran and nothing was sent back, so the next turn made the same call — four in a row in the report.
  The stream names the call, so `createEventRewriter` reports `native-tool-miss` with the name and whether the tool
  was missing or the call failed; `content.js` answers once, with the tag that was wanted, through the same wait and
  per-chat budget as the sandbox correction. A call that ran in the sandbox is still `foreign-tool`, and a search
  that worked is still neither.
- **The events stream answers a read as well as a question.** The same `GET /api/chat/<id>/events` is how the page
  opens a stored chat, and it hands back the whole log, so the end of the last saved turn arrives like an answer that
  has just ended. `net.js` counts a subscription as live only once this page has sent something in that chat, and
  `createEventRewriter` reports the turns before that with `live: false`, so the content script leaves a chat that is
  only being read alone: no task-list reminder, no "carry on", no correction. A question asked in it turns the same
  subscription live for every turn of the answer.
  The replay also ends *while the new run is being written*, and that end is not the end of the run: it used to close
  the stream count the result sender waits on, and the sender then typed into a live run — which Arena answers with
  `{kind:"stop"}`, killing it. Measured live, the stop arrived ten seconds after the message, the time the replay
  took to reach the stored turn's end. The first such end on a subscription is now reported as not live and does not
  close the stream; the run that really finishes still closes it.
- **The agent answer is a second request.** `create-chat` only answers with the chat id; the reply arrives on
  `GET /api/chat/<id>/events` as `text/event-stream` `event: batch` frames, each record carrying an AI SDK event in a
  JSON string body. `text-delta` is model text and `finish` ends the reply. `providers/arena/net.js` wraps that GET
  as well as the POST, and `createEventRewriter` in `stream.js` reads it.
- **The agent composer is an editor, not a textarea.** On `/agent` there is no `textarea[name="message"]` and no
  `<form>`: the composer is a ProseMirror `div.tiptap[contenteditable]`, and its text is written through
  `document.execCommand`, which is what the editor listens for. The toolbar is placed against the composer's own box
  when there is no form to hang it on.
- **The composer can clear before its submit request runs.** The result sender keeps the payload queued for up to one
  second after the marker leaves the editor, giving the `/api/chat/<id>/input` rewrite time to replace it. An empty
  editor is not proof that the message went out: the user typing empties it just as well, so the marker is never typed
  a second time. If nothing submits it within twenty seconds, the claim is released and the result card offers
  "Send again" rather than a late submit sending an expired payload.
- **"Was this task successful?"** ends a finished task and leaves the composer in the page but inert. While local
  tool work or a result awaiting delivery is pending, the content script tells the page hook to watch for that card
  and press "Keep working" when it appears. After the result reaches Arena, the same panel is dismissed through its
  `Close review panel` button without submitting a Yes/No vote. The sender checks once more before typing a result,
  covering cards that arrive after the first check.
- **A re-render brings the tags back.** Arena stores the message as the model wrote it and draws it again after a tool round trip, which replaces what the stream filter rewrote. The extension fingerprints the complete tool markup inside the stored message, reads each stable call back once, and hides the text they were in; changed prose and row positions cannot create a new call id. It only adopts tags from a reply this page has seen — a chat opened from history runs nothing.
- **A run ends without closing its stream, so the result waits on the page instead.** Arena stops sending on the
  events subscription when a run reaches its review card and never closes it, which left the extension's stream
  counter at one. The result sender only types while no stream is open, so every result after that waited for an
  end that never came: measured live, thirteen minutes, released only when the site aborted the stream itself. The
  page's own answer is used instead — the Stop control is drawn for exactly as long as a run is live — so the
  counter is cleared when the site says the run is over, and nothing is typed into a page that says it is working.
  A message submitted during a run interrupts it, and the result then lands in a chat that has already ended.
- **The send button is the stop button.** Arena's own strings give one control both jobs — `send: "Send message"`,
  `stop: "Stop generation"` — so `button[aria-label="Send message"]` is absent exactly while a run is live, and the
  control in its place interrupts the run. Anything that submits then stops the work it meant to continue, and the
  result lands in a chat that has already ended. The provider therefore names its own send button, and the shared
  fallback that clicks the last button in the composer is never used where a name exists. A `{kind:"stop"}` body is
  built by the page and only enriched with `targetInputId` by its own fetch wrapper, so seeing one in the network
  log means the page was told to interrupt, not that a request went wrong.
- **The preference card.** Every reply ends with a card asking which response was better, in Direct mode as well as a comparison. While it is up the chat is waiting for a person: no stream end, no next request. The provider settles it — `Skip` where the card offers it, otherwise the first answer — so a tool loop carries on. It is matched by its button label, because Arena gives those buttons no stable attribute.
- **A reply is stored, not streamed.** Arena renders the conversation from its own copy, so after a reload any `<dsx:…>` tag the model wrote appears as plain text in the transcript and its card is not rebuilt. `rewriteHistory` is still a stub: the history arrives inside the page's RSC document rather than through a request the hook can wrap. The hidden prompt is the exception — `content.js` trims it out of the user message (`userSelector`) on every pass, so it does not stay on screen.
- **Long strings are cut across rows.** A tag that the cut runs through is joined back by `stream.js` the way the page joins it (the following row's opening quote is a delimiter, not text). Without that, `kill` and `poll` with a long id reached the page as text and never ran.
- The flight stream's row format, and the two stream endpoints (`create-evaluation` with no id in the path, `post-to-evaluation/<id>` with one). A change breaks the tag filter and the tool cards.
- The `model_a` / `model_b` query parameters. A rename breaks the model row.
- The composer is `textarea[name="message"]` on a comparison and `div.tiptap[contenteditable="true"]` on Agent Mode; send is `button[aria-label="Send message"]` on both. A redesign can hide the toolbar. Arena keeps two other textareas (a reCAPTCHA box and a one-character trap), so the provider marks the real composer with `data-dsx-composer` and the page hook sends through that one.
- Arena checks a reCAPTCHA v3 token on every send. The page produces it; if Arena starts refusing sends from the composer, look there first.

## Tests

`test/unit/arena-stream.test.js` replays `test/fixtures/arena-stream.sample` (a real probe of the `"pong"` reply). `test/unit/arena-net.test.js` runs the fetch wrapper against a mocked response and asserts the rewrite, the first-token event, that an unrelated request passes through, and which reply-ends are live.
`test/unit/arena-events-live.test.js` holds the line between a stored turn and a reply in `createEventRewriter`. `test/unit/providers.test.js` checks the manifest and registry wiring for every site, Arena included. `test/unit/arena-native-miss.test.js` replays a turn that called one of our tools through the page's list, and `test/unit/content-native-miss.test.js` checks the correction it earns.

## Arena Harness build (measured 2026-11-24)

This standalone build was checked against a signed-in Chrome on `/agent` and `/c/<id>`. The page still draws:

- Agent Mode's composer as `div.tiptap[contenteditable]`, with `button[aria-label="Send message"]` appearing once there is text.
- `button[aria-label="Mode"][role="combobox"]` reading `Agent` (or `Chat` on a Direct chat).
- A Direct chat's `button[aria-label="Model"]` reading the real model, e.g. `gemini-4-argon-high`. On Agent Mode that control has no `aria-label`, reads `Model` and shows "Coming soon": **no model name is published**.
- `a[href="/agent"]` for "New Chat" on `/agent`, `a[href="/text/direct"]` on a Direct chat, and `/agent/<uuid>` / `/c/<uuid>` links in the sidebar.

Three upstream gaps were confirmed live and fixed here: `findNewChatButton` missed the Agent Mode link, `modelName` fell back to "Arena Direct" on a surface that has no named model, and chat titles in the sidebar carried the hidden `<dsx:system>` block. See [CHANGES](../CHANGES.md) for the rest, including the trusted bridge that closes the forged tool-call path.
