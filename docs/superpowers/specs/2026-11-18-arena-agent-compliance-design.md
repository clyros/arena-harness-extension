# Arena Agent Mode: never leave the user re-asking

2026-11-18 · short design · small change

## Why

On Arena's Agent Mode (`/agent/<id>`) the model is given the page's own tool list and often runs commands in Arena's
sandbox instead of writing a `dsx` tag. The cost to the user is not a wrong answer so much as having to ask again.
Their bar, in their words: "I would like it never do that."

That bar cannot be met by persuasion alone. It can be met by making the extension correct itself inside the turn the
miss happened in.

## Goals

1. A turn in which Arena's own tools ran and no tag was written is corrected without the user typing anything.
2. The first attempt misses less often, so the correction is needed rarely.
3. A tab running an older copy of the content script says so, instead of failing quietly.
4. Injecting the block does not leave the user's chat title full of it.

## Non-goals

- Making the model never reach for its own tools. That is the page's system prompt and tool list, not ours.
- Any change to a direct chat (`/c/<id>`), which has no sandbox and no such contest.
- Changing the `agentTools` default. It stays on; the setting remains the way out.

## Added after a live failure (2026-11-18)

A real turn on a long-open tab showed the model writing three correct `<dsx:shell>` tags that were never run: that
tab was running a content script from before the event-stream rewriter existed, so the tags arrived as text. Two
things had to be added.

**A stale tab fails quietly.** The pill already says "Reload page" when the extension has gone away, but a stale
script whose port reconnected to the new worker reports `Connected` — which is what that tab showed while running
the old code. Detecting staleness needs a signal that survives a reconnect: the cheapest is to compare a hash of the
script the tab loaded against the file on disk (the background can read and hash `content.js`; the tab can hash the
same URL at load and send its own). A build stamp written by the release script is the alternative, but it does not
help the development loop this work happens in. The chosen mechanism goes in the plan; the requirement is only that
a stale tab says so, plainly, wherever the pill already speaks.

**The chat title carries the block.** Arena titles a chat from its first message, and the block rides on that
message, so the header reads `Review project extension <dsx:system> You are Arena…`. No rename affordance was found
on the page, so the fix has to be in what we send. The cheapest experiment, before committing to anything: send the
block as a second `message.parts` entry rather than appended to the user's text, and see whether Arena titles the
chat from the first part alone. If it does, that is the fix; if it does not, the fallback is to leave the first
message of a new chat alone and let the correction nudge introduce the tools on the turn after — worse for the first
turn, but honest, and it keeps the title clean.

## Constraints (measured, not assumed)

- Arena executes its own tool calls server-side. Across a whole turn the page makes one POST (create the chat) and
  then only GETs; tool output never passes through the browser. So the extension cannot answer those calls, and the
  tags are the only way in.
- The reply stream does name them. A turn that ran the sandbox carried `tool-input-start` and `tool-input-available`
  records alongside `start` / `text-delta` / `finish` (captured 2026-11-18, `probe/shots/agent-tool-sse.txt`). That
  is the detection signal, and it needs no DOM scraping.
- The machinery for a hidden follow-up already exists: `lib/recovery.js` sends one "carry on" message when a reply
  holds neither a call nor an answer, with a cap and a reset.
- Arena rate-limits: a run of turns in quick succession earns a reCAPTCHA gate. A correction that fires on every
  turn would hit that wall sooner.

## Approaches

**A. Correct inside the turn.** Notice that the page's tools ran and no tag was written, then send one short hidden
follow-up: that ran on Arena's side and cannot see the user's machine, use the tag. Chosen: it is the only thing
that can make "never re-ask" true, and the sender it needs already exists.

**B. Tighten the note.** Drop the sentence on that surface which says the tags "add to everything you can normally
do" — that is the invitation to use both — say plainly that a shell there is another machine, and add one worked
example. Chosen as a companion: it lowers how often A has to fire, and costs one edit.

**C. Offer the tools only when asked.** A switch that adds the instruction per message. Rejected: that is the
re-asking the user ruled out.

**D. Intercept Arena's tool call and answer it from the host.** Rejected as impossible: the call is resolved
server-side and the browser only sees the event.

## How it works

- `providers/arena/stream.js` — a `tool-input-start` or `tool-input-available` record reports
  `{ type: 'foreign-tool', name }` through the existing `onEvent`.
- `providers/arena/net.js` — forwards it with `core.emit`, so it arrives in the isolated world like every other
  event. Nothing is rewritten; the page keeps its own tool UI.
- `content.js` — marks the current turn as having used the page's tools, and clears the mark when a `dsx` call
  lands. At `reply-end`, if the mark is still set, it sends one hidden follow-up through the sender that already
  carries tool results. One per turn, and a cap per chat so a model that will not comply cannot loop.
- `lib/protocol.js` — the follow-up text, and the tightened note behind the existing `onlyTools` option.

The follow-up is a normal message, so it goes through `rewritePrompt` like any other and carries the reminder. It is
not a tool result and must not be queued as one.

For the two items added later:

- `background.js` — answers a new port message with a hash of `content.js` as it sits on disk.
- `content.js` — hashes the same file at load, and on every reconnect compares. A mismatch means the tab is running
  older code: `renderControls` is told, and the pill says so where it already says "Reload page".
- `providers/arena/net.js` — the block goes out as a second `message.parts` entry when the experiment says Arena
  titles from the first part alone; otherwise the first message of a new chat is left un-injected.

## Your call, left to the builder

- The exact wording of the follow-up: whether it names the tool the user asked for, or stays general.
- Whether the per-chat cap is two or three.
- Whether the model's own tool rows in the transcript are left as they are (decided: yes, they are the page's).
- Which staleness signal to ship: the hash comparison above, or a build stamp written at release. The hash costs one
  local read per page load and works in this development loop; the stamp is tidier but would not have caught the
  failure that prompted this.

## Known cosmetic issue, not in scope unless you say so

During a turn, the user's bubble shows the whole hidden block for tens of seconds before it is trimmed once the
reply settles. Suspected cause: while streaming, the marker is split across several text nodes, so the trim's
`indexOf('dsx:system')` finds nothing in any single node. Fixing it means cutting across nodes, which is a
different change; it would go in its own design.
