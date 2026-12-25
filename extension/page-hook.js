// Runs in the page's own JavaScript world, next to the site's scripts. This is the part of the hook that does not
// depend on the site: the hidden prompt that goes out with a message, the queue of results the model is waiting
// for and the way they are sent through the page's own composer. How a site's requests and answers look is the
// business of its provider (providers/<id>/net.js, which publishes itself as DsxProviderNet), which this file hands
// a `core` to and gets back what it needs to attach files and delete chats. It only rewrites traffic and reports what it sees: it can never start a command
// by itself.
(function () {
  'use strict';

  const Protocol = window.DsxProtocol;
  const ChipHider = window.DsxChipHider;
  const providerNet = window.DsxProviderNet;
  if (!providerNet) return;

  // ---- Trusted bridge -------------------------------------------------------------------------
  // Any script on the page can post a window message claiming to be ours, and a forged `tool-call`
  // used to run a workspace write with no card and no approval. Every message to the content script
  // therefore carries a secret. Both halves load at document_start, before any page script: the
  // content script makes the secret and passes it over a MessageChannel whose port is consumed here
  // in the capture phase, with stopImmediatePropagation so a listener registered later never sees
  // it. Messages posted before the handshake are held and sent once it completes.
  const BRIDGE_OFFER = 'dsx-bridge-offer';
  let bridgeToken = null;
  const pageOutbox = [];
  window.addEventListener('message', (event) => {
    const data = event.data;
    if (!data || data.source !== 'dsx-content' || data.type !== BRIDGE_OFFER) return;
    const port = data.port || (event.ports && event.ports[0]);
    if (!port) return;
    event.stopImmediatePropagation();
    port.onmessage = (reply) => {
      const token = reply.data && reply.data.token;
      if (typeof token !== 'string' || token.length < 16) return;
      if (bridgeToken !== null && bridgeToken !== token) return;
      bridgeToken = token;
      try { port.postMessage({ type: 'dsx-bridge-ack' }); } catch { /* port closed */ }
      for (const message of pageOutbox.splice(0)) post(message);
    };
    if (typeof port.start === 'function') port.start();
  }, true);

  // A hook that throws before it installs the provider rewrites nothing: the model's tags reach the page as plain
  // text, no call is made, and the turn ends with no result and no error anywhere. Nothing can tell that from a model
  // writing nonsense, which is why it went unnoticed for a whole chat, so it is reported once, by name.
  let hookInstalled = false;
  setTimeout(() => {
    if (!hookInstalled) post({ type: 'hook-error', stage: 'startup' });
  }, 0);

  const RESULT_MARKER = new RegExp(`^${Protocol.RESULT_MARKER_PREFIX}(\\S+)$`);
  // The id the content script gives the reminder it sends a model whose reply ended without a tag. It is the one
  // entry of the queue that stops being true the moment the model answers anything else.
  const NUDGE_PREFIX = 'nudge-';
  const SEND_RETRY_MS = 250;
  const COMPOSER_POLL_MS = 15;
  const SEND_TIMEOUT_MS = 40000;
  const ACCEPT_WAIT_MS = 8000;
  const RESULT_HANDOFF_GRACE_MS = 1000;
  // A page can take the marker out of the composer and submit it a moment later. The result stays claimed for that
  // long, because the marker is never sent twice. Past this deadline the submit is not coming: the claim is
  // released and the result is reported failed, so the card offers "Send again" rather than a late submit being
  // answered as "expired".
  //
  // A provider whose submit path is slower than this says so through `ui.deferredMaxMs` (Arena's Agent Mode does:
  // its /input request has been measured arriving minutes after the marker left the editor). The default stays
  // short for the sites whose submit lands in under a second, so a real failure is still reported quickly.
  const RESULT_DEFERRED_MAX_MS = 8000;
  // Long enough to tell a slow submit from a stuck one, short enough that the card says something while the
  // person is still looking at it. This only reports the wait; the result is not failed until the longer deadline.
  const RESULT_DEFERRED_WARN_MS = 6000;
  // A page that wants a captcha it has not shown yet refuses the message without a word. The result is kept and
  // tried again — never over a draft the user is typing — until this much time has gone by.
  const BLOCKED_GIVE_UP_MS = 5 * 60 * 1000;
  const BLOCKED_RETRY_MS = 4000;
  // The retry after a card was answered and the composer is unlocking: long enough for a frame, not a person's turn.
  const BLOCKED_OPENED_RETRY_MS = 250;
  const ENTER_ATTEMPTS = 3;
  // The least time between two results sent through the composer. A job that reads and searches sends one message
  // per step, and DeepSeek refuses messages that come faster than about 14 a minute; a refused result is a model that
  // waits for ever. A reply that takes longer than this anyway is not slowed down at all.
  const DEFAULT_RESULT_GAP_MS = 4500;
  // A reply's calls do not settle together: a read answers in milliseconds and a shell takes sixteen seconds. The
  // message therefore goes out when every call of the reply has answered, or when this long has passed since the
  // first answer, whichever comes first. Without a deadline one slow call holds the model's answer for ever;
  // without the wait, every call costs a message and a pacing gap of its own.
  const DEFAULT_BATCH_WINDOW_MS = 1200;
  // How many finished replies are remembered, so an answer that arrives after its reply went out is named a
  // follow-up rather than passing for a fresh question.
  const MAX_SERVED_TURNS = 100;
  // The most attachments one result message carries, so a batch cannot grow past what the composer accepts.
  const MAX_ATTACHED_FILES = 10;
  // The moments the stats line needs are stamped here, in the page's own clock.
  const TIMED_EVENTS = new Set(['first-token', 'reply-end', 'stream-progress', 'turn-input']);

  // `plan` is true while plan mode is on.
  // Calls whose effect cannot be guessed at afterwards: a read can be left alone, a write cannot.
  const MUTATING_TOOLS = new Set(['write', 'edit', 'shell', 'mcp', 'kill']);
  const mutatingResults = new Set();
  const servedTurns = new Set();
  const consumedKeys = new Set();
  const MAX_DELIVERED_RESULTS = 1000;
  const config = { env: null, thinking: null, plan: false, resultGapMs: DEFAULT_RESULT_GAP_MS, batchWindowMs: DEFAULT_BATCH_WINDOW_MS };
  // The chats that were told plan mode is on, by session id, so one is told once when it ends.
  const planSent = new Set();
  // The last result sent through the composer by the extension, kept so it can be sent again after the site
  // refused it with a rate limit. A message the user writes replaces it with nothing, because the extension
  // must not send a result after the user moved on.
  let lastSent = null;
  let lastResultAt = 0;
  const pendingResults = new Map();
  // The results whose marker the page took but has not submitted yet, by entry key, with the deadline that ends
  // their wait. They are held here rather than in the queue: nothing may send them again while the page may still
  // submit them. They DO hold back the queue — a site has one composer, and typing the next marker into it replaces
  // the deferred one, which is how a result was lost and another was submitted twice (measured on Arena Agent).
  const deferredResults = new Map();
  // A result id is claimed while queued/sending and remembered after acceptance. Providers can report the same
  // recovered tool row again on a rerender; neither that replay nor a differently grouped batch may send it twice.
  const claimedResults = new Map();
  const deliveredResults = new Set();
  const adoptedTextIds = new Set();
  const MAX_ADOPTED_TEXT_IDS = 1000;
  // The instructions already sent in each chat, by session id.
  const extraSent = new Map();
  // The MCP tool list already sent in each chat, by session id.
  const mcpSent = new Map();
  const resultQueue = [];
  // How many result batches this page has delivered. Every fifth one carries the whole reminder again; the rest go
  // as a result envelope. Measured 2026-12-03: 4,001 characters per Linear delivery with the reminder, 1,737 without,
  // and one session's evidence log holds 518 deliveries — about 2 MB of hidden text the model re-reads on every call.
  let deliveriesSinceReminder = 0;
  let activeStreams = 0; let transportInterrupted = false; let transportEpoch = 0;
  // Counts stream starts, never resets. This says whether a reply started *after* a particular moment,
  // which is what a result press needs: Arena keeps its events subscription open across turns, so a live
  // stream is not proof that the marker just typed was taken, and treating it as proof leaves the marker
  // in the composer to be submitted later — the late duplicate.
  let streamEpoch = 0;
  // A count above zero only means a reply is running while the page is still talking. A start whose end never
  // arrives leaves the count up, and a reader that trusts it treats a send the page never took as accepted.
  let lastStreamAt = 0;
  // How quiet a stream has to be before a queued result stops waiting for it. Arena ends a run without closing its
  // stream, and the full stall window then held every result for up to two minutes — one result per minute, exactly
  // as it looked. Ten seconds is far longer than the gap between tokens in a reply that is still being written.
  const RESULT_QUIET_MS = 10000;
  // There is no force-send timer here on purpose: a result typed into a live run interrupts it, and Arena answers
  // that with `{kind:"stop"}`. What says a run is live is bytes actually arriving, not Arena's Stop control —
  // that control is drawn for the whole turn, tool wait included, so trusting it pinned a finished result behind
  // a counter that would never clear. The network half stamps every chunk, heartbeats included, so a real reply
  // keeps the quiet clock fresh and a dead or cancelled stream cannot hold the queue for ever.
  let stallTimer = null;
  // Every chunk the page reads is a sign of life. lastStreamAt used to move only at stream start and end, so a
  // long reply looked "quiet" ten seconds after it began while tokens were still arriving.
  function streamActivity() {
    lastStreamAt = Date.now();
  }
  function scheduleStallCheck(ms) {
    if (stallTimer) return;
    stallTimer = setTimeout(() => { stallTimer = null; pumpResults(); }, Math.max(1000, Number(ms) || 1000));
  }
  let pumping = false;
  // The chat this page is showing, as the last stream here named it. A site does not always put that id in the
  // address: Qwen's guest chats sit at /c/guest, so the pathname names no conversation and a result for the chat
  // that just ran would wait for ever. It is dropped when the address changes, which is the page saying it moved.
  let currentSession = null;
  // The site has stopped serving the account (a suspension banner). Nothing goes through the composer while
  // this is set; the queue is kept and pumped again when the content script reports the banner is gone.
  let suspended = false;

  const nativeTextareaValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;

  function rememberDeliveredResult(id) {
    deliveredResults.delete(id);
    deliveredResults.add(id);
    while (deliveredResults.size > MAX_DELIVERED_RESULTS) {
      deliveredResults.delete(deliveredResults.values().next().value);
    }
  }

  // A set that remembers recent keys and forgets the oldest, so a long session cannot grow it without bound.
  function trimRecent(set, limit) {
    while (set.size > limit) set.delete(set.values().next().value);
  }

  function releaseResultClaims(entry) {
    deferredResults.delete(entry.key);
    pendingResults.delete(entry.key);
    for (const id of entry.ids || []) {
      if (claimedResults.get(id) === entry.key) claimedResults.delete(id);
    }
    // The page took the claim, so the message went out even if no provider request read the marker back.
    // Without this the delivery check reads a carried message as undelivered and reports a failure to the model.
    if (entry.key && !consumedKeys.has(entry.key)) {
      consumedKeys.add(entry.key);
      trimRecent(consumedKeys, MAX_DELIVERED_RESULTS);
    }
  }

  function post(message) {
    // Held until the two worlds have agreed on a secret. Nothing is lost: the hook's own greeting
    // and the first stream events are queued and sent as soon as the handshake completes.
    if (!bridgeToken) {
      if (pageOutbox.length < 200) pageOutbox.push(message);
      return;
    }
    window.postMessage({ source: 'dsx-page', ...message, token: bridgeToken }, location.origin);
  }

  // The page took the marker out of the composer but its request has not arrived. The result keeps its claim, so
  // that request still finds it, and nothing is written or pressed again. The page watcher below enforces the
  // deadline: when it passes the request is not coming, the claim is released and the result is reported failed,
  // which offers "Send again".
  //
  // The card is told that the page is holding the result long before that failure: a silent wait looks like a
  // hung chat, and a premature failure is what makes a person press "Send again" while the first submit is still
  // on its way — the duplicate result. The wait is per provider: Arena's Agent Mode has been measured taking
  // minutes between the marker leaving the editor and its /input request arriving.
  function deferredWindowMs() {
    return Number.isFinite(config.deferredMaxMs) && config.deferredMaxMs > 0 ? config.deferredMaxMs : RESULT_DEFERRED_MAX_MS;
  }

  function deferResult(entry) {
    if (!entry.key || deferredResults.has(entry.key)) return;
    const now = Date.now();
    deferredResults.set(entry.key, { entry, until: now + deferredWindowMs(), warnAt: now + RESULT_DEFERRED_WARN_MS, warned: false });
  }

  // A result whose claim is released is kept for a while, so a submit that finally arrives still gets the body.
  // Being told a result expired is the worst answer: the model stops, asks the user to retry, and the work it
  // already did is lost. A late result is only late — until the job has moved on.
  //
  // Measured live 2026-11-29 on Linear: a marker the page kept but never submitted was kept for five minutes,
  // then finally submitted *after two more replies*. Linear drew it as a new grey user card at the bottom of the
  // chat, and the model repeated the tool call it had already had an answer for. The body is therefore tied to
  // the reply generation, delivery epoch and route it belongs to; a submit from a later turn gets the short
  // "no longer available" answer instead of the full body, and no late user card is created.
  const RESULT_STALE_KEEP_MS = 5 * 60 * 1000;
  const MAX_STALE_RESULTS = 50;
  const staleResults = new Map();

  function retainStaleResult(entry) {
    const body = pendingResults.get(entry.key);
    if (!entry.key || !body) return;
    staleResults.set(entry.key, {
      body,
      ids: entry.ids || [],
      until: Date.now() + RESULT_STALE_KEEP_MS,
      // `route` is the authoritative chat check: Linear names one chat both by its slug and by its canonical
      // UUID, so comparing session ids alone would refuse a perfectly good late submit. `turn` and `epoch`
      // say which reply and which delivery generation the body belongs to.
      turn: streamEpoch,
      epoch: Number.isInteger(entry.transportEpoch) ? entry.transportEpoch : transportEpoch,
      route: entry.route || routeOf(),
      sessionId: String(entry.sessionId || currentSession || ''),
    });
    while (staleResults.size > MAX_STALE_RESULTS) staleResults.delete(staleResults.keys().next().value);
  }

  // A body kept for a slow submit is only usable while the job has not moved on. Once another reply has begun,
  // the person has sent a message, or the page has navigated, delivering it would add a user turn out of order.
  function staleResultUsable(stale, request) {
    if (!stale) return false;
    if (stale.turn !== streamEpoch || stale.epoch !== transportEpoch) return false;
    if (stale.route && stale.route !== routeOf()) return false;
    return true;
  }

  // Reads (and consumes) a retained body, dropping one that no longer belongs to this turn.
  function takeStaleResult(key, request) {
    const stale = staleResults.get(key);
    if (!stale) return null;
    staleResults.delete(key);
    return staleResultUsable(stale, request) ? stale : null;
  }

  // A new reply is a new turn. Bodies kept for a submit that never came from the previous one are of no use now.
  function dropStaleResultsFromEarlierTurns() {
    for (const [key, stale] of [...staleResults]) if (stale.turn < streamEpoch) staleResults.delete(key);
  }

  function failDeferredResults() {
    if (!deferredResults.size) return;
    const now = Date.now();
    let failed = false;
    for (const [key, deferred] of [...deferredResults]) {
      // The page is still writing a reply. Its composer cannot take a submit while it does, so the wait is not a
      // failure: extend it rather than telling the card to offer "Send again" into a page that will refuse it. A turn
      // waiting on a tool is not writing (the counter is zero), and its result must not be held by the Stop control.
      if(deferred.entry.transportEpoch!==transportEpoch || deferred.entry.deliveryUncertain)continue; if (!deferred.warned && deferred.warnAt && now >= deferred.warnAt) {
        deferred.warned = true;
        post({ type: 'result-blocked', ids: deferred.entry.ids || [] });
      }
      if (deferred.until > now) {
        if (activeStreams > 0) deferred.until = now + deferredWindowMs();
        continue;
      }
      if (activeStreams > 0) {
        deferred.until = now + deferredWindowMs();
        continue;
      }
      // The page took the marker and never submitted it — Arena does this when a run is stopped — and the marker is
      // still sitting in the composer. Take it back and try again rather than reporting a failure the model cannot act
      // on: the result is already computed and the user is waiting for it.
      const area = findComposer();
      const marker = `${Protocol.RESULT_MARKER_PREFIX}${key}`;
      if (area && composerText(area) === marker && (deferred.retries || 0) < 2) {
        deferred.retries = (deferred.retries || 0) + 1;
        deferred.until = Date.now() + deferredWindowMs();
        deferred.warnAt = Date.now() + RESULT_DEFERRED_WARN_MS;
        deferred.warned = false;
        setComposerValue(area, '');
        resultQueue.unshift(deferred.entry);
        deferredResults.delete(key);
        failed = true;
        continue;
      }
      deferredResults.delete(key);
      // A provider that read the marker back has delivered this result already, and there is nothing to report.
      if (!pendingResults.has(key)) continue;
      // The body outlives the claim, so the submit Arena gets round to still delivers instead of expiring.
      retainStaleResult(deferred.entry);
      releaseResultClaims(deferred.entry);
      // lastSent is kept: the card's "Send again" is the way out of this one, and it needs the body.
      for (const id of deferred.entry.ids || []) post({ type: 'result-failed', id });
      failed = true;
    }
    if (failed) pumpResults();
  }

  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function parseUrl(url) {
    try {
      return new URL(url, location.href);
    } catch {
      return null;
    }
  }

  // A chat id can be in the path (DeepSeek), the fragment (MiMo) or the query string (AI Mode). The result queue
  // has to read all three, or a result waits for a chat the hook cannot see it is on.
  function routeOf() {
    return location.pathname + (location.search || '') + location.hash;
  }

  // What a message of this chat has to say about plan mode. The plan block goes out with every message while the
  // mode is on, and a chat that had it hears once that it is over.
  function planFlags(sessionId) {
    const key = sessionId || '';
    if (config.plan) {
      planSent.add(key);
      return { plan: true, planRetire: false };
    }
    if (planSent.delete(key)) return { plan: false, planRetire: true };
    return { plan: false, planRetire: false };
  }

  // What a provider calls when a message is on its way out. `request` is the provider's own record of the call:
  // it must carry `sessionId`, and gets `firstUserText` when this is the first message of the chat. `first` says it
  // is. Returns the text that really goes out: the result the model waits for when the message is only our
  // marker, and otherwise the user's text with the hidden prompt added.
  function rewritePrompt(request, prompt, { first, compact = false, terse = false, mcp: mcpOpt, onlyTools = false, extraBudget = Protocol.EXTRA_BUDGET_CHARS, reminder = true }) {
    const marker = RESULT_MARKER.exec(prompt.trim());
    if (marker) {
      const ids = marker[1].split('+');
      if (request.awaitReceipt && config.durableDelivery) {
        const active=pageAttempts.get(marker[1]);
        if (!active?.entry.pressed || active.used || active.epoch!==transportEpoch || active.route!==routeOf()
          || active.conversationId!==(request.conversationId || request.sessionId) || !pendingResults.has(marker[1])) {
          return 'Tool result unavailable for this submission; check the original conversation.';
        }
        active.used=true;
        active.retryDeadline=0;
        active.handoffDeadline=Date.now()+25000;
        request.attempt=active.attempt;
      }
      // Linear's XHR may still fail. Keep this exact body and its claims until the receipt arrives.
      if (request.awaitReceipt && pendingResults.has(marker[1])) {
        request.resolvedResultIds = ids;
        return pendingResults.get(marker[1]);
      }
      if (pendingResults.has(marker[1])) {
        const body = pendingResults.get(marker[1]);
        // The late submit of a deferred result has arrived: its wait is over and it must not be reported failed.
        deferredResults.delete(marker[1]);
        staleResults.delete(marker[1]);
        consumedKeys.add(marker[1]);
        pendingResults.delete(marker[1]);
        for (const id of ids) {
          if (claimedResults.get(id) === marker[1]) claimedResults.delete(id);
          rememberDeliveredResult(id);
          post({ type: 'result-delivered', id });
        }
        return body;
      }
      // The claim was released, but the body was kept: the page is submitting the marker it took, only later than
      // the hook was willing to wait. Delivering it now is what stops "expired" from being the answer to a tool
      // the model did ask for and that did run — unless another reply has begun in the meantime. A body from an
      // older turn would land as a late user card and make the model repeat the call; the short answer below is
      // the safe one for that case.
      const stale = takeStaleResult(marker[1], request);
      if (stale) {
        if (request.awaitReceipt) {
          request.resolvedResultIds = ids;
          pendingResults.set(marker[1], stale.body);
          return stale.body;
        }
        consumedKeys.add(marker[1]);
        for (const id of ids) {
          if (claimedResults.get(id) === marker[1]) claimedResults.delete(id);
          rememberDeliveredResult(id);
          post({ type: 'result-delivered', id });
        }
        return stale.body;
      }
      // A batched marker is looked up under its joined key, and that key changes whenever another result joins the
      // same turn — the entry is re-keyed and the old body moved with it. Measured 2026-11-23 on Gemini: the model was
      // handed `dsx-result:<id>+<id>` verbatim and answered that it could only see a reference. Each id still knows
      // its own body, so before giving up the bodies are collected one id at a time.
      if (!request.awaitReceipt && ids.length > 1) {
        const parts = [];
        for (const id of ids) {
          const queued = pendingResults.get(id);
          if (queued) {
            pendingResults.delete(id);
            parts.push(queued);
            continue;
          }
          const kept = staleResults.get(id);
          if (kept && staleResultUsable(kept, request)) {
            staleResults.delete(id);
            parts.push(kept.body);
          }
        }
        if (parts.length) {
          consumedKeys.add(marker[1]);
          for (const id of ids) {
            if (claimedResults.get(id)) claimedResults.delete(id);
            rememberDeliveredResult(id);
            post({ type: 'result-delivered', id });
          }
          return parts.join('\n\n');
        }
      }
      // A duplicate composer submission or a stale marker is still an extension result, never a new user turn.
      // Treating it as ordinary text injects another tool reminder and resets the recovery budget; on Agent Mode
      // that turns a lost result into an unbounded cycle of native-tool corrections.
      const alreadyDelivered = ids.length > 0 && ids.every((id) => deliveredResults.has(id));
      // "Do not repeat the operation" is right for a read and dangerous for a write: it tells the model to leave a
      // file edit alone whose effect it never saw, and the next thing it says about that file is a guess.
      const mutating = ids.some((id) => mutatingResults.has(id));
      const output = alreadyDelivered
        ? 'This result was already delivered. Continue from the earlier result without repeating the operation.'
        : mutating
          ? 'This result is no longer available, and the call had already been made, so whether it changed anything is unknown. Do not assume it failed and do not assume it worked: read the file or the state it touched, say what you find, and only then carry on.'
          : 'The queued result is no longer available. Do not repeat the operation. If its output is still needed, ask the user to retry once.';
      post({ type: 'result-marker-stale', ids, missingIds: alreadyDelivered ? [] : ids.filter((id) => !deliveredResults.has(id)), sessionId: request.sessionId });
      return Protocol.buildResultMessage({
        id: marker[1],
        status: alreadyDelivered ? 'ok' : 'failed',
        code: alreadyDelivered ? 0 : null,
        durationMs: 0,
        tool: 'result',
        command: alreadyDelivered ? 'duplicate' : 'expired',
        output,
      });
    }
    if (first) request.firstUserText = prompt;
    if (lastSent && lastSent.key) lastSent = null;
    // The user's own instructions go out once per chat, and again only when their text changes.
    // A chat that was sent some and now has none is told to forget them.
    // A provider that passes a budget of 0 takes none of them, so there is nothing to send and nothing to mark as
    // sent: asking for the text and then cutting it to nothing would record instructions the model never saw.
    const wanted = extraBudget > 0 ? (config.env && config.env.extra) || '' : '';
    const sent = extraSent.get(request.sessionId) || '';
    const extra = wanted && wanted !== sent ? wanted : null;
    const retire = !wanted && Boolean(sent);
    // The tools of the user's MCP servers follow the same rule: once per chat, and again when they change.
    const wantedMcp = Protocol.describeMcp(config.env && config.env.mcp);
    const sentMcp = mcpSent.get(request.sessionId) || '';
    // A provider that passes `mcp: null` opts out entirely. Some sites refuse the long tool
    // list, and a chat that cannot be sent is worse than a chat without MCP tools. A caller
    // that leaves the option undefined keeps today's once-per-chat behaviour.
    const mcp = mcpOpt === null ? null : (wantedMcp && wantedMcp !== sentMcp ? wantedMcp : null);
    const mcpRetire = mcpOpt === null ? false : (!wantedMcp && Boolean(sentMcp));
    const text = Protocol.injectPrompt(prompt, config.env, { full: first, compact, terse, extra, retire, mcp, mcpRetire, onlyTools, extraBudget, reminder, tagStyle: request.tagStyle || null, assertAccess: request.assertAccess === true, ...planFlags(request.sessionId) });
    if (extra) extraSent.set(request.sessionId, extra);
    if (retire) extraSent.delete(request.sessionId);
    if (mcp) mcpSent.set(request.sessionId, mcp);
    if (mcpRetire) mcpSent.delete(request.sessionId);
    // A message going out means the reply before it is over, whatever the site said. A stream that is aborted — a
    // stopped generation, a dropped connection — never reports its end, and a count left above zero makes every
    // result after it wait forever: the chat looks alive, answers nothing, and no error is shown anywhere.
    activeStreams = 0;
    // `first` is the opening message of a chat, so the stats of a chat can tell it was followed from the start.
    // Only a message the user wrote gets here: a result returns above, as the marker it went out as. That is what
    // keeps a result from reading as a new job, so it does not clear the task list or reset the recovery budget.
    transportInterrupted = false; transportEpoch+=1; post({ deliveryEpoch: transportEpoch, type: 'user-turn', sessionId: request.sessionId, first });
    return text;
  }

  // A site that draws its own stored copy shows the tags the model wrote as plain text, and the calls behind them are
  // gone with the rewrite that never happened. They are read back out here with the same scanner the stream uses, so a
  // tag is understood exactly as it would have been on the wire, and each one is run like any other call.
  function adoptText({ adoptId, text, resultText, sessionId, messageId, callOffset, live = true, fromHistory = false, lastInHistory = false }) {
    const Scanner = window.DsxToolScanner;
    if (!Scanner || typeof text !== 'string') return;
    // The answers the transcript still holds, keyed by the call they answer. A call's id is derived from its message
    // and its position in the reply, so the same call carries the same id after a reload — which is what lets a card
    // show what the call did instead of reading like a failure.
    const recovered = new Map();
    if (typeof resultText === 'string' && resultText) {
      try {
        for (const result of Protocol.parseResultMessages(resultText)) {
          if (result && typeof result.id === 'string') recovered.set(result.id, result);
        }
      } catch {
        // A transcript that does not parse is not worth a throw: the calls are still shown, without their answers.
      }
    }
    const adoptionKey = typeof adoptId === 'string' ? adoptId : '';
    if (adoptionKey && adoptedTextIds.has(adoptionKey)) {
      post({ type: 'adopt-end', adoptId, ids: [], sessionId });
      return;
    }
    let count = 0;
    const adoptedCallIds = [];
    const alignedMessageId = typeof messageId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(messageId) ? messageId : '';
    const offset = Number.isSafeInteger(callOffset) && callOffset >= 0 ? callOffset : 0;
    const isLive = live !== false;
    const scanner = Scanner.createToolScanner({
      mode: 'call',
      nextId: () => {
        count += 1;
        return alignedMessageId ? `${alignedMessageId}-${offset + count}` : `adopted-${adoptId}-${count}`;
      },
      onCall: (call) => {
        adoptedCallIds.push(call.id);
        const answer = recovered.get(call.id);
        post({ type: 'tool-call', ...call, sessionId, live: isLive, ...(fromHistory ? { fromHistory: true, lastInHistory } : {}), adoptId, ...(answer ? { result: answer } : {}) });
      },
      onIncomplete: () => {},
    });
    try {
      scanner.push(text);
      scanner.flush();
    } catch {
      // Text that is not a stream is not worth a throw: the message stays as it is on screen.
    }
    if (adoptionKey && adoptedCallIds.length) {
      adoptedTextIds.add(adoptionKey);
      if (adoptedTextIds.size > MAX_ADOPTED_TEXT_IDS) {
        adoptedTextIds.delete(adoptedTextIds.values().next().value);
      }
    }
    if (!isLive) return;
    // These calls are read from an already-rendered assistant message, after its original stream ended. Close this
    // recovered batch explicitly; it cannot receive another stream-end event to release the results.
    post({ type: 'adopt-end', adoptId, ids: adoptedCallIds, sessionId });
  }

  // A reply has begun and ended: while one is on its way, nothing is sent through the composer.
  // A reminder queued before it began is dropped: it was armed for a reply the model has already moved past, and
  // delivering it now tells the model its last reply did nothing. The model then does the work again, and does it
  // again on the next turn, which is a chat that never finishes. A reminder armed for the reply that just ended
  // arrives after this point, so it still goes out.
  // A reminder and the sandbox correction are both messages the extension sends by itself. Neither may land on a
  // turn the user has already moved past, so both are dropped when a new reply starts.
  function dropStaleNudges() {
    for (let index = resultQueue.length - 1; index >= 0; index -= 1) {
      const entry = resultQueue[index];
      if (!String(entry.key).startsWith(NUDGE_PREFIX)) continue;
      resultQueue.splice(index, 1);
      releaseResultClaims(entry);
    }
  }

  function streamStarted({ sessionId, path }) {
    dropStaleNudges();
    if (sessionId) currentSession = String(sessionId);
    activeStreams += 1;
    streamEpoch += 1;
    // A reply starting is the turn boundary. Bodies kept for a submit that never came from an earlier reply
    // cannot be delivered into this one without drawing a late user card in the transcript.
    dropStaleResultsFromEarlierTurns();
    lastStreamAt = Date.now();
    post({ type: 'stream-start', sessionId, at: performance.now(), path });
  }

  function streamEnded({ sessionId }) {
    // A site can say a reply is over twice (the terminator row, then the body closing). A count below zero is
    // not "no reply running", it is a sender that never fires again, so it is floored here for every provider.
    if (activeStreams > 0) activeStreams -= 1;
    lastStreamAt = Date.now();
    // The gap between two results exists so a second one does not land while the model is still writing its reply to
    // the first. Once the reply is over there is nothing left to collide with, so the next result need not wait out
    // the rest of the window — measured 2026-11-27: 4.5 s of pure delay after a turn that had already finished.
    if (activeStreams === 0) lastResultAt = 0;
    post({ type: 'stream-end', sessionId });
    pumpResults();
  }

  // What the stream filter reports goes to the content script, stamped with the page's clock when it is a moment
  // the stats line measures.
  function emit(event) { if(event && event.type==='reply-interrupted'){if(event.sessionId && event.sessionId!==currentSession)return;transportInterrupted=true;transportEpoch+=1;activeStreams=0;for(const entry of resultQueue)entry.interrupted=true;}
    lastStreamAt = Date.now();
    // Whether the answer hands the work back to the person is decided here, where the protocol module lives: the
    // content script's world does not load it, and a provider's net half should not have to know the wording. One
    // verdict, read by the correction in content.js.
    const verdict = event && event.type === 'reply-end' && typeof event.answer === 'string' && event.handBack === undefined
      ? { handBack: Protocol.isHandBack(event.answer) }
      : null;
    const payload = verdict ? { ...event, ...verdict } : event;
    if (event.type === 'result-not-submitted') {
      // Only the adapter can prove that its held mutation never reached native send. A timeout after
      // native send is never a release. The response may arrive after the composer wait has ended.
      const active = pageAttempts.get(event.batchKey);
      if (!active || active.attempt !== event.attempt || !active.used || active.entry.releasePending) return;
      const entry = active.entry;
      entry.releasePending = releaseDeliveryPermit(entry).then(ok => {
        if (ok && resultQueue.includes(entry) && entry.deliveryUncertain) {
          entry.deliveryUncertain = entry.interrupted = false;
          for (const id of entry.ids) post({type:'result-retry',id});
          pumpResults();
        }
        return ok;
      });
      return;
    }
    if (event.type === 'result-retryable-refusal') {
      // Arena escalates a 403/429 (e.g. reCAPTCHA v2) by re-calling fetch with the exact same
      // marker message in memory. Re-arm the single in-flight permit once so the retry sends
      // the saved result body instead of tripping the duplicate-permit rejection.
      const active = typeof pageAttempts !== 'undefined' ? pageAttempts.get(event.batchKey) : null;
      if (
        active &&
        active.attempt === event.attempt &&
        active.used &&
        !active.retryConsumed &&
        active.epoch === transportEpoch &&
        active.route === routeOf() &&
        !active.entry.deliveryUncertain &&
        pendingResults.has(event.batchKey)
      ) {
        active.used = false;
        active.retryConsumed = true;
        const waitMs = Number.isFinite(event.waitMs) && event.waitMs > 0 ? event.waitMs : 65000;
        active.retryDeadline = Date.now() + waitMs;
      }
      return;
    }
    if (event.type === 'result-uncertain-batch') {
      const active = typeof pageAttempts !== 'undefined' ? pageAttempts.get(event.batchKey) : null;
      if (active && active.attempt === event.attempt) active.entry.deliveryUncertain = true;
    }
    if (event.type === 'result-settled') {
      const key = event.batchKey;
      const active = pageAttempts.get(key);
      if (!active || active.attempt!==event.attempt || !active.entry.ids.includes(event.id)) return;
      rememberDeliveredResult(event.id);
      if (key && key.split('+').every(id => deliveredResults.has(id))) {
        releaseResultClaims({key, ids: key.split('+')});
        pageAttempts.delete(key);
        const parked = resultQueue.findIndex(entry => entry.key === key && entry.deliveryUncertain);
        if (parked !== -1) {
          resultQueue.splice(parked, 1);
          pumpResults();
        }
      }
      return;
    }
    post(TIMED_EVENTS.has(payload.type) ? { ...payload, at: performance.now() } : payload);
  }

  function base64ToBytes(text) {
    const padding = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
    const bytes = new Uint8Array(Math.floor(text.length / 4) * 3 - padding);
    const SLICE = 1 << 20; // a multiple of 4, so every slice decodes on its own
    let offset = 0;
    for (let start = 0; start < text.length; start += SLICE) {
      const binary = atob(text.slice(start, start + SLICE));
      for (let index = 0; index < binary.length; index += 1) bytes[offset++] = binary.charCodeAt(index);
    }
    return bytes;
  }

  // The files the model asked to read, as the page would get them from its file dialog.
  function makeTransfer(files) {
    const transfer = new DataTransfer();
    for (const file of files) transfer.items.add(new File([base64ToBytes(file.data)], file.name, { type: file.mime }));
    return transfer;
  }

  function filesOf(results) {
    return results.map((result) => result && result.attachment).filter(Boolean).slice(0, MAX_ATTACHED_FILES);
  }

  // ---- Sending results through the page's own composer ---------------------------------------

  // A site may use a textarea or a rich editor. Claude uses the latter, so both are handled here; the
  // provider's own UI half says where the composer is, and this only reads and writes it.
  const isTextarea = (area) => Boolean(area && area.tagName === 'TEXTAREA');
  let localToolWorkPending = false;
  let localToolWorkSessionId = '';
  let toolWorkObserver = null;
  let toolWorkCheckTimer = null;

  function composerText(area) {
    if (!area) return '';
    return isTextarea(area) ? area.value : (area.innerText || area.textContent || '');
  }

  function findComposer() {
    const visible = (area) => area.getClientRects().length > 0;
    // The site's own composer, marked by the provider when the page keeps more than one textarea. Arena has a
    // reCAPTCHA box and a one-character trap, and the last visible textarea is one of those, not the message box.
    const marked = document.querySelector('[data-dsx-composer]');
    if (marked && visible(marked)) return marked;
    // Arena draws a reCAPTCHA response box and a one-character trap alongside its message box. Neither is the
    // composer, and both can be the last visible textarea on a fresh tab, so textareas matching a captcha or trap
    // shape are dropped here and the search falls through to the contenteditable composer the site actually uses.
    const captchaShape = /recaptcha|captcha|g-recaptcha|honeypot|trap/i;
    const textareas = [...document.querySelectorAll('textarea')].filter(
      (area) => visible(area) && !captchaShape.test(`${area.id || ''} ${area.name || ''} ${(area.getAttribute && area.getAttribute('aria-label')) || ''}`),
    );
    if (textareas.length) return textareas[textareas.length - 1];
    const editables = [...document.querySelectorAll('[contenteditable="true"]')]
      .filter((area) => visible(area) && !area.closest('[data-dsx-ui]'));
    const preferred = editables.filter((area) => area.getAttribute('role') === 'textbox' || area.closest('form, fieldset') || area.hasAttribute('data-testid'));
    return (preferred.length ? preferred[preferred.length - 1] : editables[editables.length - 1]) || null;
  }

  // Arena's agent surface answers a finished task with "Was this task successful?" and keeps its composer behind that
  // card. "Keep working" is the way past it — the same button a person presses to carry on — and a result that cannot
  // be typed has nowhere to go. A provider that knows its own label answers through net.openComposer; the label below
  // is the fallback for a page that draws the same card without one.
  function openBlockedComposer() {
    if (net && typeof net.openComposer === 'function') {
      try {
        if (net.openComposer()) return true;
      } catch {
        // A provider that cannot answer falls through to the generic label.
      }
    }
    const button = [...document.querySelectorAll('button, [role="button"]')]
      .find((node) => {
        const label = [node.getAttribute && node.getAttribute('aria-label'), node.innerText, node.textContent]
          .filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
        const visible = typeof node.getClientRects !== 'function' || node.getClientRects().length > 0;
        return visible && /\bkeep working\b/i.test(label);
      });
    if (!button) return false;
    button.click();
    return true;
  }

  function stopToolWorkObserver() {
    if (toolWorkObserver) toolWorkObserver.disconnect();
    toolWorkObserver = null;
    if (toolWorkCheckTimer !== null) clearTimeout(toolWorkCheckTimer);
    toolWorkCheckTimer = null;
  }

  function checkPendingToolWorkComposer() {
    toolWorkCheckTimer = null;
    if (!localToolWorkPending) return;
    if (localToolWorkSessionId && currentSession && localToolWorkSessionId !== currentSession) return;
    if (localToolWorkSessionId && !currentSession && !routeOf().includes(localToolWorkSessionId)) return;
    openBlockedComposer();
  }

  // Arena can show its task-completion card before local commands finish. The result sender used to look for
  // Keep working only after a result had been queued, so a blocked composer could prevent that very result from
  // ever being sent. Watch only while the content script reports outstanding local tool work.
  function setLocalToolWorkPending({ pending = false, sessionId } = {}) {
    localToolWorkPending = pending === true;
    localToolWorkSessionId = localToolWorkPending && typeof sessionId === 'string' ? sessionId : '';
    stopToolWorkObserver();
    if (!localToolWorkPending) return;
    checkPendingToolWorkComposer();
    if (typeof MutationObserver !== 'function') return;
    const target = document.documentElement || document.body;
    if (!target) return;
    toolWorkObserver = new MutationObserver(() => {
      if (!localToolWorkPending) {
        stopToolWorkObserver();
      } else if (toolWorkCheckTimer === null) {
        toolWorkCheckTimer = setTimeout(checkPendingToolWorkComposer, 100);
      }
    });
    toolWorkObserver.observe(target, { childList: true, subtree: true, characterData: true });
  }

  function visibleComposer(area) {
    if (!area || area.isConnected === false) return false;
    try {
      return typeof area.getClientRects !== 'function' || area.getClientRects().length > 0;
    } catch {
      return false;
    }
  }

  function setComposerValue(area, value) {
    let target = visibleComposer(area) ? area : findComposer();
    if (!target) return null;
    if (isTextarea(target)) {
      nativeTextareaValue.call(target, value);
      target.dispatchEvent(new Event('input', { bubbles: true }));
      return target;
    }
    let selected = false;
    for (let attempt = 0; attempt < 2 && !selected; attempt += 1) {
      try {
        if (target.isConnected === false) throw new Error('composer was detached');
        target.focus();
        const selection = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(target);
        if (!selection) throw new Error('page selection is unavailable');
        selection.removeAllRanges();
        selection.addRange(range);
        selected = true;
      } catch {
        // The page can replace its ProseMirror node between locating it and selecting its contents. Reacquire once;
        // never let a Range/Selection exception escape pumpResults and strand the result marker in the editor.
        const fresh = findComposer();
        if (!fresh) return null;
        target = fresh;
        if (attempt > 0) {
          // Selection can remain unavailable even when the editor is live. Use the same input-event fallback as a
          // failed execCommand so a marker is never left behind merely because the page rejected addRange().
          if (!visibleComposer(target)) return null;
          try {
            target.textContent = value;
            target.dispatchEvent(new Event('input', { bubbles: true }));
            return target;
          } catch {
            return null;
          }
        }
      }
    }
    if (!selected) return null;
    let changed = false;
    try {
      changed = value ? document.execCommand('insertText', false, value) : document.execCommand('delete', false);
    } catch {
      changed = false;
    }
    if (!changed) {
      target.textContent = value;
      target.dispatchEvent(new Event('input', { bubbles: true }));
    }
    // A rich editor can take the insert and keep what was already there, which sends the marker twice in one message
    // — measured 2026-11-23 on Gemini, where the user's turn read `dsx-result:… dsx-result:…`. What the composer
    // holds is what goes out, so it is read back and replaced outright when it is not what was asked for.
    if (value && composerText(target).trim() !== String(value).trim()) {
      try {
        target.textContent = value;
        target.dispatchEvent(new Event('input', { bubbles: true }));
      } catch {
        // A composer that refuses this too is reported by the caller, which waits for the text it can see.
      }
    }
    return target;
  }

  function restoreComposerDraft(area, draft, marker) {
    const currentArea = findComposer() || area;
    const currentText = composerText(currentArea).trim();
    if (!currentText || currentText === marker) {
      const restoredArea = setComposerValue(currentArea, draft);
      if (restoredArea) restoredArea.removeAttribute('data-dsx-sending');
    }
    if (area) area.removeAttribute('data-dsx-sending');
    if (currentArea && currentArea !== area) currentArea.removeAttribute('data-dsx-sending');
  }

  function pressEnter(area) {
    area.focus();
    for (const type of ['keydown', 'keypress', 'keyup']) {
      area.dispatchEvent(
        new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }),
      );
    }
  }

  // The send button, for when Enter does not send. A provider that knows where its button is says so.
  // A plain .click() is enough for a handler on click, and nothing at all for one that listens for a press. Arena\'s
  // agent surface takes the marker and does nothing with it, which is what a marker left in the composer looks like.
  function pressButton(button) {
    if (!button) return false;
    // `view` is the window the event belongs to. This file has no `root` in scope: the reference threw before
    // anything was dispatched, so the button was never pressed at all (measured 2026-11-23).
    const options = { bubbles: true, cancelable: true, view: window, button: 0 };
    try {
      button.dispatchEvent(new PointerEvent('pointerdown', options));
    } catch {}
    button.dispatchEvent(new MouseEvent('mousedown', options));
    try {
      button.dispatchEvent(new PointerEvent('pointerup', options));
    } catch {}
    button.dispatchEvent(new MouseEvent('mouseup', options));
    button.click();
    return true;
  }

  // A marker that was never submitted is saved by the page as a draft and comes back with the next load, so the user
  // sees `dsx-result:...` in their composer. It is ours and means nothing to them, so it is cleared.
  function clearStrandedMarker() {
    const area = findComposer();
    if (!area) return;
    const text = composerText(area).trim();
    // A batched result is `dsx-result:<id>+<id>`. The old pattern stopped at the plus, so the marker
    // a batch leaves behind was never recognised and sat in the composer until someone sent it.
    const match = /^dsx-result:([\w+-]+)$/.exec(text);
    if (!match) return;
    // A marker the hook is still waiting on is not stranded: it is the only place the page can
    // submit that result from, and clearing it would turn a slow submit into a lost one.
    const key = match[1];
    if (pendingResults.has(key) || deferredResults.has(key) || staleResults.has(key)) return;
    setComposerValue(area, '');
  }

  function clickSendButton(area) {
    const own = net && typeof net.findSendButton === 'function' ? net.findSendButton(area) : null;
    if (own) {
      own.click();
      return true;
    }
    // A provider that names its own send button has answered: there is none to press right now. Guessing at the last
    // button of the composer is how a Stop control gets pressed instead — Arena draws one control for both jobs and
    // relabels it "Stop generation" while a run is live, so the button the guess lands on is the one that kills the
    // run. Nothing is better than that: the caller falls back to the keyboard, and waits if that does nothing.
    if (net && typeof net.findSendButton === 'function') return false;
    const scope = area.closest('form') || area.parentElement?.parentElement?.parentElement;
    const buttons = scope ? [...scope.querySelectorAll('button, [role="button"]')] : [];
    const button = buttons[buttons.length - 1];
    if (button) {
      button.click();
      return true;
    }
    return false;
  }

  async function submitComposer(area, attempt, sinceEpoch = streamEpoch) {
    // A dispatched click may submit late. Never follow it with another action.
    if (net && typeof net.preferSendButton === 'function' && net.preferSendButton(area) && clickSendButton(area)) return;
    if (attempt < ENTER_ATTEMPTS) pressEnter(area);
    else clickSendButton(area);
  }

  // How long after a message is sent the page is given to clear the files from its composer.
  const CHIP_RELEASE_MS = 2500;
  const chipHider = ChipHider.createChipHider({ getArea: findComposer });

  // A page that has drawn its composer but is still hydrating keeps its send button disabled with text in the box:
  // the framework has not taken the value into its state, so pressing does nothing and the result dies in a timeout.
  // The button is what says the page is listening, so the sender waits for it and sets the value again once it is.
  async function waitForSendable(area, deadline) {
    if (typeof net.findSendButton !== 'function') return true;
    const requireButton = typeof net.preferSendButton === 'function' && net.preferSendButton(area);
    const buttonDeadline = requireButton ? Math.min(deadline, Date.now() + 8000) : deadline;
    const FLUSH_DISABLED_MS = 150;
    const FLUSH_MISSING_MS = 500;
    const FLUSH_REPEAT_MS = 500;
    let disabledSince = 0;
    let missingSince = 0;
    let lastFlushAt = 0;
    const flushPendingRender = () => {
      if (!area || area.isConnected === false || typeof area.dispatchEvent !== 'function') return;
      try {
        const Ctor = typeof FocusEvent === 'function' ? FocusEvent : (typeof Event === 'function' ? Event : null);
        if (Ctor) area.dispatchEvent(new Ctor('focusin', { bubbles: true }));
      } catch {}
    };
    for (;;) {
      const button = net.findSendButton(area);
      const disabled = Boolean(button && (button.disabled || (button.getAttribute && button.getAttribute('aria-disabled') === 'true')));
      const now = Date.now();
      if (button) {
        if (missingSince) {
          missingSince = 0;
          lastFlushAt = 0;
        }
        if (!disabled) return true;
        if (now >= deadline) return false;
        if (!disabledSince) disabledSince = now;
        // A framework whose async form validation resolves on a low-priority render lane (e.g. React 19 + Next.js
        // behind a stuck transition lane on Arena Direct Chat) can leave the send button mounted-but-disabled even
        // after the composer holds the marker until a discrete event flushes the pending render. A bubbling focusin
        // on the composer triggers that flush without stealing focus, blurring the editor, or mutating text.
        if (now - disabledSince >= FLUSH_DISABLED_MS && (!lastFlushAt || now - lastFlushAt >= FLUSH_REPEAT_MS)) {
          lastFlushAt = now;
          flushPendingRender();
        }
      } else {
        if (disabledSince) {
          disabledSince = 0;
          lastFlushAt = 0;
        }
        if (!requireButton) return true;
        if (now >= buttonDeadline) return false;
        if (!missingSince) missingSince = now;
        if (now - missingSince >= FLUSH_MISSING_MS && (!lastFlushAt || now - lastFlushAt >= FLUSH_REPEAT_MS)) {
          lastFlushAt = now;
          flushPendingRender();
        }
      }
      await delay(COMPOSER_POLL_MS);
    }
  }

  const deliveryPermits=new Map();
  const pageAttempts = new Map();
  let deliveryPermitSeq = 0;
  function askDelivery(message, finish) {
    return new Promise(resolve => {
      const requestId = 'delivery-' + (++deliveryPermitSeq);
      const timer = setTimeout(() => { deliveryPermits.delete(requestId); resolve(false); },10000);
      deliveryPermits.set(requestId,{finish(answer) {
        clearTimeout(timer); deliveryPermits.delete(requestId); resolve(finish(answer));
      }});
      post({...message,requestId});
    });
  }
  function requestDeliveryPermit(entry) {
    const epoch=transportEpoch,route=routeOf();
    entry.attempt = null;
    return askDelivery({type:'delivery-prepare',deliveryEpoch:epoch,route,key:entry.key,ids:entry.ids,
      sessionId:entry.sessionId,body:pendingResults.get(entry.key),hasFiles:entry.hadFiles===true,confirmed:entry.retryConfirmed===true},answer=>{
      if (!answer.ok || !Number.isSafeInteger(answer.attempt) || answer.attempt < 1 || !answer.conversationId) {
        entry.permitError = answer.error || 'No valid delivery permit was received.';
        return false;
      }
      entry.attempt=answer.attempt;
      if (answer.deliveryEpoch!==epoch || transportEpoch!==epoch || routeOf()!==route || transportInterrupted) {
        return releaseDeliveryPermit(entry).then(()=>false);
      }
      entry.pressed=false; entry.releasePending=null; entry.permitError=null;
      pageAttempts.set(entry.key,{entry,attempt:entry.attempt,conversationId:answer.conversationId,epoch,route});
      return true;
    });
  }
  function releaseDeliveryPermit(entry) {
    return askDelivery({type:'delivery-release',key:entry.key,attempt:entry.attempt},answer=>{
      if (!answer.ok) { entry.permitError=answer.error; return false; }
      if (pageAttempts.get(entry.key)?.attempt===entry.attempt) pageAttempts.delete(entry.key);
      return true;
    });
  }
  function finishDeliveryPermit(message){deliveryPermits.get(message.requestId)?.finish(message);}
  async function sendThroughComposer(entry) { const deliveryEpoch = entry.transportEpoch ?? transportEpoch; const deliveryRoute=entry.route ?? routeOf();
    const durable=typeof config!=='undefined' && config.durableDelivery;
    const notPressed=async()=>({interrupted:true,uncertain:durable ? !await releaseDeliveryPermit(entry) : false});
    if(durable){if(!await requestDeliveryPermit(entry))return {uncertain:true,interrupted:true};entry.retryConfirmed=false;}
    const deadline = Date.now() + SEND_TIMEOUT_MS;
    const marker = `${Protocol.RESULT_MARKER_PREFIX}${entry.key}`;
    let attempt = 0;
    let accepted = false;
    while (Date.now() < deadline) { if(transportInterrupted || deliveryEpoch!==transportEpoch || deliveryRoute!==routeOf())return notPressed();
      if (!pendingResults.has(entry.key)) return { accepted: true, delivered: consumedKeys.has(entry.key) };
      let area = findComposer();
      // The card that ends an agent task leaves the composer in the page but inert, so the card is answered first:
      // typing into a composer behind that card presses a dead button. The look is paid for only when it can help —
      // no composer at all, or a provider that says it has such a card — so the sites without one are unchanged.
      const worthLooking = !area || (net && typeof net.openComposer === 'function');
      if (worthLooking && openBlockedComposer()) {
        // Remembered for the retry below: the card is gone by then, so asking again finds nothing and the queue
        // would fall back to the four-second wait for a page that is not busy at all.
        entry.cardAnswered = true;
        await delay(COMPOSER_POLL_MS);
        area = findComposer() || area;
      }
      // Typing needs a page that is not writing a reply. The stream counter is the signal: it is zero while a turn
      // waits on a tool, which is exactly when its result has to go in. The Stop control is not a signal here — Arena
      // draws it for the whole live turn, tool wait included — so believing it blocked every result until the run
      // ended, and the run could not end without the result. The counter ends a tool turn when the tag is read, and
      // the settle makes that accurate.
      if (!accepted && area && activeStreams === 0) {
        const held = composerText(area);
        const draft = held === marker ? '' : held;
        area.setAttribute('data-dsx-sending', '');
        // A retry that types the marker again into a composer that already holds it sends it twice in one message —
        // measured 2026-11-23 on Gemini, where the stored turn read `dsx-result:… dsx-result:…`, no longer matched the
        // marker, and the result body never went out. When it is already there, only the press is missing.
        const writtenArea = held === marker ? area : setComposerValue(area, marker);
        if (!writtenArea) {
          area.removeAttribute('data-dsx-sending');
          await delay(SEND_RETRY_MS);
          continue;
        }
        if (writtenArea !== area) area.removeAttribute('data-dsx-sending');
        area = writtenArea;
        area.setAttribute('data-dsx-sending', '');
        await delay(40);
        // A rerender can replace the editor during the short hydration wait. Use the new live node when it carries
        // the marker; if it is still empty, restore the marker there before pressing anything.
        if(deliveryRoute!==routeOf())return notPressed(); const currentArea = findComposer();
        if (currentArea && currentArea !== area) {
          area.removeAttribute('data-dsx-sending');
          area = currentArea;
          area.setAttribute('data-dsx-sending', '');
          if (composerText(area) !== marker) {
            const refreshedArea = setComposerValue(area, marker);
            if (!refreshedArea) {
              area.removeAttribute('data-dsx-sending');
              await delay(SEND_RETRY_MS);
              continue;
            }
            if (refreshedArea !== area) area.removeAttribute('data-dsx-sending');
            area = refreshedArea;
            area.setAttribute('data-dsx-sending', '');
          }
        }
        // Still disabled means the page has not taken the text yet; pressing now is a click on a dead button.
        const sendable=await waitForSendable(area,deadline);if(deliveryRoute!==routeOf())return notPressed();if(!sendable){
          if(deliveryRoute===routeOf())restoreComposerDraft(area,draft,marker);
          return durable ? notPressed() : false;
        }
        if(transportInterrupted || deliveryEpoch!==transportEpoch){restoreComposerDraft(area,draft,marker);return notPressed();}
        if (net && typeof net.preferSendButton === 'function' && net.preferSendButton(area) && typeof net.findSendButton === 'function') {
          const readyButton = net.findSendButton(area);
          if (!readyButton || readyButton.disabled || (readyButton.getAttribute && readyButton.getAttribute('aria-disabled') === 'true')) {
            if (deliveryRoute === routeOf()) restoreComposerDraft(area, draft, marker);
            return durable ? notPressed() : false;
          }
        }
        const pressEpoch = streamEpoch;
        entry.pressed = true;
        submitComposer(area, attempt, pressEpoch);
        attempt += 1;
        // A composer can clear optimistically before its submit handler reaches fetch. Keep the result queued for a
        // short handoff window after it clears; otherwise a deferred submit sees a stale marker and sends "expired".
        // If the marker remains, the longer wait below still prevents duplicate Enter presses during proof of work.
        let waited = 0;
        while (waited < ACCEPT_WAIT_MS && pendingResults.has(entry.key)) {
          if (composerText(area) !== marker) {
            const handoffStart = Date.now();
            let handoffWaited = 0;
            const currentAttempt = () => (typeof pageAttempts !== 'undefined' ? pageAttempts.get(entry.key) : null);
            const handoffLimit = () => {
              const attempt = currentAttempt();
              if (!attempt) return RESULT_HANDOFF_GRACE_MS;
              let limit = attempt.used ? Math.max(RESULT_HANDOFF_GRACE_MS, 25000) : Math.max(RESULT_HANDOFF_GRACE_MS, 5000);
              if (attempt.retryDeadline) {
                limit = Math.max(limit, Math.max(0, attempt.retryDeadline - handoffStart) + 2000);
              }
              if (attempt.handoffDeadline) {
                limit = Math.max(limit, Math.max(0, attempt.handoffDeadline - handoffStart));
              }
              return limit;
            };
            while (handoffWaited < handoffLimit() && pendingResults.has(entry.key) && !entry.deliveryUncertain && !entry.releasePending) {
              await delay(COMPOSER_POLL_MS);
              handoffWaited += COMPOSER_POLL_MS;
            }
            break;
          }
          await delay(COMPOSER_POLL_MS);
          waited += COMPOSER_POLL_MS;
        }
        // A substituted marker still waits for the worker to persist a matching receipt.
        if(deliveryRoute===routeOf())restoreComposerDraft(area,draft,marker);
        if(!pendingResults.has(entry.key))return {accepted:true,delivered:consumedKeys.has(entry.key)};
        if (entry.releasePending) return {interrupted:true, uncertain:!await entry.releasePending};
        return { uncertain: true, interrupted: true };
      } else {
        await delay(SEND_RETRY_MS);
      }
    }
    // The deadline expired without a press. Return to prepared only after storage confirms release.
    return durable ? notPressed() : { accepted, delivered: accepted || consumedKeys.has(entry.key) };
  }

  // ---- One reply, one message ------------------------------------------------------------------------------------
  // A reply's calls answer at their own speed, so their results arrive one at a time. Each carries the reply it
  // belongs to and its place in that reply; the answers are gathered into the entry already queued for that reply,
  // and the body is rebuilt in the order the model wrote the calls. The entry goes out when every call of the reply
  // has answered, or when the batch window has run out from the first answer, whichever happens first. An answer
  // that arrives after its entry went out is its own entry, marked as a follow-up.
  // How many characters of body this site will take. The prompt wrapper is added to the same message, so it comes off
  // the ceiling first — a site whose composer is `maxLength="8192"` refuses the whole message otherwise, with a line
  // where the answer should be. Measured once per config: the environment does not change between results, and 200
  // characters are held back for the plan flags, which are not part of the measurement.
  let wrapChars = 0;
  function messageBudget() {
    const cap = Number(config.maxMessageChars) || 0;
    if (!cap) return Protocol.MAX_MODEL_OUTPUT_CHARS;
    if (!wrapChars) {
      wrapChars = Protocol.injectPrompt('', config.env, { full: false }).length + 200;
    }
    return Math.max(600, cap - wrapChars);
  }

  function batchBody(entry) {
    const ordered = entry.results.slice().sort((a, b) => (Number(a.index) || 0) - (Number(b.index) || 0));
    if (!ordered.length) return '';
    // A correction is not a result. Wrapped in a result block it reads as a tool output, and this site's agent
    // answered it as one — "I can't execute those tags or read local paths from this chat", measured 2026-11-27, right
    // after reading it. Sent as plain text it arrives as the person's own words, which is what it is.
    if (ordered.length === 1 && ordered[0].plain === true) return String(ordered[0].output || '');
    const followUp = entry.followUp === true;
    if (ordered.length === 1) return Protocol.buildResultMessage({ ...ordered[0], followUp }, messageBudget());
    return Protocol.buildResultBatch(ordered, messageBudget(), { followUp });
  }

  function rememberServedTurn(turnId) {
    servedTurns.add(turnId);
    while (servedTurns.size > MAX_SERVED_TURNS) servedTurns.delete(servedTurns.values().next().value);
  }

  function isResultInFlight(id) {
    const k = claimedResults.get(id);
    return Boolean(k) && (pendingResults.has(k) || resultQueue.some((e) => e && e.key === k));
  }

  function enqueueTurnResults({ results, sessionId, turnId, remaining = 0, deliveryEpoch = transportEpoch }) { if(deliveryEpoch!==transportEpoch)return;
    const seen = new Set();
    const fresh = (Array.isArray(results) ? results : []).filter((result) => {
      if (!result || typeof result.id !== 'string' || !result.id) return false;
      if (seen.has(result.id)) return false;
      seen.add(result.id);
      if (result.retry === true) {
        if (isResultInFlight(result.id)) return false;
        claimedResults.delete(result.id);
        return !deliveredResults.has(result.id);
      }
      return !claimedResults.has(result.id) && !deliveredResults.has(result.id);
    });
    if (!fresh.length) return;
    const stamp = typeof turnId === 'string' && turnId ? turnId : `solo-${Date.now()}`;
    const served = servedTurns.has(stamp);
    const existing = served ? null : resultQueue.find((entry) => entry.turnId === stamp && entry.transportEpoch === deliveryEpoch && entry.sessionId === sessionId);
    const entry = existing || { transportEpoch: deliveryEpoch, route: routeOf(), turnId: stamp, key: '', results: [], files: [], sessionId, followUp: served, queuedAt: Date.now() };
    const previousKey = entry.key;
    const start = entry.results.length;
    fresh.forEach((result, offset) => {
      const given = Number(result.index);
      entry.results.push({ ...result, index: Number.isFinite(given) && given > 0 ? given : start + offset + 1 });
    });
    entry.ids = entry.results.map((result) => result.id);
    entry.key = entry.ids.join('+');
    const attachments = filesOf(fresh);
    if (attachments.length) entry.files = (entry.files || []).concat(attachments).slice(0, MAX_ATTACHED_FILES);
    for (const result of fresh) if (MUTATING_TOOLS.has(result.tool)) mutatingResults.add(result.id);
    trimRecent(mutatingResults, MAX_DELIVERED_RESULTS);
    if (previousKey && previousKey !== entry.key) {
      deferredResults.delete(previousKey);
      pendingResults.delete(previousKey);
      for (const id of entry.ids) if (claimedResults.get(id) === previousKey) claimedResults.delete(id);
    }
    for (const id of entry.ids) claimedResults.set(id, entry.key);
    if (!existing) {
      deliveriesSinceReminder += 1;
      entry.withReminder = Protocol.resultReminderDue(deliveriesSinceReminder);
    }
    pendingResults.set(entry.key, Protocol.injectPrompt(batchBody(entry), config.env, {
      full: false,
      reminder: entry.withReminder !== false,
      envelope: entry.withReminder === false,
      ...planFlags(sessionId),
    }));
    if (served) rememberServedTurn(stamp);
    // The deadline starts with the first answer, not the last, so one slow call cannot hold the others.
    if (!entry.deadline) {
      const window = Number.isFinite(config.batchWindowMs) ? config.batchWindowMs : DEFAULT_BATCH_WINDOW_MS;
      entry.deadline = Date.now() + window;
    }
    const wait = Number(remaining) > 0 ? Math.max(0, entry.deadline - Date.now()) : 0;
    entry.waiting = wait > 0;
    if (!existing) resultQueue.push(entry);
    if (wait > 0) {
      setTimeout(() => {
        if(entry.transportEpoch!==transportEpoch)return; entry.waiting = false;
        pumpResults();
      }, wait);
    }
    pumpResults();
  }


    function retryUncertain(message) {    if(message.confirmed!==true || message.deliveryEpoch!==transportEpoch || transportInterrupted)return false;    const entry=resultQueue.find(e=>e.deliveryUncertain && e.interrupted && e.transportEpoch===transportEpoch && e.route===routeOf() && e.ids.includes(message.id));    if(!entry)return false;    entry.retryConfirmed=true;    entry.interrupted=false;    entry.deliveryUncertain=false;    pumpResults();    return true;  }
