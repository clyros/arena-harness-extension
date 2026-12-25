// Arena's wire format. The page receives a React Server Components "flight" stream: newline-delimited rows of the
// form `<hexlen>:<payload>`, where the payload is JSON and `<hexlen>` is its byte length. Model text arrives as a
// row whose payload is a JSON string (`a0:"pong"`); the finish row is `ad:{...}` and carries `finishReason`.
//
// This module does two things:
//   1. splits the incoming byte stream into whole rows, buffering partial rows across chunks;
//   2. for text rows, runs the shared tool scanner over the string and emits text / tool-call events, reporting the
//      rewritten row so the page never renders a tool tag.
//
// Like every provider's stream.js it does not decide what to do with a tool call — page-hook.js does that.
(function (root) {
  'use strict';

  const isNode = typeof module !== 'undefined' && module.exports;
  const { createToolScanner } = isNode ? require('../../lib/tool-scanner.js') : root.DsxToolScanner;
  const Protocol = isNode ? require('../../lib/protocol.js') : root.DsxProtocol;

  // A flight row: one or more base-36 RSC tags (including non-hex reasoning tags like `ag:`), a colon, then payload.
  const ROW = /^([0-9a-z]+):(.*)$/i;
  const HEX_TAG = /^[0-9a-f]+$/i;

  // Counts approximate tokens matching the UI meter rule (4 ASCII chars per token, non-ASCII weighted 1 each).
  function createTokenAccumulator() {
    return { ascii: 0, nonAscii: 0 };
  }

  function addTokens(counter, text) {
    const value = String(text || '');
    for (let i = 0; i < value.length; i += 1) {
      if (value.charCodeAt(i) <= 0x7f) counter.ascii += 1;
      else counter.nonAscii += 1;
    }
  }

  function tokensCount(counter) {
    if (!counter || (!counter.ascii && !counter.nonAscii)) return 0;
    return Math.ceil(counter.ascii / 4 + counter.nonAscii);
  }

  const PROGRESS_THROTTLE_MS = 250;

  // Next.js flight rows are `<hexRowId>:<json>`. The row id is a stream sequence, not a payload length, so the
  // kind is decided by the payload: a JSON string is model text, an object with `finishReason` is the terminator.
  function classify(tag, payload) {
    if (payload.startsWith('"')) {
      let text = '';
      try { text = JSON.parse(payload); } catch { /* malformed row */ }
      return { kind: 'text', value: text };
    }
    if (payload.startsWith('{') && /"finishReason"/.test(payload)) {
      let parsed = null;
      try { parsed = JSON.parse(payload); } catch { /* reported without it */ }
      return { kind: 'finish', value: parsed };
    }
    return { kind: 'other', value: null };
  }

  // The rewriter. One scanner per stream, so partial tags and held text survive across rows.
  function createStreamRewriter({ sessionId, onEvent = () => {}, onCall = () => {}, nextId } = {}) {
    let buffer = '';
    let callCount = 0;
    let finished = false;
    // What the page was shown, and whether a tag was among it. The content script's repairs need both: a reply with
    // no answer and no call is a stall, and one with a call is a turn that did the work.
    let answer = '';
    let toolCalled = false;
    const outCounter = createTokenAccumulator();
    const reasonCounter = createTokenAccumulator();
    let serverUsage = null;
    let lastProgressAt = 0;
    let lastProgressTokens = 0;

    function currentTokenTotals() {
      const outputTokens = tokensCount(outCounter);
      const reasoningTokens = tokensCount(reasonCounter);
      const total = serverUsage && serverUsage.completionTokens > 0
        ? serverUsage.completionTokens
        : outputTokens + reasoningTokens;
      return { tokens: total, outputTokens, reasoningTokens, exact: Boolean(serverUsage) };
    }

    function maybeEmitProgress() {
      if (finished) return;
      const totals = currentTokenTotals();
      if (totals.tokens <= lastProgressTokens) return;
      const now = Date.now();
      if (now - lastProgressAt < PROGRESS_THROTTLE_MS) return;
      lastProgressAt = now;
      lastProgressTokens = totals.tokens;
      onEvent({ type: 'stream-progress', ...totals, live: true });
    }
    // A caller that knows something unique per message (the network half passes its uuid) names the calls itself.
    // The fallback counts per stream, which repeats every turn and makes content.js treat a call as already run.
    const ownNextId = () => {
      callCount += 1;
      return `${String(sessionId || 'arena').slice(0, 8)}-${callCount}`;
    };
    // Arena two-model evaluations multiplex Participant A on channel "a*" (a0:, ad:) and Participant B on
    // channel "b*" (b0:, bd:). Channel B must never hijack primaryTag or close an active channel A stream.
    const CHANNEL_B_TAG = /^b[0-9a-z]$/i;
    let primaryTag = null;
    const scannersByTag = new Map();
    const reasoningScanners = new Map();
    // The page draws a call as the sentinel block the card replaces. That block is not model text, so it is never part
    // of the answer the repairs read: counted, the placeholder made a reply that was only a call look like it had
    // answered, and every repair that hangs off an empty answer declined.
    const spoken = (text) => String(text || '').replace(/```dsx-tool\s*dsx-tool:\S+\s*```/g, '');
    function scannerFor(tag) {
      if (!HEX_TAG.test(tag)) {
        let sc = reasoningScanners.get(tag);
        if (!sc) {
          sc = createToolScanner({ mode: 'strip' });
          reasoningScanners.set(tag, sc);
        }
        return sc;
      }
      if (primaryTag === null && !CHANNEL_B_TAG.test(tag)) primaryTag = tag;
      let sc = scannersByTag.get(tag);
      if (sc) return sc;
      const isPrimary = tag === primaryTag;
      sc = createToolScanner({
        mode: isPrimary ? 'call' : 'strip',
        nextId: typeof nextId === 'function' ? nextId : ownNextId,
        // `live` says the call came off the wire now, not from a replayed history: content.js runs a live call and
        // only shows a replayed one. Without it every call sits waiting for an approval nobody was asked for.
        onCall: (call) => { if (!isPrimary) return; toolCalled = true; onCall({ id: call.id, tool: call.tool, command: call.command, attributes: call.attributes || {}, sessionId, live: true }); },
        onIncomplete: (call) => { if (!isPrimary) return; toolCalled = true; onCall({ id: call.id, tool: call.tool, command: call.command, attributes: call.attributes || {}, sessionId, incomplete: true, live: true }); },
      });
      scannersByTag.set(tag, sc);
      return sc;
    }
    function flushScanners() {
      for (const [t, sc] of scannersByTag) {
        const tail = sc.flush();
        if (tail && t === primaryTag) { answer += spoken(tail); onEvent({ type: 'text', text: tail }); }
      }
      for (const sc of reasoningScanners.values()) sc.flush();
    }

    // A long string is cut into several rows of the same id, each opening with its own quote, and the page joins
    // them by dropping that quote and appending the rest. Read one row at a time they do not parse at all, which
    // is how a tag the cut ran through (a kill with a long id, say) reached the page as text and never ran. The
    // unfinished piece is kept here and joined the same way the page joins it.
    const heldRows = new Map();

    function joinRow(tag, payload) {
      const pending = heldRows.get(tag);
      if (pending === undefined) return payload;
      return pending + (payload.startsWith('"') ? payload.slice(1) : payload);
    }

    // Rewrites a text row in place: emits whatever the scanner decides to keep as text and re-encodes the row.
    // The row's new payload is the same string the page would have shown, minus any tag the scanner stripped.
    function rewriteTextRow(tag, payload) {
      const combined = joinRow(tag, payload);
      let text;
      try {
        text = JSON.parse(combined);
      } catch {
        heldRows.set(tag, combined);
        // Nothing to show yet: the page appends this id's rows, and the rest of the text arrives in the next one.
        return `${tag}:""`;
      }
      heldRows.delete(tag);
      const isHex = HEX_TAG.test(tag);
      if (!CHANNEL_B_TAG.test(tag)) {
        if (isHex && (primaryTag === null || tag === primaryTag)) addTokens(outCounter, text);
        else if (!isHex && !/^b/i.test(tag)) addTokens(reasonCounter, text);
      }
      const clean = scannerFor(tag).push(text);
      if (clean && isHex && tag === primaryTag) { answer += spoken(clean); onEvent({ type: 'text', text: clean }); }
      if (!CHANNEL_B_TAG.test(tag) && !/^b/i.test(tag)) maybeEmitProgress();
      return `${tag}:${JSON.stringify(clean)}`;
    }

    function handleRow(raw) {
      const match = ROW.exec(raw);
      if (!match) return raw;
      // Whatever this filter cannot read is passed through untouched. A throw here would break the reader the page
      // is holding, and a reply whose stream never closes leaves the site stuck on "generating" with nothing
      // arriving: the composer stays shut and only a reload clears it.
      try {
        const [, tag, payload] = match;
        // A continuation does not open like a string, so it is recognised by the piece already held for its id.
        if (heldRows.has(tag)) return rewriteTextRow(tag, payload);
        const { kind, value } = classify(tag, payload);
        if (kind === 'text') return rewriteTextRow(tag, payload);
        if (kind === 'finish') {
          if (CHANNEL_B_TAG.test(tag)) return raw;
          const usage = readTokens(value);
          if (usage) {
            serverUsage = usage;
            onEvent({ type: 'usage', ...usage, exact: true });
          }
          if (!finished) {
            finished = true;
            flushScanners();
            onEvent({ type: 'reply-end', finishReason: (value && value.finishReason) || 'stop', answer, toolCalled, ...currentTokenTotals(), live: true });
          }
          return raw;
        }
        if (!CHANNEL_B_TAG.test(tag) && payload.startsWith('{') && /usage|tokens/i.test(payload)) {
          try {
            const parsed = JSON.parse(payload);
            const usage = readTokens(parsed);
            if (usage) {
              serverUsage = usage;
              onEvent({ type: 'usage', ...usage, exact: true });
            }
          } catch {}
        }
        return raw;
      } catch {
        return raw;
      }
    }

    function push(chunk) {
      buffer += chunk;
      let out = '';
      let index;
      while ((index = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        out += handleRow(line) + '\n';
      }
      return out;
    }

    function flush() {
      if (!buffer) {
        if (!finished) {
          flushScanners();
          onEvent({ type: 'reply-end', finishReason: 'eof', answer, toolCalled, ...currentTokenTotals(), live: true });
          finished = true;
        }
        return '';
      }
      const line = buffer;
      buffer = '';
      const out = handleRow(line) + '\n';
      if (!finished) {
        flushScanners();
        onEvent({ type: 'reply-end', finishReason: 'eof', answer, toolCalled, ...currentTokenTotals(), live: true });
        finished = true;
      }
      return out;
    }

    return { push, flush };
  }

  // The reload path: the page's history payload is fetched from `/api/history/unified`.
  // A reply that carried tool calls keeps them as plain text in that payload, and the page draws them, so
  // every string that still carries a tag is scrubbed through the same scanner the live stream uses. The shape
  // is walked rather than assumed: a wrong guess about where the messages live would leave the tags exactly
  // where they were, which is the bug this replaces.
  const HISTORY_TAG = /<dsx:[a-z][a-z-]*\b/i;
  const SKIP_HISTORY_KEYS = new Set(['title', 'name', 'slug', 'label', 'threadTitle', 'chatTitle']);
  const HISTORY_PERM_NOTE = /\s*Permission mode:\s*Full access\.[^\n<]*/g;
  const HISTORY_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  function scrubHistoryString(text, state) {
    if (typeof text !== 'string') return text;
    if (!HISTORY_TAG.test(text) && !HISTORY_PERM_NOTE.test(text)) return text;
    const trimmed = text.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        return JSON.stringify(walkHistory(JSON.parse(text), state));
      } catch {
        // Not JSON after all, so it is text that merely starts with a bracket.
      }
    }
    let current = text;
    if (Protocol) {
      const stripped = Protocol.stripInjected(current).replace(HISTORY_PERM_NOTE, '');
      if (stripped !== current) { current = stripped; state.changed = true; }
      const foundResults = Protocol.parseResultMessages(current);
      if (foundResults.length > 0) {
        state.results.push(...foundResults);
        state.changed = true;
        return `${Protocol.RESULT_MARKER_PREFIX}${foundResults.map((r) => r.id).join('+')}`;
      }
    }
    // User turns may mention `<dsx:...>` examples in prose; never convert them into tool cards.
    if (state.inUser || !HISTORY_TAG.test(current)) return current;
    const scanner = createToolScanner({
      mode: 'call',
      nextId: () => {
        if (state.messageId) {
          state.messageCallCount += 1;
          return `${state.messageId}-${state.messageCallCount}`;
        }
        state.callCount += 1;
        return `${String(state.sessionId || 'arena').slice(0, 8)}-hist-${state.callCount}`;
      },
      onCall: (call) => {
        state.changed = true;
        state.tools.push({ id: call.id, tool: call.tool, sessionId: state.sessionId, command: call.command, attributes: call.attributes || {} });
      },
      onIncomplete: (call) => {
        state.changed = true;
        state.tools.push({ id: call.id, tool: call.tool, sessionId: state.sessionId, command: call.command, attributes: call.attributes || {}, incomplete: true });
      },
    });
    return scanner.push(current) + scanner.flush();
  }

  function readTokens(node) {
    const src = (node && typeof node.usage === 'object' && node.usage)
      || (node && node.messageMetadata && typeof node.messageMetadata.usage === 'object' && node.messageMetadata.usage)
      || node;
    if (!src || typeof src !== 'object') return null;
    const input = src.inputTokens ?? src.promptTokens ?? src.input_tokens;
    const output = src.outputTokens ?? src.completionTokens ?? src.output_tokens;
    const total = src.totalTokens ?? src.total_tokens;
    const reasoning = src.reasoningTokens ?? src.reasoning_tokens;
    if (typeof input !== 'number' && typeof output !== 'number' && typeof total !== 'number') return null;
    const promptTokens = typeof input === 'number' ? input : Math.max(0, (total || 0) - (output || 0));
    const completionTokens = typeof output === 'number' ? output : Math.max(0, (total || 0) - promptTokens);
    return {
      promptTokens,
      completionTokens,
      totalTokens: typeof total === 'number' ? total : promptTokens + completionTokens,
      ...(typeof reasoning === 'number' ? { reasoningTokens: reasoning } : {}),
    };
  }

  function walkHistory(node, state) {
    if (typeof node === 'string') return scrubHistoryString(node, state);
    if (Array.isArray(node)) return node.map((item) => walkHistory(item, state));
    if (node && typeof node === 'object') {
      const tokens = readTokens(node);
      if (tokens) state.tokens = tokens;
      const prevUser = state.inUser;
      const prevMessageId = state.messageId;
      const prevMessageCount = state.messageCallCount;
      if (node.role === 'user') state.inUser = true;
      else if (typeof node.role === 'string' && node.role !== 'user') state.inUser = false;
      if (!state.inUser && typeof node.id === 'string' && HISTORY_UUID.test(node.id)) {
        state.messageId = node.id;
        state.messageCallCount = 0;
      }
      const out = {};
      for (const key of Object.keys(node)) {
        if (SKIP_HISTORY_KEYS.has(key) && typeof node[key] === 'string') {
          out[key] = node[key];
          continue;
        }
        const childUser = state.inUser;
        if (key === 'userMessage') state.inUser = true;
        out[key] = walkHistory(node[key], state);
        state.inUser = childUser;
      }
      state.inUser = prevUser;
      state.messageId = prevMessageId;
      state.messageCallCount = prevMessageCount;
      return out;
    }
    return node;
  }

  function rewriteHistory(payload) {
    const sessionId = (payload && ((payload.evaluation && payload.evaluation.id) || payload.id || payload.chatId)) || null;
    const state = { tools: new Array(), results: new Array(), tokens: null, sessionId, callCount: 0, messageId: null, messageCallCount: 0, inUser: false, changed: false };
    if (!payload || typeof payload !== 'object') {
      return { tools: state.tools, results: state.results, tokens: null, sessionId, changed: false, payload: null };
    }
    const scrubbed = walkHistory(payload, state);
    return { tools: state.tools, results: state.results, tokens: state.tokens, sessionId, changed: state.changed, payload: scrubbed };
  }

  // ---- Agent Mode: the reply arrives as SSE batches -----------------------------------------------
  //
  // On /agent the POST only creates the chat (`{"id": …}`); the answer is a separate
  // `GET /api/chat/<id>/events` text/event-stream. Each `event: batch` frame carries a JSON body of records, and a
  // record's own `body` is another JSON string holding an AI SDK event — model text is `{type: 'text-delta',
  // delta}`. Frames are separated by a blank line and a frame can be cut across chunks, so the buffer holds the
  // unfinished tail exactly as the flight rewriter does.
  const FRAME_END = '\n\n';

  // The page's own tools that work on its machine. A web search or an image tool is not a sandbox miss — what it
  // produced is the answer — so only these count as one.
  const PAGE_FILE_TOOLS = new Set([
    'bash', 'shell', 'sh', 'zsh', 'terminal', 'cmd', 'pwsh',
    'read_file', 'write_file', 'edit_file', 'create_file', 'list_files', 'glob', 'grep', 'ls', 'find',
    'str_replace_editor', 'computer', 'python', 'node',
  ]);

  function ownToolTagHint(name, input) {
    const tag = String(name || '').replace(/^dsx[_-]?/i, '').toLowerCase();
    if (!tag || (Protocol && Array.isArray(Protocol.TOOL_NAMES) && !Protocol.TOOL_NAMES.includes(tag))) return null;
    const obj = input && typeof input === 'object' ? input : null;
    const raw = obj ? (obj.command ?? obj.path ?? obj.pattern ?? obj.query ?? obj.url ?? obj.content ?? obj.text) : null;
    if (typeof raw !== 'string' || !raw.trim()) return null;
    return '<dsx:' + tag + '>' + raw.trim().slice(0, 120) + '</dsx:' + tag + '>';
  }

  function createEventRewriter({ sessionId, onEvent = () => {}, onCall = () => {}, onActivity = () => {}, nextId, isLiveTurn = () => true } = {}) {
    let buffer = '';
    let finished = false;
    let callCount = 0;
    let inToolTag = false;
    // A record whose body is not the JSON this parser knows is a frame the hook cannot read, and every record in it is
    // skipped: the reply reaches the page as raw text, no call is made, and the turn ends with nothing to show for it.
    // That failure used to be silent, so the first one is named.
    let shapeReported = false;
    // Whether the turn being read is an answer this page asked for. Opening a stored chat runs through this same
    // subscription and gets the whole log back; the last turn of that log is a record, not a reply, and the harness
    // has nothing to keep. net.js owns the answer, because only it sees the request that asked.
    let liveTurn = isLiveTurn() !== false;
    // See createStreamRewriter: the content script's repairs need to know what the page was shown, and a call's
    // sentinel block is not text the model wrote.
    let answer = '';
    let toolCalled = false;
    let pageToolSeen = false;
    const spoken = (text) => String(text || '').replace(/```dsx-tool\s*dsx-tool:\S+\s*```/g, '');
    const pageTools = new Map();
    const reportedMisses = new Set();
    function looksLikeOwnTool(name) { return /^dsx[_-]?/i.test(String(name || '').trim()); }
    function flushTools() {
      for (const tool of pageTools.values()) {
        const key = `${tool.name}:${tool.status}`;
        if (reportedMisses.has(key)) continue;
        reportedMisses.add(key);
        if (looksLikeOwnTool(tool.name)) {
          const tagHint = ownToolTagHint(tool.name, tool.input);
          const ev = { type: 'native-tool-miss', name: tool.name, reason: 'not-a-tool', live: liveTurn };
          if (tagHint) ev.tagHint = tagHint;
          onEvent(ev);
        } else if (tool.status === 'failed') {
          onEvent({ type: 'native-tool-miss', name: tool.name, reason: 'failed', live: liveTurn });
        }
      }
      pageTools.clear();
    }
    // The id has to be unique across the whole chat: content.js refuses to run a call id it has already run, and a
    // per-stream counter repeats every turn. The `start` record names the message, and the message is unique.
    let base = null;
    // A turn whose `start` record carries no messageId cannot advance `base`, and the fallback used to be the chat
    // id plus a counter. That repeats across rewriters: a reload, a route change or a resumed subscription makes
    // `sessionId-1` again, and content.js refuses an id it has already run. The nonce is per rewriter, so the
    // fallback namespace can never be one an earlier instance already spent.
    const nonce = Math.random().toString(36).slice(2, 6);
    const ownNextId = () => {
      callCount += 1;
      const prefix = base ? String(base).slice(0, 40) : `${String(sessionId || 'arena').slice(0, 8)}-${nonce}`;
      return `${prefix}-${callCount}`;
    };
    // One scanner per turn. `flush` closes a scanner for good, and this rewriter outlives a single reply: reusing
    // the flushed one would swallow the next turn's text, so an answer that arrived was reported as an empty reply.
    function makeScanner() {
      return createToolScanner({
        mode: 'call',
        nextId: typeof nextId === 'function' ? nextId : ownNextId,
        onOpen: (call) => {
          inToolTag = true;
          onActivity({ inTag: true, kind: 'open', tool: call && call.tool });
        },
        onCall: (call) => {
          inToolTag = false;
          toolCalled = true;
          onCall({ id: call.id, tool: call.tool, command: call.command, attributes: call.attributes || {}, sessionId, live: liveTurn });
          onActivity({ inTag: false, kind: 'call', tool: call && call.tool });
        },
        onIncomplete: (call) => {
          inToolTag = false;
          toolCalled = true;
          onCall({ id: call.id, tool: call.tool, command: call.command, attributes: call.attributes || {}, sessionId, incomplete: true, live: liveTurn });
          onActivity({ inTag: false, kind: 'incomplete', tool: call && call.tool });
        },
      });
    }
    let scanner = makeScanner();
    // A tag written while the model thinks. Arena streams reasoning on a delta type of its own, and nothing in this
    // build reads it: the page draws it in a collapsed block, and only answer text is scanned. So a call planned there
    // is never run and the reply is empty — measured 2026-12-07, two blank turns under "Thought for 2 seconds". The
    // scanner's strip mode reports the tag without making a call of it, and the content script answers the model.
    let reasoningCalls = [];
    function makeReasoningScanner() {
      return createToolScanner({
        mode: 'strip',
        onReasoningCall: (call) => {
          const key = `${call.tool}\u0000${call.command}`;
          if (reasoningCalls.length >= 8 || reasoningCalls.some((entry) => entry.key === key)) return;
          reasoningCalls.push({ key, tool: call.tool, command: call.command, incomplete: call.incomplete === true });
          onEvent({ type: 'reasoning-call', tool: call.tool, command: call.command, incomplete: call.incomplete === true, live: liveTurn, messageId: base });
        },
      });
    }
    let reasoningScanner = makeReasoningScanner();
    const outCounter = createTokenAccumulator();
    const reasonCounter = createTokenAccumulator();
    let eventUsage = null;
    let lastProgressAt = 0;
    let lastProgressTokens = 0;

    function eventTokenTotals() {
      const outputTokens = tokensCount(outCounter);
      const reasoningTokens = eventUsage && typeof eventUsage.reasoningTokens === 'number'
        ? eventUsage.reasoningTokens
        : tokensCount(reasonCounter);
      const total = eventUsage && eventUsage.completionTokens > 0
        ? eventUsage.completionTokens
        : outputTokens + reasoningTokens;
      return { tokens: total, outputTokens, reasoningTokens, exact: Boolean(eventUsage) };
    }

    function maybeEmitEventProgress() {
      if (!liveTurn || finished) return;
      const totals = eventTokenTotals();
      if (totals.tokens <= lastProgressTokens) return;
      const now = Date.now();
      if (now - lastProgressAt < PROGRESS_THROTTLE_MS) return;
      lastProgressAt = now;
      lastProgressTokens = totals.tokens;
      onEvent({ type: 'stream-progress', ...totals, messageId: base, live: true });
    }

    function end() {
      if (finished) return;
      finished = true;
      inToolTag = false;
      // Reported once, and never at the cost of the caller: a listener that throws must not take the page's
      // reader down with it.
      try {
        const tail = scanner.flush();
        if (tail) { answer += spoken(tail); onEvent({ type: 'text', text: tail }); }
        // A tag the model left open in its thinking is the same plan, cut off before its close.
        reasoningScanner.flush();
        flushTools();
        onEvent({
          type: 'reply-end',
          finishReason: 'stop',
          answer,
          toolCalled,
          ...eventTokenTotals(),
          live: liveTurn,
          messageId: base,
          reasoningCalls: reasoningCalls.map(({ key, ...call }) => call),
        });
      } catch {
        // The reply ends either way; the site still has to be told the stream is over.
      }
    }

    // Rewrites one whole frame. Returns the frame to hand to the page, which is the original text unless a record's
    // delta changed. Whatever this filter cannot read is passed through untouched: a throw here would break the
    // reader the page is holding, and a reply whose stream never closes leaves the site on "generating" with the
    // composer shut. Same rule as the flight rewriter, for the same reason.
    function rewriteFrame(frame) {
      try {
        return rewriteFrameUnguarded(frame);
      } catch {
        return frame;
      }
    }

    function rewriteFrameUnguarded(frame) {
      let changed = false;
      const lines = frame.split('\n');
      const out = lines.map((line) => {
        if (!line.startsWith('data:')) return line;
        const raw = line.slice(5).trim();
        if (!raw) return line;
        let payload;
        try {
          payload = JSON.parse(raw);
        } catch {
          return line;
        }
        if (!payload || !Array.isArray(payload.records)) return line;
        for (const record of payload.records) {
          let inner;
          try {
            inner = JSON.parse(record.body);
          } catch {
            // Control records carry a body that was never JSON, so only a body that opens like JSON counts as a shape
            // this parser has fallen behind on.
            const sample = String((record && record.body) || '');
            if (!shapeReported && /^\s*[{"]/.test(sample)) {
              shapeReported = true;
              onEvent({ type: 'stream-unreadable', sessionId, sample: sample.slice(0, 120) });
            }
            continue;
          }
          const data = inner && inner.data;
          if (!data || typeof data.type !== 'string') continue;
          if (data.type === 'start' && typeof data.messageId === 'string') {
            // The events stream stays open across turns, so a new message is a new reply: the previous turn's
            // answer and flags must not leak into this one, and the network half needs to count a stream again.
            if (base !== data.messageId) {
              liveTurn = isLiveTurn() !== false;
              if (finished || base !== null) {
                finished = false;
                inToolTag = false;
                answer = '';
                toolCalled = false;
                pageToolSeen = false;
                pageTools.clear();
                reportedMisses.clear();
                // The count is deliberately not reset. With it back at zero a turn that cannot name itself reuses
                // the ids the previous turn just spent, and content.js answers the repeat with `interrupted`.
                scanner = makeScanner();
                reasoningCalls = [];
                reasoningScanner = makeReasoningScanner();
                outCounter.ascii = 0; outCounter.nonAscii = 0;
                reasonCounter.ascii = 0; reasonCounter.nonAscii = 0;
                eventUsage = null;
                lastProgressTokens = 0;
                // A turn nobody asked for is not a reply, so the hook is not told to count one.
                if (liveTurn) onEvent({ type: 'turn-start', messageId: data.messageId });
              }
              base = data.messageId;
            }
            continue;
          }
          const metaUsage = readTokens(data) || readTokens(inner);
          if (metaUsage) {
            eventUsage = metaUsage;
            if (liveTurn) onEvent({ type: 'usage', ...metaUsage, exact: true });
          }
          if ((data.type === 'reasoning-delta' || data.type === 'reasoning') && typeof data.delta === 'string') {
            // Recorded only: the page keeps its own reasoning text, so this never rewrites the delta. A complete tag
            // here is a plan, not a call, and is reported through `reasoning-call` instead.
            addTokens(reasonCounter, data.delta);
            reasoningScanner.push(data.delta);
            if (data.delta) onActivity({ inTag: inToolTag, kind: 'delta' });
            maybeEmitEventProgress();
            continue;
          }
          if (data.type === 'text-delta' && typeof data.delta === 'string') {
            addTokens(outCounter, data.delta);
            const clean = scanner.push(data.delta);
            if (data.delta) onActivity({ inTag: inToolTag, kind: 'delta' });
            if (clean) { answer += spoken(clean); onEvent({ type: 'text', text: clean }); }
            maybeEmitEventProgress();
            if (clean !== data.delta) {
              data.delta = clean;
              record.body = JSON.stringify(inner);
              changed = true;
            }
            continue;
          }
          if (data.type === 'tool-input-delta' && typeof data.inputTextDelta === 'string') {
            addTokens(outCounter, data.inputTextDelta);
            if (data.inputTextDelta) onActivity({ inTag: inToolTag, kind: 'delta' });
            maybeEmitEventProgress();
            continue;
          }
          if (data.type === 'tool-input-start' || data.type === 'tool-input-available') {
            if (typeof data.toolCallId === 'string' && typeof data.toolName === 'string') {
              const existing = pageTools.get(data.toolCallId);
              pageTools.set(data.toolCallId, {
                name: data.toolName,
                input: data.input !== undefined ? data.input : (existing && existing.input),
                status: existing ? existing.status : 'ok',
                error: existing ? existing.error : '',
              });
            }
            // The page ran a tool of its own. Nothing is rewritten: the page keeps its own tool UI. The content script
            // still needs to know, because a turn that went to the sandbox wrote no tag. The turn is not closed here:
            // a captured bash turn shows the model keeps writing on the same messageId after its tool returns, so the
            // reply ends on `finish`, or on flush when the stream closes.
            if (!pageToolSeen && typeof data.toolName === 'string' && PAGE_FILE_TOOLS.has(data.toolName.toLowerCase())) {
              pageToolSeen = true;
              onEvent({ type: 'foreign-tool', name: data.toolName });
              onEvent({ type: 'page-tool-ran', name: data.toolName, sessionId, messageId: base, live: liveTurn });
            } else if (!finished) {
              // A tool that is not a sandbox miss (search, image, …) still means the task is running: report
              // activity so the stall check does not mistake a busy turn for a dead one.
              onEvent({ type: 'text', text: '' });
            }
            continue;
          }
          if ((data.type === 'tool-output-available' || data.type === 'tool-output-error') && typeof data.toolCallId === 'string') {
            const existing = pageTools.get(data.toolCallId);
            if (existing) {
              const outObj = data.output && typeof data.output === 'object' ? data.output : null;
              const outErr = outObj && (outObj.error || outObj.status === 'error' || outObj.status === 'failed');
              if (data.type === 'tool-output-error' || outErr) existing.status = 'failed';
            }
            continue;
          }
          if (data.type === 'finish') end();
          else if (!finished) onEvent({ type: 'text', text: '' });
        }
        return changed ? `data: ${JSON.stringify(payload)}` : line;
      });
      return out.join('\n');
    }

    function push(chunk) {
      buffer += chunk;
      let out = '';
      let index;
      while ((index = buffer.indexOf(FRAME_END)) !== -1) {
        const frame = buffer.slice(0, index);
        buffer = buffer.slice(index + FRAME_END.length);
        out += rewriteFrame(frame) + FRAME_END;
      }
      return out;
    }

    function flush() {
      let out = '';
      if (buffer) {
        out = rewriteFrame(buffer);
        buffer = '';
      }
      end();
      return out;
    }

    return { push, flush };
  }

  const api = { createStreamRewriter, createEventRewriter, rewriteHistory };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DsxArenaStream = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
