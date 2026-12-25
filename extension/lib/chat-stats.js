// The figures of the stats line under the composer: how many turns and steps a chat took, how long the
// model spent and how fast it wrote, and how many tokens went in and out.
//
// Nothing is invented: when the site reports exact token usage it is shown verbatim; otherwise input and
// output tokens are counted directly from the wire text and shown with a "~" prefix alongside live timing.
(function (root) {
  'use strict';

  const MAX_CHATS = 30;

  function blank(complete) {
    return {
      turns: 0,
      steps: 0,
      toolCalls: 0,
      llmMs: 0,
      ttftMs: 0,
      ttftCount: 0,
      genMs: 0,
      genTokens: 0,
      output: 0,
      reasoning: 0,
      wireInput: 0,
      usage: 0,
      serverInput: null,
      serverOutput: null,
      complete,
    };
  }

  // `store` keeps the figures while the tab lives, so a reload of the page does not lose them:
  // { read() -> object | null, write(object) }.
  function createChatStats({ store = null } = {}) {
    const chats = new Map();
    try {
      const saved = store && store.read();
      if (saved && typeof saved === 'object') for (const [id, chat] of Object.entries(saved)) chats.set(id, { ...blank(false), ...chat });
    } catch {
      // Unreadable figures are simply not used.
    }
    // The request of each chat that is being answered right now.
    const open = new Map();

    function save() {
      if (!store) return;
      while (chats.size > MAX_CHATS) chats.delete(chats.keys().next().value);
      try {
        store.write(Object.fromEntries(chats));
      } catch {
        // Storage can be blocked; the figures then last until the page reloads.
      }
    }

    // The newest chat goes last, so the oldest ones are the ones dropped.
    function touch(id, chat) {
      chats.delete(id);
      chats.set(id, chat);
    }

    return {
      // A message the user wrote. `first` is the opening one, which starts the figures from nothing.
      userTurn(id, first) {
        if (!id) return;
        const chat = first ? blank(true) : chats.get(id) || blank(false);
        chat.turns += 1;
        touch(id, chat);
        save();
      },
      recordInput(id, tokens, isNew) {
        if (!id || !(tokens > 0)) return;
        const chat = chats.get(id) || blank(Boolean(isNew));
        chat.wireInput += Math.round(tokens);
        touch(id, chat);
        save();
      },
      streamStart(id, at) {
        if (id) open.set(id, { start: at, first: null, lastAt: at, liveTokens: 0, liveReasoning: 0 });
      },
      firstToken(id, at) {
        const request = open.get(id);
        if (request && request.first === null) {
          request.first = at;
          request.lastAt = at;
        }
      },
      streamProgress(id, at, tokens, reasoningTokens) {
        const request = open.get(id);
        if (!request) return;
        if (request.first === null && (tokens > 0 || reasoningTokens > 0)) request.first = at;
        if (typeof at === 'number' && at >= (request.lastAt || 0)) request.lastAt = at;
        if (tokens >= 0) request.liveTokens = tokens;
        if (reasoningTokens >= 0) request.liveReasoning = reasoningTokens;
      },
      toolCall(id) {
        if (!id) return;
        const chat = chats.get(id) || blank(false);
        chat.toolCalls += 1;
        touch(id, chat);
        save();
      },
      // `live` is false for a reply the page replays, which was not just written and so is not counted.
      replyEnd(id, at, tokens, live, details = null) {
        const request = open.get(id);
        open.delete(id);
        if (!request || !live) return;
        const chat = chats.get(id) || blank(false);
        const committedTokens = tokens > 0 ? tokens : request.liveTokens || 0;
        const committedReasoning = details && details.reasoningTokens > 0
          ? details.reasoningTokens
          : request.liveReasoning || 0;
        chat.steps += 1;
        chat.llmMs += Math.max(at - request.start, 0);
        chat.output += committedTokens;
        chat.reasoning += committedReasoning;
        if (request.first !== null) {
          chat.ttftMs += Math.max(request.first - request.start, 0);
          chat.ttftCount += 1;
          chat.genMs += Math.max(at - request.first, 0);
          // The first token ends the wait and starts the clock, so the speed counts the ones after it.
          chat.genTokens += Math.max(committedTokens - 1, 0);
        }
        touch(id, chat);
        save();
      },
      // The token total (or structured server usage object) reported by the site.
      usage(id, info) {
        if (!id) return;
        const chat = chats.get(id) || blank(false);
        if (info && typeof info === 'object') {
          const total = Number(info.totalTokens || ((info.promptTokens || 0) + (info.completionTokens || 0))) || 0;
          if (!(total > 0)) return;
          chat.usage = total;
          if (typeof info.promptTokens === 'number') chat.serverInput = info.promptTokens;
          if (typeof info.completionTokens === 'number') chat.serverOutput = info.completionTokens;
          if (typeof info.reasoningTokens === 'number') chat.reasoning = info.reasoningTokens;
          touch(id, chat);
          save();
          return;
        }
        const tokens = Number(info);
        if (!(tokens > 0) || chat.usage === tokens) return;
        chat.usage = tokens;
        touch(id, chat);
        save();
      },
      // The figures to show (including live in-flight output/elapsed), or null before any step starts.
      summary(id) {
        const chat = chats.get(id);
        const request = open.get(id);
        if (!chat && !request) return null;
        if ((!chat || chat.steps === 0) && !request) return null;
        const base = chat || blank(false);
        const liveOut = request ? (request.liveTokens || 0) : 0;
        const liveReason = request ? (request.liveReasoning || 0) : 0;
        const liveLlm = request && request.lastAt > request.start ? Math.max(request.lastAt - request.start, 0) : 0;
        const liveGenMs = request && request.first !== null && request.lastAt > request.first
          ? request.lastAt - request.first
          : 0;
        const liveGenTok = request && request.first !== null ? Math.max(liveOut - 1, 0) : 0;
        const ttftCount = base.ttftCount + (request && request.first !== null ? 1 : 0);
        const ttftMs = base.ttftMs + (request && request.first !== null ? Math.max(request.first - request.start, 0) : 0);
        const totalOut = base.serverOutput !== null ? base.serverOutput : base.output + liveOut;
        const totalReason = base.reasoning + liveReason;
        const totalGenMs = base.genMs + liveGenMs;
        const totalGenTok = base.genTokens + liveGenTok;
        const serverKnownInput = base.serverInput !== null
          ? base.serverInput
          : (base.complete && base.usage > totalOut ? base.usage - totalOut : null);
        const exact = base.serverInput !== null || (base.complete && base.usage > 0);
        const input = serverKnownInput !== null ? serverKnownInput : (base.wireInput > 0 ? base.wireInput : null);
        const context = base.usage > 0
          ? base.usage
          : (base.complete && base.wireInput + totalOut > 0 ? base.wireInput + totalOut : null);
        return {
          turns: base.turns,
          steps: base.steps,
          toolCalls: base.toolCalls,
          generating: Boolean(request),
          llmMs: base.llmMs + liveLlm,
          ttftMs: ttftCount ? ttftMs / ttftCount : null,
          tokensPerSecond: totalGenMs > 0 && totalGenTok > 0 ? totalGenTok / (totalGenMs / 1000) : null,
          output: totalOut,
          reasoning: totalReason,
          input,
          context,
          exact,
        };
      },
    };
  }

  function formatDuration(ms) {
    const seconds = Math.max(0, ms) / 1000;
    if (seconds < 60) return `${seconds.toFixed(1)}s`;
    const minutes = Math.floor(seconds / 60);
    return `${minutes}m ${Math.round(seconds - minutes * 60)}s`;
  }

  // "7 turns · 40 steps · 18 tools | LLM 7m 32s | TTFT avg 9.0s · 42 tok/s | In ~12.4K · Out ~6.8K tok | Ctx ~19.2K / 128K (15%)".
  function formatStats(summary, formatTokens, contextInfo = null) {
    if (!summary) return '';
    const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
    const stepParts = [plural(summary.turns, 'turn'), plural(summary.steps, 'step')];
    if (summary.toolCalls > 0) stepParts.push(plural(summary.toolCalls, 'tool'));
    const parts = [
      stepParts.join(' · '),
      `LLM ${formatDuration(summary.llmMs)}${summary.generating ? ' …' : ''}`,
    ];
    if (summary.ttftMs !== null) {
      const speed = summary.tokensPerSecond ? ` · ${Math.round(summary.tokensPerSecond)} tok/s` : '';
      parts.push(`TTFT avg ${formatDuration(summary.ttftMs)}${speed}`);
    }
    const prefix = summary.exact ? '' : '~';
    const thinkNote = summary.reasoning > 0 ? ` (${formatTokens(summary.reasoning)} think)` : '';
    if (summary.output > 0) {
      parts.push(summary.input !== null
        ? `In ${prefix}${formatTokens(summary.input)} · Out ${prefix}${formatTokens(summary.output)} tok${thinkNote}`
        : `Out ${prefix}${formatTokens(summary.output)} tok${thinkNote}`);
    } else if (summary.input !== null) {
      parts.push(`In ${prefix}${formatTokens(summary.input)} tok`);
    }
    if (contextInfo && typeof contextInfo.used === 'number') {
      const cPrefix = contextInfo.estimated ? '~' : '';
      if (contextInfo.limit > 0) {
        const pct = Math.min(999, Math.round((contextInfo.used / contextInfo.limit) * 100));
        parts.push(`Ctx ${cPrefix}${formatTokens(contextInfo.used)} / ${formatTokens(contextInfo.limit)} (${pct}%)`);
      } else {
        parts.push(`Ctx ${cPrefix}${formatTokens(contextInfo.used)}`);
      }
    }
    return parts.join(' | ');
  }

  const api = { createChatStats, formatStats, formatDuration };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DsxChatStats = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