function restoreDelivery(message) {if(!config.durableDelivery||message.confirmed!==true||message.deliveryEpoch!==transportEpoch||transportInterrupted)return false;if(typeof message.key!=='string'||!message.key||typeof message.body!=='string'||!message.body||!Array.isArray(message.ids)||!message.ids.length)return false;if(!message.ids.every(id=>typeof id==='string'&&id)||new Set(message.ids).size!==message.ids.length)return false;const existing=resultQueue.find(entry=>entry.key===message.key);if(existing){if(pendingResults.get(message.key)!==message.body||JSON.stringify(existing.ids)!==JSON.stringify(message.ids))return false;return retryUncertain({...message,id:message.ids.at(0)});};if(pendingResults.has(message.key)||message.ids.some(id=>claimedResults.has(id)||deliveredResults.has(id)))return false;pendingResults.set(message.key,message.body);for(const id of message.ids)claimedResults.set(id,message.key);resultQueue.push({key:message.key,ids:message.ids.slice(),sessionId:message.sessionId,transportEpoch,route:routeOf(),waiting:false,interrupted:false,deliveryUncertain:false,retryConfirmed:true});pumpResults();return true;};
  async function pumpResults() {
    if (pumping || suspended || transportInterrupted) return;
    pumping = true;
    try {
      for (;;) {
        if (suspended || transportInterrupted) break;
        if(resultQueue.some(e=>e.deliveryUncertain && e.transportEpoch===transportEpoch && e.route===routeOf() && pendingResults.has(e.key)))break;
        // A reply whose batch window has not run out is not ready, however much of it has answered.
        const index = resultQueue.findIndex(
          (entry) => entry.transportEpoch === transportEpoch && !entry.waiting && !entry.interrupted &&
            (!entry.sessionId || entry.sessionId === currentSession || routeOf().includes(entry.sessionId)),
        );
        if (index === -1) break;
        // The counter is a guess about the site. Arena ends a run at its review card without closing the stream,
        // and a cancelled reader never reaches the transform's flush, so the count stays at one while the sender —
        // which only types when no stream is open — waits for ever. Seen live: a result sat in the queue for
        // thirteen minutes, and a Direct chat showed a blank "Shell command" card with Stop still on screen.
        //
        // Bytes, not the Stop control, decide whether the run is live: Arena draws that control for the whole
        // turn, tool wait included, so believing it blocked every result until the run ended — and the run could
        // not end without the result. Every chunk (heartbeats included) refreshes lastStreamAt, so a reply that
        // is really being written still wins, while ten seconds of silence means the stream is over or dead.
        if (activeStreams > 0) {
          const quiet = Date.now() - (lastStreamAt || 0);
          if (quiet < RESULT_QUIET_MS) {
            // Nothing is forced here. The wait is re-checked on a timer rather than only when a stream closes,
            // so a site that never reports its end is a short delay rather than a loss.
            scheduleStallCheck(RESULT_QUIET_MS - quiet + 250);
            break;
          }
          // The counter was pinned by a stream that will never report its end: the chat looks alive, answers
          // nothing, and no error is shown anywhere. Tell the content script too — it keeps its own count and
          // its repairs hang off it — otherwise the stall nudge keeps firing after the queue has been freed.
          activeStreams = 0;
          post({ type: 'stream-stall-reset', sessionId: currentSession, quiet });
        }
        const [entry] = resultQueue.splice(index, 1);
        // This reply goes out now, so anything that answers it later is a follow-up.
        if (entry.turnId) rememberServedTurn(entry.turnId);
        // The hook owns this entry from here: it waits for the page, keeps it queued, or reports the failure itself.
        // The sender's own retry must stop now, because it is shorter than a send can take — fifteen seconds against a
        // forty-second deadline — so a send that was merely slow was typed a second time while the first was still
        // running. Seen live: one result id posted twice, and a batch of two re-sent one result at a time. Nothing is
        // claimed as delivered here: every branch below still reports its own outcome.
        for (const id of entry.ids || []) post({ type: 'result-taken', id });
        // Files the model asked to read go into the composer first, so the message that carries the result takes
        // them along. When they cannot be attached the model is told, and the result goes out without them.
        // The page draws them in the composer as if the user had attached them, which is kept out of sight.
        let withFiles = false;
        if (entry.files && entry.files.length) {
          withFiles = true; entry.hadFiles=true;
          chipHider.start(entry.files.map((file) => file.name));
          post({ type: 'attachment-state', ids: entry.ids, state: 'attaching' });
          const attached = await net.attachFiles(entry.files);
          entry.files = null;
          if (!attached.ok && pendingResults.has(entry.key)) {
            pendingResults.set(entry.key, `${pendingResults.get(entry.key)}\n\n${Protocol.buildFileFailure(attached.reason)}`);
          }
        }
        lastSent = { transportEpoch: entry.transportEpoch, route: entry.route, key: entry.key, ids: entry.ids, sessionId: entry.sessionId, body: pendingResults.get(entry.key) };
        const gap = lastResultAt + (Number.isFinite(config.resultGapMs) ? config.resultGapMs : DEFAULT_RESULT_GAP_MS) - Date.now();
        if (gap > 0) { post({type:'delivery-status',stage:'waiting-gap',sessionId:entry.sessionId}); await delay(gap); }
        const delivery = await sendThroughComposer(entry);
        // `interrupted` is what stops the queue picking this entry again, so it is set only for a doubt about
        // what the site did. A send that never left the page — no routable conversation, a route that moved, a
        // body that could not be built — is a retry, and a retry this queue owns: marking it interrupted parked
        // it until a person pressed Send again, which is how one refusal on 2026-12-03 cost a batch its turn.
        if(delivery.interrupted){const doubt=Boolean(delivery.uncertain);entry.deliveryUncertain=doubt;if(withFiles)chipHider.releaseSoon(CHIP_RELEASE_MS);
          // Five tries is about forty seconds of a chat that is still rendering. Past that the entry is
          // parked like any other doubt, because a page that cannot offer its conversation is not a
          // transient any more and the person should decide rather than watch it spin.
          if(!doubt)entry.failedAttempts=(entry.failedAttempts||0)+1;
          entry.interrupted=doubt||entry.failedAttempts>=5;
          entry.deliveryUncertain=entry.interrupted;
          for(const id of entry.ids)post({type:entry.interrupted?'result-uncertain':'result-retry',id,key:entry.key,attempt:doubt?entry.attempt:null,error:entry.permitError || (!doubt && entry.interrupted ? 'Submission never started. Review the page before retrying.' : null)});resultQueue.push(entry);break;} const sent = delivery.delivered;
        if (sent) lastResultAt = Date.now();
        if (withFiles) {
          chipHider.releaseSoon(CHIP_RELEASE_MS);
          post({ type: 'attachment-state', ids: entry.ids, state: 'done' });
        }
        if (!sent) {
          if (delivery.deferred) {
            // The page took the marker out of the composer but has not submitted it yet. The body is kept for that
            // submit, and the deferred deadline reports the failure if it never comes.
            //
            // The queue stops here. A site has one composer: typing the next result's marker now replaces this one,
            // so the page can only ever submit the newest — the first result is lost and the second is sent once
            // while the first's stale body is kept for a submit that can no longer happen. Measured on Arena Agent,
            // where the marker sat in the composer and the next batch was typed over it 250 ms later.
            deferResult(entry);
            await delay(SEND_RETRY_MS);
            break;
          }
          if (delivery.accepted) {
            // A reply that started says the page took the message, yet no provider request consumed the marker. The
            // request was accepted once; re-queueing it would send the marker again on every timeout and can strand
            // a live chat. The body is kept, so a submit that does arrive late still delivers it.
            retainStaleResult(entry);
            releaseResultClaims(entry);
            if (lastSent && lastSent.key === entry.key) lastSent = null;
            for (const id of entry.ids) post({ type: 'result-failed', id });
            await delay(SEND_RETRY_MS);
            continue;
          }
          // The page would not take the message. Usually it wants a captcha it has not put on screen yet, and the
          // send goes nowhere: dropping the result there leaves the chat waiting for an answer that was thrown
          // away, which looks exactly like a model that hung. The result is kept and tried again.
          const since = entry.blockedSince || (entry.blockedSince = Date.now());
          // A caller can shorten the wait — the tests cannot sit here for five minutes — and 0 means give up now.
          const giveUpMs = Number.isFinite(config.blockedGiveUpMs) ? config.blockedGiveUpMs : BLOCKED_GIVE_UP_MS;
          const area = findComposer();
          const draft = area ? composerText(area) : '';
          const typing = Boolean(draft) && !draft.startsWith(Protocol.RESULT_MARKER_PREFIX);
          if (giveUpMs === 0 || Date.now() - since >= giveUpMs) {
            // Same reason as the deadline above: the body outlives the claim, so a marker that goes out later
            // still carries the result rather than telling the model it expired.
            retainStaleResult(entry);
            releaseResultClaims(entry);
            for (const id of entry.ids) post({ type: 'result-failed', id });
          } else if (typing) {
            // The user is writing something. Sending now would take the composer from them.
            resultQueue.unshift(entry);
            await delay(BLOCKED_RETRY_MS);
          } else {
            resultQueue.unshift(entry);
            if (!entry.blockedPosted) {
              entry.blockedPosted = true;
              post({ type: 'result-blocked', ids: entry.ids });
            }
            // A card that was answered is not a page that is busy: the composer unlocks on the next tick, so the
            // retry is due in a moment. Four seconds is what a card costs per attempt otherwise — a read that took
            // 30 ms was delivered 9.4 seconds after it started, and the wait was this.
            const freed = entry.cardAnswered === true || openBlockedComposer();
            await delay(freed ? BLOCKED_OPENED_RETRY_MS : BLOCKED_RETRY_MS);
          }
        }
        await delay(SEND_RETRY_MS);
      }
    } finally {
      pumping = false;
    }
  }

  // Results for another chat wait until the user comes back to it. A result whose marker went out without a submit
  // has its deadline read here too, so nothing new has to be timed and no timer outlives the wait it belongs to.
  // The bodies kept for a late submit are dropped here as well, once they are too old to belong to this turn.
  let lastPath = routeOf();
  let lastStrandedCheck = 0;
  setInterval(() => {
    const here = routeOf();
    if (here !== lastPath) {
      lastPath = here; transportEpoch+=1; post({type:'delivery-generation',deliveryEpoch:transportEpoch});
      // The page has moved, so whatever chat it was showing is no longer the one on screen.
      currentSession = null;
      pumpResults();
    } else if (resultQueue.length) {
      // A retry this queue owns — the send never left the page — has no stream event to wake it. The tick
      // is the wake-up: one call a second, and it returns at once when nothing is eligible.
      pumpResults();
    }
    failDeferredResults();
    // A marker can be left in the composer after its result is long gone — a stopped run, a draft
    // restored from a previous load. It is ours, it means nothing to the user, and pressing Send on
    // it sends a stale result; the sweep keeps that from waiting for the next page load.
    if (Date.now() - lastStrandedCheck > 10000) {
      lastStrandedCheck = Date.now();
      clearStrandedMarker();
    }
    if (staleResults.size) {
      const now = Date.now();
      for (const [key, stale] of [...staleResults]) if (stale.until <= now) staleResults.delete(key);
    }
  }, 1000);

  // What the provider's network half is given, and what it gives back.
  const core = {
    post,
    config,
    parseUrl,
    delay,
    rewritePrompt,
    streamStarted,
    streamEnded,
    streamActivity,
    emit,
    // A provider that knows the answer before it emits can say the verdict itself: on a site where the reply is only
    // ever text, the event's own `answer` can be empty (a row that was already on screen when the send went out), and
    // a verdict computed from an empty string is always "no".
    isHandBack: (text) => Protocol.isHandBack(text),
    makeTransfer,
    findComposer,
    // Whether the hidden prompt may be sent on a surface that runs an agent of its own. One setting, read by every
    // site: Arena gates only its Agent Mode surface, Linear is an agent on every page it has.
    agentToolsEnabled: () => config.agentTools !== false,
    // Whether the site is still writing, for a provider that can tell (Linear watches its conversation, because its
    // answer arrives on a socket nothing can read). content.js keeps it and a provider's ui half answers from it.
    generating: (value) => post({ type: 'generating', value: value === true }),
    // The provider's own prompt shape, used by every message this hook writes itself.
  };
  let net;
  try {
    net = providerNet.install(core);
  } catch (error) {
    // Named here because the site's requests will keep arriving unrewritten: every reply from now on shows its tags.
    post({ type: 'hook-error', stage: 'install', message: String((error && error.message) || error).slice(0, 200) });
    throw error;
  }
  hookInstalled = true;
  // Said once the site's requests are patched, so the content script can tell a working page from one whose hook never
  // loaded. The two look identical from the outside: both draw the model's tags as text and run nothing.
  post({ type: 'hook-ready' });
  // Late enough that the page has drawn its composer and restored whatever draft it kept.
  setTimeout(() => {
    try {
      clearStrandedMarker();
    } catch {
      // A document without a composer — a test harness, a page mid-teardown — has nothing to repair.
    }
  }, 4000);

  // ---- Messages from the content script ------------------------------------------------------

  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data || event.data.source !== 'dsx-content') return;
    const message = event.data; if(typeof message.type==='string' && (message.type.startsWith('send-result') || message.type==='resend-last') && message.deliveryEpoch!==transportEpoch)return;
    if(message.type==='restore-delivery'){restoreDelivery(message);return;}
    if(message.type==='delivery-permit'){finishDeliveryPermit(message);return;}
    if(message.type==='result-settled'){emit(message);return;}
    if (message.type === 'config') {
      config.durableDelivery=message.durableDelivery===true;
      config.env = message.env;
      config.thinking = typeof message.thinking === 'boolean' ? message.thinking : null;
      config.agentTools = message.agentTools !== false;
      config.plan = message.plan === true;
      if (Number.isFinite(message.resultGapMs) && message.resultGapMs >= 0) config.resultGapMs = message.resultGapMs;
      if (Number.isFinite(message.batchWindowMs) && message.batchWindowMs >= 0) config.batchWindowMs = message.batchWindowMs;
      if (Number.isFinite(message.blockedGiveUpMs) && message.blockedGiveUpMs >= 0) config.blockedGiveUpMs = message.blockedGiveUpMs;
      if (Number.isFinite(message.deferredMaxMs) && message.deferredMaxMs >= 0) config.deferredMaxMs = message.deferredMaxMs;
      config.maxMessageChars = Number(message.maxMessageChars) || 0;
      wrapChars = 0;
    } else if (message.type === 'adopt-text') {
      adoptText(message);
    } else if (message.type === 'delete-chats') {
      const ids = Array.isArray(message.ids) ? message.ids.filter((value) => typeof value === 'string' && /^[0-9a-f-]{36}$/i.test(value)) : [];
      if (ids.length) net.deleteChats(message.id, ids);
      else post({ type: 'chats-deleted', id: message.id, ok: false, error: 'no chat' });
    } else if(message.type==='retry-uncertain'){retryUncertain(message);} else if (message.type === 'resend-last') {
      // A result the site refused is sent again. The opening task is not: its chat has to start over.
      if (lastSent && lastSent.transportEpoch === transportEpoch && lastSent.route === routeOf() && lastSent.key && lastSent.body) {
        // Do not race a result that is still waiting for its first send. A consumed marker means the original
        // request reached the provider, so an explicit retry may clear the delivery guard and enqueue it again.
        if ((lastSent.ids || []).some((id) => claimedResults.has(id))) return;
        for (const id of lastSent.ids || []) deliveredResults.delete(id);
        pendingResults.set(lastSent.key, lastSent.body);
        const entry = { transportEpoch: lastSent.transportEpoch, route: lastSent.route, key: lastSent.key, ids: lastSent.ids || [], sessionId: lastSent.sessionId };
        for (const id of entry.ids) claimedResults.set(id, entry.key);
        resultQueue.push(entry);
        pumpResults();
      }
    } else if (message.type === 'suspend') {
      // The site has stopped serving the account. Results already queued stay queued: they are still worth
      // sending once the banner goes, and sending them now only draws the same refusal again.
      suspended = true;
    } else if (message.type === 'resume') {
      suspended = false;
      pumpResults();
    } else if (message.type === 'tool-work-state') {
      setLocalToolWorkPending(message);
    } else if (message.type === 'send-result') {
      const id = message.id;
      if (typeof id !== 'string' || !id) return;
      if (message.force && !claimedResults.has(id)) deliveredResults.delete(id);
      if (claimedResults.has(id) || deliveredResults.has(id)) return;
      // A site with its own ceiling for one message gets a body that fits inside it, not the protocol's default. The
      // prompt wrapper is measured rather than estimated, because it is added to the same message: Google AI Mode's
      // composer is `maxLength="8192"`, and a result that pushes the message past it is refused with "That message is
      // too long. Try shortening it." in place of the answer.
      const body = Protocol.buildResultMessage({ id: message.id, ...message.result }, messageBudget());
      pendingResults.set(id, Protocol.injectPrompt(body, config.env, { full: false, ...planFlags(message.sessionId) }));
      const entry = { transportEpoch, route: routeOf(), key: id, ids: [id], sessionId: message.sessionId, files: filesOf([message.result]) };
      claimedResults.set(id, id);
      resultQueue.push(entry);
      pumpResults();
    } else if (message.type === 'send-results') {
      // Calls answered together share one message, so the model sees them in one turn. The reply the calls belong
      // to travels with them, so a call answering late joins the entry already queued for its reply instead of
      // opening a second message of its own.
      enqueueTurnResults({
        results: message.results,
        sessionId: message.sessionId,
        turnId: message.turnId,
        remaining: message.remaining, deliveryEpoch: message.deliveryEpoch,
      });
    }
  });
})();
