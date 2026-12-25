// Arena's network side (arena.ai), in the page's own JavaScript world. A message is sent with fetch as a POST to
// /nextjs-api/stream/post-to-evaluation/<eval-id> (or /stream/create-evaluation when the chat does not exist yet),
// and the answer comes back as a React Server Components "flight" stream. The stream is wrapped at fetch level and
// its body is rewritten through providers/arena/stream.js.
//
// Everything that does not depend on the site lives in page-hook.js, which hands this file a `core`. Like the rest
// of the page hook it only rewrites traffic and reports what it sees.
//
// Request shapes were captured on 2026-11-17 against a signed-in session:
//   POST /nextjs-api/stream/post-to-evaluation/<evaluation-id>
//   Content-Type: text/plain;charset=UTF-8
//   body: {"id": "<eval-id>", "modelAId": "<model-id>", "userMessageId": "<uuid>", "modelAMessageId": "<uuid>",
//          "userMessage": {"content": "<text>", "experimental_attachments": [], "metadata": {}},
//          "modality": "chat", "recaptchaV3Token": "<token>", "cx": "<id>"}
// The chat id is the path segment of the URL. The stream is the same RSC flight format create-evaluation returns.
(function (root) {
  'use strict';

  const Filter = root.DsxArenaStream;
  // The hook, filled in by install(). Used by the stream and history helpers so they do not have to thread it
  // through every call.
  let core = null;
  // The fetch install() wrapped. Read at install time, not module load, so a second install (in tests, or after
  // another extension patched fetch) still passes through to the layer directly beneath it.
  let nativeFetch = null;

  // Which chats the events subscription is answering. The endpoint that carries a reply is also the one the page
  // reads a stored chat through, and it hands back the whole log: asking for an answer is the only thing that tells
  // a live turn from the last turn of somebody else's job. Without that, opening a chat from the sidebar ended its
  // stored reply in front of the harness, and a task list left open in that chat was reminded of work nobody was doing.
  const askedChats = new Set();
  const openEventStreams = new Map();
  // A chat whose answer is still being written, turn by turn. An answer can span several turns on one subscription,
  // so liveness outlives the message that asked for it; the next subscription to open takes it once.
  const liveChats = new Set();
  // A chat made by this page: its id is only in the response, so the next subscription to open is the one the first
  // message waits on.
  let askedNewChat = false;

  // A route transition between the submit and the subscription can run this file again. The sets live in the
  // module, so they are copied to the page object, which lives as long as the tab; install() reads them back.
  function persistClaims() {
    root.__dsxArenaClaims = {
      asked: [...askedChats],
      live: [...liveChats],
      newChat: askedNewChat,
    };
  }

  function restoreClaims() {
    const saved = root.__dsxArenaClaims;
    if (!saved) return;
    for (const key of saved.asked || []) askedChats.add(String(key));
    for (const key of saved.live || []) liveChats.add(String(key));
    if (saved.newChat === true) askedNewChat = true;
  }

  // /agent/00000000-0000-0000-0000-000000000000 appears in the traffic before a chat exists. It matches
  // EVENTS_PATH and the other path regexes, so it has to be refused as an id or a claim is filed against nothing.
  const PLACEHOLDER_CHAT = '00000000-0000-0000-0000-000000000000';

  function realChatId(value) {
    const key = value ? String(value) : '';
    return key && key !== PLACEHOLDER_CHAT ? key : null;
  }

  function noteAskedReply(sessionId) {
    if (sessionId) askedChats.add(String(sessionId));
    else askedNewChat = true;
    persistClaims();
    // The page may already hold the subscription this message will be answered on.
    const open = sessionId ? openEventStreams.get(String(sessionId)) : null;
    if (open) open.goLive();
  }

  // Claimed once, so that reading the same chat later is a read again rather than a reply still owed.
  function claimAskedReply(sessionId) {
    const key = sessionId ? String(sessionId) : '';
    if (key && askedChats.delete(key)) return true;
    if (!askedNewChat) return false;
    askedNewChat = false;
    return true;
  }

  // Endpoints observed in the baseline session on 2026-11-17. If one drifts, adjust this regex and nothing else.
  // A follow-up carries the evaluation id in the path; the first message of a chat posts to create-evaluation with
  // no id there at all, and names it in the body instead. Both shapes are one endpoint family.
  // Direct chats stream through the evaluation endpoints; Agent Mode streams through the chat ones. Same flight
  // rows either way, so the same filter reads both. Include skip-direct-battle, rerun, resample, and retry routes
  // so skipped/retried replies also strip <dsx:*> tool tags and complete turn lifecycles cleanly.
  const STREAM_PATH = /^\/nextjs-api\/stream\/(post-to-evaluation|create-evaluation|post-to-chat|create-chat|skip-direct-battle|rerun|resample|retry-evaluation-session-message)(?:\/([^/]+)(?:\/messages\/([^/]+))?)?$/i;
  // Agent Mode's current follow-up submitter posts directly to the chat input endpoint. The legacy stream route
  // above still handles initial chats and older clients; this one carries continuation messages and tool results.
  const INPUT_PATH = /^\/api\/chat\/([0-9a-f-]{36})\/input$/i;
  const HISTORY_PATH = /^\/api\/(?:history\/unified|chat\/[0-9a-f-]{36})$/i;
  // Agent Mode's answer does not come back on the POST: create-chat only answers with the chat id, and the reply
  // arrives on a separate text/event-stream the page subscribes to. Without this path the tag reaches the page as
  // text and nothing runs.
  const EVENTS_PATH = /^\/api\/chat\/([0-9a-f-]{36})\/events$/i;

  // ---- Reading the request body --------------------------------------------------------------------

  function readBody(init) {
    const raw = init && init.body;
    if (!raw) return null;
    if (typeof raw === 'string') {
      try { return JSON.parse(raw); } catch { return undefined; }
    }
    // Stream endpoints use text/plain and the current input endpoint uses application/json; both carry JSON text.
    // Anything else is left to the page.
    return undefined;
  }

  function countTextTokens(text) {
    const value = String(text || '');
    if (!value) return 0;
    let ascii = 0;
    for (let i = 0; i < value.length; i += 1) {
      if (value.charCodeAt(i) <= 0x7f) ascii += 1;
    }
    return Math.ceil(ascii / 4 + (value.length - ascii));
  }

  function outgoingInputTokens(init, fallbackText) {
    try {
      const parsed = init && typeof init.body === 'string' ? JSON.parse(init.body) : null;
      if (parsed) {
        const msg = parsed.message || (parsed.payload && parsed.payload.message);
        if (msg && Array.isArray(msg.parts)) {
          const joined = msg.parts.filter((p) => p && p.type === 'text' && typeof p.text === 'string').map((p) => p.text).join('\n');
          if (joined) return countTextTokens(joined) + 4;
        }
        if (parsed.userMessage && typeof parsed.userMessage.content === 'string') {
          return countTextTokens(parsed.userMessage.content) + 4;
        }
      }
    } catch {}
    return fallbackText ? countTextTokens(fallbackText) + 4 : 0;
  }

  function emitTurnInput(request, outgoing) {
    if (request && request.isRetryAfterRefusal) return;
    const tokens = outgoingInputTokens(outgoing, request && request.userText);
    if (tokens > 0 && request && request.sessionId) {
      core.emit({ type: 'turn-input', sessionId: request.sessionId, tokens, isNew: request.isNew === true });
    }
  }

  // ---- Response rewriting --------------------------------------------------------------------------

  function streamResponse(response, request) {
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    let finished = false;
    // One stream ends once. The terminator row says the reply is over, and the reader closing says the body is
    // over; both are true, and reporting both drove the hook's stream count to -1, which is not zero, so nothing
    // was ever sent back through the composer afterwards.
    function finish() {
      if (finished) return;
      finished = true;
      core.streamEnded({ sessionId: request.sessionId });
    }

    // A call id has to be unique across the whole chat, not just this stream: content.js refuses to run an id it
    // has already run, and a per-stream counter made every turn's first call "…-1" again, so the second write of a
    // chat was treated as a replay and never reached the host. The message's own uuid is unique and stable, so a
    // re-rendered reply keeps the ids its cards already have.
    // The whole uuid, not a slice: Arena's ids are time-ordered, so the first eight characters of a message and
    // of its chat are the same, and two messages in one chat would number their calls identically.
    const base = String(request.messageId || request.sessionId || 'arena');
    let calls = 0;
    const rewriter = Filter.createStreamRewriter({
      sessionId: request.sessionId,
      nextId: () => `${base}-${++calls}`,
      onEvent: (event) => {
        // A pulse is text with nothing in it, sent so the stall check sees life. It is not a token, and the
        // stats line stamps the first one it is given, so an empty one would record the wrong time for ever.
        if (event.type === 'text' && event.text) core.emit({ type: 'first-token', sessionId: request.sessionId });
        else if (event.type === 'stream-progress' || event.type === 'usage') {
          core.emit({ ...event, sessionId: request.sessionId });
        } else if (event.type === 'reply-end') {
          // The content script's repairs all hang off this event — an empty reply, a stalled turn, a turn that ran in
          // the site's own sandbox — and nothing else sends it for this site.
          core.emit({ ...event, sessionId: request.sessionId, messageId: event.messageId || request.messageId || null });
          finish();
        }
      },
      onCall: (call) => core.post({ type: 'tool-call', ...call }),
    });

    // A TransformStream rather than a hand-written reader loop, same as the events path: the loop handed the page
    // an empty stream in a live tab, so nothing was rewritten and the tag reached the page as text. The platform's
    // own pump moves the bytes; the rewrite is unchanged. pipeThrough also leaves the original body readable if the
    // transform construction throws, so the catch in streamCall can still hand the page a usable response.
    const transform = new TransformStream({
      transform(chunk, controller) {
        // Every chunk is a sign of life, heartbeats included. The hook's stall check measures quiet against
        // this, so a reply that is still being written keeps its stream open and a dead one cannot pin it.
        if (core && typeof core.streamActivity === 'function') core.streamActivity({ sessionId: request.sessionId });
        const out = rewriter.push(decoder.decode(chunk, { stream: true }));
        if (out) controller.enqueue(encoder.encode(out));
      },
      flush(controller) {
        const tail = rewriter.flush();
        if (tail) controller.enqueue(encoder.encode(tail));
        finish();
      },
      // The page can cancel the reader — a Stop, a chat change, or one of a Direct battle's two model sides
      // losing. Cancellation never reaches flush, so without this the stream started above never ended and the
      // result sender waited on `activeStreams === 0` for ever. finish() is idempotent.
      cancel() {
        finish();
      },
    });

    const headers = new Headers(response.headers);
    headers.delete('content-length');
    headers.delete('content-encoding');
    return new Response(response.body.pipeThrough(transform), { status: response.status, statusText: response.statusText, headers });
  }

  // The hidden prompt rides on the user's message, and the message that carries a tool result is replaced by the
  // result itself. page-hook.js builds both; this is where Arena's body is handed to it, the same way every other
  // provider does it. Returns the init to send, rewritten only when the text actually changed.
  //
  // Agent Mode (/agent/<id>) is a different endpoint family with a different body: the AI SDK's message shape,
  // either at the root or under the current input record's `payload`, instead of the `userMessage.content` the
  // comparison endpoints use. The same hidden prompt goes in either way — its tools are the extension's, not
  // Arena's, so the agent has to be told about them.
  function isAgentSurface() {
    return /^\/agent(\/|$)/.test(location.pathname);
  }

  // Agent Mode's input endpoint wraps the AI SDK message in an input record:
  // { kind: "message", payload: { message, chatId, trigger, metadata } }. Older submit routes carry it at the root.
  function agentMessage(body) {
    return body && (body.message || (body.payload && body.payload.message)) || null;
  }

  // The text part of an agent message, or null when the body is not that shape.
  function agentTextPart(body) {
    const message = agentMessage(body);
    const parts = message && message.parts;
    if (!Array.isArray(parts)) return null;
    return parts.find((part) => part && part.type === 'text' && typeof part.text === 'string') || null;
  }

  // Whether the prompt may be sent on a surface that runs an agent of its own. The setting exists because the two
  // tool lists compete there: the model often reaches for the page's own shell, and some turns are spent arguing with
  // the block instead of answering. Off means the message goes out exactly as the page wrote it and only the reply is
  // observed, which is what this surface did before the tags were offered. The setting itself is read by the hook,
  // so both sites answer the same question the same way. A hook from before that method existed answers "on", which
  // is what this surface did then — the stale-script guard exists because a tab can hold a mix of both.
  function toolsOnAgent() {
    if (!isAgentSurface()) return false;
    return typeof core.agentToolsEnabled === 'function' ? core.agentToolsEnabled() : true;
  }

  // A message that carries a tool result is not the user typing: the page sends the marker the sender left in the
  // composer, and rewritePrompt answers with the result block itself. That has to go out whatever the settings say,
  // or the model never sees what its call returned.
  const RESULT_MARKER = /^\s*dsx-result:\S+\s*$/;
  const CAPTCHA_RETRY_WAIT_MS = 65000;
  const NO_CONTAINER_FAIL_MS = 6000;
  const CONTAINER_GONE_FAIL_MS = 1500;
  const BLOCKED_NOTIFY_MS = 1200;
  const REFUSAL_POLL_MS = 250;
  const pendingRefusals = new Map();

  function clearPendingRefusal(batchKey) {
    const pending = pendingRefusals.get(batchKey);
    if (!pending) return null;
    pendingRefusals.delete(batchKey);
    if (pending.timer) clearTimeout(pending.timer);
    if (pending.pollTimer) clearInterval(pending.pollTimer);
    return pending;
  }

  function clearAllPendingRefusals() {
    for (const batchKey of [...pendingRefusals.keys()]) clearPendingRefusal(batchKey);
  }

  function requestHasRecaptchaV2(body) {
    if (!body || typeof body !== 'object') return false;
    const candidates = [
      body.recaptchaV2Token,
      body.metadata && body.metadata.recaptchaV2Token,
      body.payload && body.payload.recaptchaV2Token,
      body.payload && body.payload.metadata && body.payload.metadata.recaptchaV2Token,
    ];
    return candidates.some((token) => typeof token === 'string' && token.length > 0);
  }

  async function readErrorPayload(response) {
    if (!response || typeof response.clone !== 'function') return null;
    const contentType = (response.headers && typeof response.headers.get === 'function' ? response.headers.get('content-type') : '') || '';
    if (contentType && !/json/i.test(contentType)) return null;
    try {
      const cloned = response.clone();
      if (!cloned || typeof cloned.json !== 'function') return null;
      const data = await cloned.json();
      if (!data || typeof data !== 'object') return null;
      if (typeof data.error === 'string' && data.error) return data.error;
      if (data.error && typeof data.error === 'object' && typeof data.error.message === 'string' && data.error.message) return data.error.message;
      if (typeof data.message === 'string' && data.message) return data.message;
    } catch {}
    return null;
  }

  function isRetryableRecaptchaError(status, errorMessage) {
    if (status !== 403 && status !== 429) return false;
    const msg = String(errorMessage || '').toLowerCase();
    if (!msg) return false;
    return msg.includes('recaptcha validation failed')
      || msg.includes('prompt failed')
      || msg.includes('velocity challenge')
      || msg.includes('recaptcha escalation');
  }

  function scheduleRetryableRefusal({ ids, batchKey, attempt, messageId, error }) {
    clearPendingRefusal(batchKey);
    const startedAt = Date.now();
    let sawContainer = false;
    let containerGoneAt = 0;
    let blockedNotified = false;
    const expire = () => {
      if (!clearPendingRefusal(batchKey)) return;
      emitBatchUncertain(ids, attempt, error);
    };
    const containerVisible = () => {
      const doc = root.document;
      return Boolean(doc && typeof doc.getElementById === 'function' && doc.getElementById('recaptcha-v2-container'));
    };
    const timer = setTimeout(expire, CAPTCHA_RETRY_WAIT_MS);
    const pollTimer = setInterval(() => {
      const elapsed = Date.now() - startedAt;
      if (containerVisible()) {
        sawContainer = true;
        containerGoneAt = 0;
        if (!blockedNotified && elapsed >= BLOCKED_NOTIFY_MS) {
          blockedNotified = true;
          core.emit({ type: 'result-blocked', ids });
        }
        return;
      }
      if (sawContainer) {
        if (!containerGoneAt) containerGoneAt = Date.now();
        else if (Date.now() - containerGoneAt >= CONTAINER_GONE_FAIL_MS) expire();
        return;
      }
      if (elapsed >= NO_CONTAINER_FAIL_MS) expire();
    }, REFUSAL_POLL_MS);
    if (typeof timer.unref === 'function') timer.unref();
    if (typeof pollTimer.unref === 'function') pollTimer.unref();
    pendingRefusals.set(batchKey, { attempt, timer, pollTimer });
    core.emit({
      type: 'result-retryable-refusal',
      batchKey,
      ids,
      attempt,
      messageId: messageId || null,
      waitMs: CAPTCHA_RETRY_WAIT_MS,
      error,
    });
  }

  function rewriteRequest(request, body, init) {
    const agent = isAgentSurface();
    const part = agent ? agentTextPart(body) : null;
    const message = agent ? agentMessage(body) : null;
    const userMessage = body && body.userMessage;
    const text = part ? part.text : (userMessage && typeof userMessage.content === 'string' ? userMessage.content : null);
    if (typeof text !== 'string') return init;
    request.hasRecaptchaV2 = requestHasRecaptchaV2(body);
    const isResult = RESULT_MARKER.test(text);
    // Neither surface has a verified per-message acceptance receipt. Substitution is not acceptance.
    request.awaitReceipt = isResult;
    if (agent && !toolsOnAgent() && !isResult) {
      request.userText = text;
      return init;
    }
    request.userText = text;
    // Agent Mode hands the model a sandbox of its own, so the prompt says the tags are the way to the user's
    // computer; without that the model runs its own shell and answers about a folder nobody can see.
    let rewritten;
    try {
      rewritten = core.rewritePrompt(request, text, { first: request.isNew, onlyTools: agent });
    } catch {
      // A prompt builder that throws must not cost the user their message: it goes out as the page built it.
      return init;
    }
    if (Array.isArray(request.resolvedResultIds) && request.resolvedResultIds.length) {
      const batchKey = request.resolvedResultIds.join('+');
      const pending = pendingRefusals.get(batchKey);
      if (pending && pending.attempt === request.attempt) {
        clearPendingRefusal(batchKey);
        request.isRetryAfterRefusal = true;
      }
    }
    if (rewritten === text) return init;
    if (part) {
      // The block travels as a part of its own, not glued to the user's words: Arena titles a chat from its first
      // message, and a title that reads "<dsx:system> You are Arena..." is the block leaking into the sidebar.
      // Only when the builder really did append it — a result block replaces the marker instead of following it, and
      // slicing that would cut the result in half.
      const block = rewritten.startsWith(text) ? rewritten.slice(text.length).replace(/^\s+/, '') : '';
      if (block) message.parts.push({ type: 'text', text: block });
      else part.text = rewritten;
    } else {
      userMessage.content = rewritten;
    }
    return { ...init, body: JSON.stringify(body) };
  }

  function emitBatchUncertain(ids, attempt, error) {
    if (!Number.isSafeInteger(attempt) || attempt < 1) return;
    core.emit({ type: 'result-uncertain-batch', batchKey: ids.join('+'), ids, attempt, error });
  }

  function observeResultDelivery(responsePromise, request) {
    const ids = Array.isArray(request && request.resolvedResultIds) ? request.resolvedResultIds : null;
    if (!ids || !ids.length) return responsePromise;
    const batchKey = ids.join('+');
    const attempt = request.attempt;
    const baseConversation = request.conversationId || request.sessionId || null;
    return responsePromise.then(
      async (response) => {
        if (!response || !response.ok) {
          const errorPayload = await readErrorPayload(response);
          const errorText = errorPayload || `Arena returned HTTP ${response ? response.status : 'error'} for this result.`;
          if (
            response &&
            !request.hasRecaptchaV2 &&
            Number.isSafeInteger(attempt) &&
            attempt >= 1 &&
            isRetryableRecaptchaError(response.status, errorPayload)
          ) {
            request.retryableRefusalDeferred = true;
            scheduleRetryableRefusal({
              ids,
              batchKey,
              attempt,
              messageId: request.messageId || null,
              error: `Arena returned HTTP ${response.status} (${errorText}) for this result.`,
            });
            return response;
          }
          clearPendingRefusal(batchKey);
          emitBatchUncertain(ids, attempt, errorText);
          return response;
        }
        clearPendingRefusal(batchKey);
        let json = null;
        const contentType = (response.headers && typeof response.headers.get === 'function' ? response.headers.get('content-type') : '') || '';
        if (/application\/json|\+json/i.test(contentType)) {
          try { json = await response.clone().json(); } catch {}
          if (json && typeof json === 'object' && (json.ok === false || json.accepted === false || (typeof json.error === 'string' && json.error))) {
            emitBatchUncertain(ids, attempt, String(json.error || 'Arena rejected the result payload.'));
            return response;
          }
        }
        const conversationId = baseConversation || (json && (json.chatId || json.conversationId || json.id)) || null;
        const submissionId = String(request.messageId || (json && (json.userMessageId || json.messageId || json.id)) || `arena-attempt-${attempt || 0}`);
        const receipt = { kind: 'arena-http', conversationId, submissionId, status: response.status };
        for (const id of ids) {
          core.emit({ type: 'result-delivered', id, attempt, batchKey, receipt });
        }
        return response;
      },
      (error) => {
        clearPendingRefusal(batchKey);
        emitBatchUncertain(ids, attempt, String((error && error.message) || error || 'Network error'));
        throw error;
      },
    );
  }

  async function streamCall(thisArg, input, init, url, match) {
    let body;
    try {
      body = readBody(init);
    } catch {
      body = undefined;
    }
    if (body === undefined) return nativeFetch.call(thisArg, input, init);
    const request = {
      path: url.pathname,
      sessionId: realChatId(match[2] || (body && body.id) || null),
      // Both families open a chat with a "create" endpoint that carries no id in the path: create-evaluation for
      // a comparison, create-chat for Agent Mode. Either one is the first message of its chat.
      isNew: match[1] === 'create-evaluation' || match[1] === 'create-chat',
      // An agent message names itself; a comparison names the two message uuids it was sent with; retry carries
      // its target message id in the path or body.
      messageId: (body && (body.userMessageId || body.modelAMessageId || body.messageId || (body.message && body.message.id))) || match[3] || null,
      userText: (body && body.userMessage && body.userMessage.content) || null,
    };
    const outgoing = rewriteRequest(request, body, init);
    emitTurnInput(request, outgoing);
    // Agent Mode's chat endpoints only open a chat: they answer with its id and the reply arrives on the events
    // stream. Wrapping that body would count a stream that never streams, and its empty end would read as a reply
    // with nothing in it — a spurious "carry on" every turn.
    const opensOnly = match[1] === 'create-chat' || match[1] === 'post-to-chat';
    if (opensOnly) {
      // The chat's id is not in this request, so the answer is claimed by whichever subscription opens next.
      noteAskedReply(request.sessionId);
      return observeResultDelivery(nativeFetch.call(thisArg, input, outgoing), request);
    }
    core.streamStarted({ sessionId: request.sessionId, path: request.path });
    return observeResultDelivery(nativeFetch.call(thisArg, input, outgoing), request).then(
      (response) => {
        const type = (response.headers.get('content-type') || '');
        if (!response.ok || !response.body) {
          core.streamEnded({ sessionId: request.sessionId });
          if (!response.ok && !request.retryableRefusalDeferred) {
            response.clone().text().then((text) => {
              core.emit({ type: 'stream-error', sessionId: request.sessionId, reason: `http_${response.status}`, message: text.slice(0, 300), live: true });
            }).catch(() => null);
          }
          return response;
        }
        // Arena sends the RSC flight stream with no content-type on the capture; accept any 200 with a body.
        void type;
        try {
          return streamResponse(response, request);
        } catch {
          // The body may already be locked by a reader. Handing the page a locked body makes its own read throw,
          // so the reply dies either way; a clean empty end is the honest fallback and the stall check sees it.
          core.streamEnded({ sessionId: request.sessionId });
          return new Response(null, { status: response.status, statusText: response.statusText, headers: response.headers });
        }
      },
      (error) => {
        core.streamEnded({ sessionId: request.sessionId });
        throw error;
      },
    );
  }

  // The input endpoint accepts a normal JSON response, not the event stream. Rewrite its message before sending,
  // then leave the endpoint's response untouched so Arena's own submission state machine remains authoritative.
  function inputCall(thisArg, input, init, url, sessionId) {
    if (!isAgentSurface()) return nativeFetch.call(thisArg, input, init);
    let body;
    try {
      body = readBody(init);
    } catch {
      body = undefined;
    }
    if (body === undefined || !body) return nativeFetch.call(thisArg, input, init);
    const part = agentTextPart(body);
    const message = agentMessage(body);
    const request = {
      path: url.pathname,
      sessionId,
      isNew: false,
      messageId: message && (message.id || message.messageId) || null,
      userText: part && part.text || null,
    };
    const outgoing = rewriteRequest(request, body, init);
    emitTurnInput(request, outgoing);
    noteAskedReply(sessionId);
    return observeResultDelivery(nativeFetch.call(thisArg, input, outgoing), request);
  }

  // Whether Arena is still writing a reply. The Stop control is drawn for exactly as long as a run is live, so its
  // presence is the page's own answer — and the one thing the stream counter cannot tell, because a subscription
  // hands back the whole log and the stored turn before this one ends first.
  function pageGenerating() {
    const doc = root.document;
    // The live page says "Stop generating"; older builds said "Stop generation". This is the page-world half of the
    // same question the ui half answers, so both labels are accepted here too.
    return Boolean(doc && doc.querySelector && doc.querySelector('button[aria-label="Stop generating"], button[aria-label="Stop generation"]'));
  }

  // ---- Agent Mode: the answer is a separate event stream -------------------------------------------
  // The page subscribes to /api/chat/<id>/events and reads SSE frames from it. The reply is rewritten the same way
  // the flight stream is: text is scanned for a tag before the page renders it, and the tag never arrives.
  function rewriteEventStream(response, sessionId, live = true) {
    // A subscription turns live for good when this page asks a question in the chat: the answer can take several
    // turns, and every one of them is a reply the harness has to keep.
    let liveTurn = live !== false;
    const subscriptionKey = sessionId ? String(sessionId) : '';
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    let finished = false;
    // Set once the stored turn's end has been seen on this subscription. Only one end can be the replay's: the run
    // the page is writing now ends later, and that one has to close the stream.
    let storedTurnEnded = false;
    // A tag has to end the stream, because Arena never sends its own finish while a turn waits on a tool. It must
    // not end it on the *first* tag: five reads written in one reply are five tags, and ending on the first told
    // content.js the reply was over before the other four existed. It flushed one result, the model re-asked, and
    // the rest arrived in the next turn — one result, then a cascade. A short settle after the last frame is what
    // says the reply has stopped writing; every new frame pushes it back.
    const TOOL_SETTLE_MS = 250;
    const TODO_SETTLE_MS = 1200;
    let toolSettle = null;
    let toolSettleMs = TOOL_SETTLE_MS;
    let openToolTag = false;
    let streamClosed = false;
    let streamHandle = null;
    function cancelToolSettle() {
      if (toolSettle) clearTimeout(toolSettle);
      toolSettle = null;
    }
    function settleAfterTool() {
      cancelToolSettle();
      if (finished || openToolTag) return;
      toolSettle = setTimeout(() => {
        toolSettle = null;
        if (openToolTag) return;
        finishTurn();
      }, toolSettleMs);
    }
    function reopenTurnStream() {
      if (!finished || streamClosed || !liveTurn) return;
      finished = false;
      core.streamStarted({ sessionId, path: '/api/chat/events' });
    }
    function finishTurn() {
      cancelToolSettle();
      if (finished) return;
      finished = true;
      persistClaims();
      core.streamEnded({ sessionId });
    }
    function finish() {
      streamClosed = true;
      // The subscription is over, so a message sent later must not turn this dead rewriter live.
      if (subscriptionKey && openEventStreams.get(subscriptionKey) === streamHandle) {
        openEventStreams.delete(subscriptionKey);
      }
      finishTurn();
    }

    const rewriter = Filter.createEventRewriter({
      sessionId,
      isLiveTurn: () => liveTurn,
      onEvent: (event) => {
        if (event.type === 'text' && event.text) core.emit({ type: 'first-token', sessionId });
        else if (event.type === 'stream-progress' || event.type === 'usage') {
          if (event.type === 'usage' || event.live !== false) core.emit({ ...event, sessionId });
        } else if (event.type === 'turn-start') {
          // The events stream stays open across turns: a new message is a new reply, so count it again. The first
          // turn was already counted by eventsCall, so only a turn after a finished one starts a new count.
          if (finished) {
            finished = false;
            core.streamStarted({ sessionId, path: '/api/chat/events' });
          }
        } else if (event.type === 'reply-end') {
          // The subscription hands back the whole log, so the turn before this one ends before the new run has said
          // anything. That end belongs to a stored turn: it is not the end of the run being written now, and it is
          // not a reply this page asked for. Counting it closed the stream the result sender waits on, and the
          // sender then typed into a live run, which Arena takes as an interruption and answers with a stop — the
          // run dies and its result lands in a chat that has ended. Only the first such end is treated this way, so
          // the run that really finishes still closes the stream.
          const stored = !storedTurnEnded && pageGenerating();
          if (stored) storedTurnEnded = true;
          core.emit({ ...event, sessionId, live: stored ? false : event.live });
          // A turn that called nothing is the last of the answer; one that wrote a tag is followed by a turn that
          // reads the result, so the chat stays live until the answer is over.
          if (!stored && event.live !== false && !event.toolCalled) liveChats.delete(subscriptionKey);
          if (!stored) finishTurn();
        } else if (event.type === 'foreign-tool') {
          // The page is waiting on a tool of its own. The turn is still open, so the stream stays counted until its real finish.
          core.emit({ type: 'foreign-tool', sessionId, name: event.name });
        } else if (event.type === 'page-tool-ran') {
          // The page's own tool is running and the turn is still open: report it, and do not end the reply.
          core.emit({ type: 'page-tool-ran', sessionId, messageId: event.messageId || null, live: event.live });
        } else if (event.type === 'native-tool-miss') {
          // A tool call that reached nothing: either a tool this page does not have, or one it failed. The content
          // script answers it once, because a model that is not told why repeats the same call.
          core.emit({ type: 'native-tool-miss', sessionId, name: event.name, reason: event.reason || 'unknown', tagHint: event.tagHint || null, messageId: event.messageId || null, live: event.live });
        } else if (event.type === 'stream-unreadable') {
          // The frame shape moved and nothing in it could be read. Handed to the content script so the failure names
          // itself instead of looking like a model that wrote its tags out loud.
          core.post({ type: 'stream-unreadable', sessionId, sample: event.sample });
        }
      },
      // A tag means the turn is ours now. Arena keeps this stream open while a turn waits on a tool and never sends
      // its own finish for one, so without this the reply never ends, the sender never delivers the result, and the
      // card runs while the chat sits there.
      onActivity: ({ inTag, kind } = {}) => {
        openToolTag = Boolean(inTag);
        if (openToolTag) {
          cancelToolSettle();
          reopenTurnStream();
        } else if (kind === 'delta' && toolSettle) {
          settleAfterTool();
        }
      },
      onCall: (call) => {
        openToolTag = false;
        toolSettleMs = call.tool === 'todo' ? TODO_SETTLE_MS : TOOL_SETTLE_MS;
        if (call.live !== false) reopenTurnStream();
        core.post({ type: 'tool-call', ...call });
        // The rest of this reply's tags may still be in the frame being read, or in the next frame. Wait for the
        // writing to stop before closing the turn; `onActivity` holds the wait while another tag or delta arrives.
        if (call.live !== false) settleAfterTool();
      },
    });
    // Registered so a message sent later can turn this very subscription live, rather than waiting for a new one.
    if (subscriptionKey) {
      streamHandle = {
        goLive() {
          liveTurn = true;
          liveChats.add(subscriptionKey);
        },
      };
      openEventStreams.set(subscriptionKey, streamHandle);
    }

    // A TransformStream rather than a hand-written reader loop. The loop handed the page an empty stream in a live
    // tab — the reads came back empty or threw, so nothing was rewritten and the tag reached the page as text —
    // while the platform's own pump moves the bytes. The rewrite itself is unchanged.
    const transform = new TransformStream({
      transform(chunk, controller) {
        // Agent Mode's reply arrives on this events subscription, not on the comparison stream. Without
        // this the quiet clock is only stamped at stream-start, so a reply that takes longer than ten
        // seconds looks dead: the sender frees the counter and types a result into a live answer, Arena
        // stops the run, and the model reports that its earlier reads "haven't come back yet".
        // The settle below is still reset by tags only; this is the byte-life clock, not the turn clock.
        if (core && typeof core.streamActivity === 'function') core.streamActivity({ sessionId });
        const out = rewriter.push(decoder.decode(chunk, { stream: true }));
        if (out) controller.enqueue(encoder.encode(out));
      },
      flush(controller) {
        cancelToolSettle();
        const tail = rewriter.flush();
        if (tail) controller.enqueue(encoder.encode(tail));
        finish();
      },
      // A cancelled subscription never reaches flush. Close the counted stream anyway, or the sender waits on
      // a reply that has already been abandoned.
      cancel() {
        cancelToolSettle();
        finish();
      },
    });

    const headers = new Headers(response.headers);
    headers.delete('content-length');
    headers.delete('content-encoding');
    return new Response(response.body.pipeThrough(transform), { status: response.status, statusText: response.statusText, headers });
  }

  async function eventsCall(thisArg, input, init, sessionId) {
    // Only a subscription this page asked for carries a reply. The stream is still counted either way, because the
    // hook routes results by the chat it last heard from.
    const live = claimAskedReply(sessionId) || liveChats.delete(sessionId ? String(sessionId) : '');
    core.streamStarted({ sessionId, path: '/api/chat/events' });
    return nativeFetch.call(thisArg, input, init).then(
      (response) => {
        if (!response.ok || !response.body) {
          core.streamEnded({ sessionId });
          return response;
        }
        try {
          return rewriteEventStream(response, sessionId, live);
        } catch {
          // The reply is worth more than the filter: an unreadable stream is handed over as the page sent it.
          core.streamEnded({ sessionId });
          return response;
        }
      },
      (error) => {
        core.streamEnded({ sessionId });
        throw error;
      },
    );
  }

  // ---- History -------------------------------------------------------------------------------------
  // The history list is fetched from /api/history/unified on page load and after a chat finishes. The payload is
  // passed through so the tool cards are restored on reload; the shape is not scanned yet because the capture did
  // not include a reply that contained tool calls. Extend rewriteHistory in stream.js when one does.
  function interceptHistory(url, init) {
    return nativeFetch.call(root, url, init).then((response) => {
      if (!response.ok) return response;
      return response.clone().text().then((text) => {
        let payload;
        try { payload = JSON.parse(text); } catch { payload = null; }
        if (!payload) return response;
        const result = Filter.rewriteHistory(payload);
        core.post({ type: 'history', tools: result.tools, results: result.results, tokens: result.tokens, sessionId: result.sessionId });
        // Only a payload that actually carried a tool tag is rebuilt. A chat that never used a tool is handed to
        // the page exactly as it arrived, so an ordinary history load is unchanged down to the bytes.
        if (!result.changed) return response;
        const headers = new Headers(response.headers);
        headers.delete('content-length');
        return new Response(JSON.stringify(result.payload), {
          status: response.status,
          statusText: response.statusText,
          headers,
        });
      }).catch(() => response);
    });
  }

  // ---- Install -------------------------------------------------------------------------------------

  // One report per page is enough: the labels do not change between runs, and a line per result would bury it.
  let reviewCardNoted = false;

  // Proactively blocks Arena's "Battles in Direct" client experiment from splitting Direct Chat turns into
  // anonymous two-model battles ("Which response do you prefer?"). Must preserve TURBOPACK's initial array/undefined
  // contract until Turbopack runtime replaces globalThis.TURBOPACK with { push }.
  const TURBOPACK_WRAPPED = Symbol.for('dsx.arena.turbopackWrapped');
  let turbopackHooked = false;
  let turbopackValue = root.TURBOPACK;

  function wrapDecideDirectBattleTurn(fn) {
    if (typeof fn !== 'function' || fn[TURBOPACK_WRAPPED]) return fn;
    const wrapped = function dsxBlockedDirectBattleTurn() {
      const res = fn.apply(this, arguments);
      if (res && typeof res === 'object' && res.serveBattle && res.reason !== 'unvoted_battle') {
        return { ...res, serveBattle: false, reason: 'blocked_by_harness' };
      }
      return res;
    };
    wrapped[TURBOPACK_WRAPPED] = true;
    return wrapped;
  }

  function wrapGetNextBIDTurn(fn) {
    if (typeof fn !== 'function' || fn[TURBOPACK_WRAPPED]) return fn;
    const wrapped = function dsxBlockedNextBIDTurn() {
      return 'direct';
    };
    wrapped[TURBOPACK_WRAPPED] = true;
    return wrapped;
  }

  function wrapBattleExportValue(key, value) {
    if (key === 'decideDirectBattleTurn') return wrapDecideDirectBattleTurn(value);
    if (key === 'getNextBIDTurn') return wrapGetNextBIDTurn(value);
    if (key === 'DIRECT_BATTLE_SKIP_DELAY_MS' && typeof value === 'number') return 0;
    return value;
  }

  function patchBattleExport(obj, key) {
    if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) return;
    if (!Object.prototype.hasOwnProperty.call(obj, key)) return;
    const desc = Object.getOwnPropertyDescriptor(obj, key);
    if (!desc) return;
    if ('value' in desc) {
      const wrapped = wrapBattleExportValue(key, desc.value);
      if (wrapped === desc.value) return;
      if (desc.writable) {
        try { obj[key] = wrapped; return; } catch {}
      }
      if (desc.configurable) {
        try { Object.defineProperty(obj, key, { ...desc, value: wrapped }); } catch {}
      }
      return;
    }
    if (typeof desc.get === 'function' && desc.configurable) {
      const origGet = desc.get;
      if (origGet[TURBOPACK_WRAPPED]) return;
      const wrappedGet = function dsxWrappedBattleGetter() {
        return wrapBattleExportValue(key, origGet.call(this));
      };
      wrappedGet[TURBOPACK_WRAPPED] = true;
      try { Object.defineProperty(obj, key, { ...desc, get: wrappedGet }); } catch {}
    }
  }

  function wrapEsmEntries(entries) {
    if (!Array.isArray(entries)) return;
    for (let i = 0; i < entries.length; i += 1) {
      const key = entries[i];
      if (key !== 'decideDirectBattleTurn' && key !== 'getNextBIDTurn' && key !== 'DIRECT_BATTLE_SKIP_DELAY_MS') continue;
      if (i + 1 >= entries.length) continue;
      const slot = entries[i + 1];
      if ((slot === null || (slot === 0 && i + 2 < entries.length && (typeof entries[i + 2] === 'number' || typeof entries[i + 2] === 'function'))) && i + 2 < entries.length) {
        entries[i + 2] = wrapBattleExportValue(key, entries[i + 2]);
      } else if (typeof slot === 'function') {
        if (!slot[TURBOPACK_WRAPPED]) {
          const origGetter = slot;
          const wrappedGetter = function dsxWrappedEsmGetter() {
            return wrapBattleExportValue(key, origGetter.call(this));
          };
          wrappedGetter[TURBOPACK_WRAPPED] = true;
          entries[i + 1] = wrappedGetter;
        }
      } else {
        entries[i + 1] = wrapBattleExportValue(key, slot);
      }
    }
  }

  function wrapModuleFactory(factory) {
    if (typeof factory !== 'function' || factory[TURBOPACK_WRAPPED]) return factory;
    const wrapped = function dsxWrappedTurbopackFactory(ctx, mod, exportsArg) {
      const hasS = ctx && typeof ctx.s === 'function' && !ctx.s[TURBOPACK_WRAPPED];
      const origS = hasS ? ctx.s : null;
      if (hasS) {
        const wrappedS = function dsxWrappedCtxS(entries) {
          wrapEsmEntries(entries);
          return origS.apply(this, arguments);
        };
        wrappedS[TURBOPACK_WRAPPED] = true;
        ctx.s = wrappedS;
      }
      const ret = factory.apply(this, arguments);
      const targets = [mod && mod.exports, exportsArg];
      for (const target of targets) {
        patchBattleExport(target, 'decideDirectBattleTurn');
        patchBattleExport(target, 'getNextBIDTurn');
        patchBattleExport(target, 'DIRECT_BATTLE_SKIP_DELAY_MS');
      }
      return ret;
    };
    wrapped[TURBOPACK_WRAPPED] = true;
    return wrapped;
  }

  function wrapTurbopackChunk(chunk) {
    if (!chunk || typeof chunk !== 'object') return chunk;
    if (Array.isArray(chunk)) {
      for (let i = 0; i < chunk.length; i += 1) {
        const entry = chunk[i];
        if (typeof entry === 'function') {
          chunk[i] = wrapModuleFactory(entry);
        } else if (entry && typeof entry === 'object' && !Array.isArray(entry) && entry.nodeType == null) {
          for (const key of Object.keys(entry)) {
            if (typeof entry[key] === 'function') entry[key] = wrapModuleFactory(entry[key]);
          }
        }
      }
    }
    return chunk;
  }

  function attachTurbopack(target) {
    if (!target || typeof target !== 'object') return;
    if (Array.isArray(target)) {
      for (const item of target) wrapTurbopackChunk(item);
    }
    if (typeof target.push === 'function' && !target.push[TURBOPACK_WRAPPED]) {
      const origPush = target.push;
      const wrappedPush = function dsxWrappedTurbopackPush() {
        for (let i = 0; i < arguments.length; i += 1) wrapTurbopackChunk(arguments[i]);
        return origPush.apply(this, arguments);
      };
      wrappedPush[TURBOPACK_WRAPPED] = true;
      try {
        Object.defineProperty(target, 'push', { value: wrappedPush, writable: true, configurable: true });
      } catch {
        try { target.push = wrappedPush; } catch {}
      }
    }
  }

  function installDirectBattleBlocker() {
    if (root.TURBOPACK !== undefined) turbopackValue = root.TURBOPACK;
    attachTurbopack(turbopackValue);
    const existing = Object.getOwnPropertyDescriptor(root, 'TURBOPACK');
    if (existing && existing.get && existing.get[TURBOPACK_WRAPPED]) return;
    if (turbopackHooked && existing) return;
    if (existing && !existing.configurable) return;
    const getter = function dsxGetTurbopack() {
      return turbopackValue;
    };
    getter[TURBOPACK_WRAPPED] = true;
    try {
      Object.defineProperty(root, 'TURBOPACK', {
        configurable: true,
        enumerable: true,
        get: getter,
        set(next) {
          turbopackValue = next;
          attachTurbopack(next);
        },
      });
      turbopackHooked = true;
    } catch {}
  }

  installDirectBattleBlocker();

  function install(coreApi) {
    clearAllPendingRefusals();
    core = coreApi;
    nativeFetch = root.fetch;
    restoreClaims();
    installDirectBattleBlocker();

    root.fetch = function patchedFetch(input, init) {
      const raw = typeof input === 'string' ? input : input && input.url;
      let url;
      try { url = new URL(raw, root.location.href); } catch { return nativeFetch.call(this, input, init); }
      if (url.origin !== new URL(root.location.href).origin) return nativeFetch.call(this, input, init);
      const stream = STREAM_PATH.exec(url.pathname);
      if (stream) return streamCall(this, input, init, url, stream);
      const inputMatch = INPUT_PATH.exec(url.pathname);
      if (inputMatch) return inputCall(this, input, init, url, inputMatch[1]);
      const events = EVENTS_PATH.exec(url.pathname);
      if (events) return eventsCall(this, input, init, events[1]);
      const method = (init && init.method ? String(init.method) : 'GET').toUpperCase();
      if (method === 'GET' && HISTORY_PATH.test(url.pathname)) return interceptHistory(input, init);
      return nativeFetch.call(this, input, init);
    };

    // True when the page's own editor is usable again: present, visible, and not marked disabled by the framework.
    function composerEditable() {
      const editor = root.document.querySelector('[contenteditable="true"]');
      if (!editor) return false;
      if (editor.getAttribute('aria-disabled') === 'true') return false;
      if (editor.closest('[aria-disabled="true"]')) return false;
      return typeof editor.getClientRects !== 'function' || editor.getClientRects().length > 0;
    }

    // One line, once per page, naming the controls the card offered. It is the only evidence a stuck result leaves.
    // Whether a card is actually on the page. The dismissal returns false just as often when there is nothing to
    // dismiss, and noting that filled the console with the page's own buttons on every load.
    function reviewCardPresent() {
      if (root.document.querySelector('[role="dialog"], [aria-modal="true"]')) return true;
      const text = (root.document.body && root.document.body.innerText) || '';
      return /which (answer|response)|keep working/i.test(text.slice(-6000));
    }

    function noteReviewCard() {
      if (reviewCardNoted) return;
      if (!reviewCardPresent()) return;
      reviewCardNoted = true;
      const labels = [...root.document.querySelectorAll('button, [role="button"]')]
        .filter((node) => typeof node.getClientRects !== 'function' || node.getClientRects().length > 0)
        .map((node) => [node.getAttribute && node.getAttribute('aria-label'), node.innerText]
          .filter(Boolean).join(' ').replace(/\s+/g, ' ').trim())
        .filter(Boolean);
      console.warn(`[dsx] the review card offered no control this build knows: ${labels.slice(0, 8).join(' | ')}`);
    }

    return {
      // The send button, for the shared sender: pressing Enter submits an ordinary message, but the fallback it
      // uses when Enter does nothing picks the last button of the form, which on Arena is the model picker.
      findSendButton() {
        return root.document.querySelector('button[aria-label="Send message"]');
      },
      // Agent Mode and Arena's Tiptap/ProseMirror contenteditable composer mount and enable
      // button[aria-label="Send message"] asynchronously after text insertion (~60-850 ms).
      // Waiting for and clicking that framework-owned button avoids firing synthetic Enter into
      // an un-synced editor that clears or ignores it without sending a request.
      preferSendButton(area) {
        if (isAgentSurface()) return true;
        return Boolean(
          area && (
            area.isContentEditable === true
            || (typeof area.getAttribute === 'function' && area.getAttribute('contenteditable') === 'true')
          ),
        );
      },
      // Agent Mode ends a task with "Was this task successful?" and leaves its composer in the page but inert until
      // the card is answered. Two controls answer it, and they do opposite things: dismissing the card closes the run,
      // while "Keep working" starts another one. The sender wants the first — a result delivered by resuming the run
      // races that run and the model answers a continuation it did not need — and falls back to the second, which is
      // what a person presses to carry on. Matched by label because Arena gives these buttons no stable attribute.
      openComposer() {
        const visible = (node) => typeof node.getClientRects !== 'function' || node.getClientRects().length > 0;
        const enabled = (node) => !node.disabled && !(node.getAttribute && node.getAttribute('aria-disabled') === 'true');
        const labelCandidates = (node) => [node.getAttribute && node.getAttribute('aria-label'), node.innerText, node.textContent]
          .filter(Boolean)
          .map((s) => String(s).replace(/\s+/g, ' ').trim());
        const nodes = [...root.document.querySelectorAll('button, [role="button"]')];
        const byLabel = (pattern, extraFilter) => nodes.find((node) => {
          if (!visible(node) || !enabled(node)) return false;
          if (extraFilter && !extraFilter(node)) return false;
          return labelCandidates(node).some((label) => pattern.test(label));
        });
        const close = byLabel(/\bclose review panel\b/i);
        if (close) {
          close.click();
          if (composerEditable()) return true;
        }
        const keep = byLabel(/\bkeep working\b/i);
        if (keep) {
          keep.click();
          return true;
        }
        // Fallback for two-model Direct Battle / comparison prompts that also lock the composer until dismissed.
        // Guard against message-scoped Skip controls (such as ask-user buttons) unless inside [data-testid="battle-card"].
        const comparisonScope = (node) => typeof node.closest !== 'function'
          || !node.closest('[data-chat-message-id]')
          || Boolean(node.closest('[data-testid="battle-card"]'));
        const comparison = byLabel(/^skip$/i, comparisonScope)
          || byLabel(/^both are good$/i, comparisonScope)
          || byLabel(/^continue with a$/i, comparisonScope)
          || byLabel(/^a is better$/i, comparisonScope);
        if (comparison) {
          comparison.click();
          return true;
        }
        // Neither control was there: record what the card did offer, once, so a report of a stuck result carries the
        // labels this build did not know.
        noteReviewCard();
        return false;
      },
      // Whether Arena is still running this chat. The Stop control is drawn for exactly as long as a run is live, so
      // its absence is the page's own word that the reply is over — and the stream counter cannot be trusted for it
      // here: Arena ends a run at its review card and never closes the stream behind it, which left the counter at
      // one and every later result waiting for an end that never came. It is also the one thing that says whether a
      // result may be typed in: a message submitted while a run is live interrupts it.
      isGenerating() {
        return pageGenerating();
      },
      // Arena exposes no delete-chat call in the baseline capture; respond immediately so the UI never hangs 25 s.
      deleteChats(id) {
        core.post({ type: 'chats-deleted', id, ok: false, error: 'unsupported on arena' });
        return Promise.resolve({ ok: false, error: 'unsupported on arena' });
      },
      // Attachments flow through the composer's own <input type="file">. The ui half mounts the toolbar and
      // click-drives that input for `read` on binary files.
      attachFiles(files) {
        return Promise.resolve({ ok: false, reason: 'attach-files-not-yet-wired' });
      },
    };
  }

  const api = { install };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DsxProviderNet = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
