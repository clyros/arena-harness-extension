// Finds the tool syntax in the text a model writes and takes it out, whatever site the text comes from. A
// provider feeds it the pieces of a reply as they arrive, and it hands back the text that may be shown plus an
// event for every tool call it finds. What a reply looks like on the wire is the provider's business (see
// providers/*/stream.js); this only knows the tags.
(function (root) {
  'use strict';

  const isNode = typeof module !== 'undefined' && module.exports;
  const Protocol = isNode ? require('./protocol.js') : root.DsxProtocol;

  const OPEN_TAG = new RegExp(`<dsx:(${Protocol.TOOL_NAMES.join('|')})\\b`);

  // Tail of the buffer that may still grow into an opening tag, optionally wrapped in a code fence.
  const TAG_PREFIX = '<(?:d(?:s(?:x(?::[a-z]*)?)?)?)?';
  const HOLD_BACK = new RegExp(
    `(?:(?:^|\\n)[ \\t]*\`{1,3}[\\w-]*[ \\t]*(?:\\r?\\n[ \\t]*)?(?:${TAG_PREFIX})?|${TAG_PREFIX})$`,
  );
  const FENCE_BEFORE_TAG = /(^|\n)[ \t]*`{3,}[\w-]*[ \t]*\r?\n[ \t]*$/;
  const PARTIAL_CLOSE = /<\/?(?:d(?:s(?:x(?::[a-z]*)?)?)?)?$/;
  const STRIPPED_PLACEHOLDER = '[tool call]';

  // Walks text that has already been decided and tracks whether it ends inside an inline code span. A run of one or two
  // backticks toggles the span, a fence of three or more does not, and a newline closes any span still open.
  function advanceCode(state, text) {
    let open = state.open;
    let run = state.run;
    for (const ch of text) {
      if (ch === '`') { run += 1; continue; }
      if (run) { if (run <= 2) open = !open; run = 0; }
      if (ch === '\n') open = false;
    }
    return { open, run };
  }

  // Whether the text so far ends inside a code span, counting a backtick run that is still open at the end.
  function codeNow(state) {
    return state.run > 0 && state.run <= 2 ? !state.open : state.open;
  }

  function sentinel(id) {
    return `\n\n\`\`\`dsx-tool\n${Protocol.SENTINEL_PREFIX}${id}\n\`\`\`\n\n`;
  }

  // ---- Taking tool syntax out of a string that is not a stream --------------------------------
  //
  // The DOM draws an answer as many small spans, and a span can hold any piece of a call: the whole thing, the opening
  // tag alone, or the tail of one. There is no stream to keep a place in, so this is a plain sweep: a finished call
  // goes, and a call whose closing tag never arrived takes the rest of the string with it, because that rest is the
  // model's command, not its answer.
  //
  // It lives here rather than in one provider because both halves of a site need it: the page world reads a body it
  // cannot rewrite, and the extension's world strips what the page has already drawn. Chrome injects a file once per
  // extension, so a provider's stream.js cannot be loaded in both — the shared module can.
  function stripToolTags(text) {
    if (typeof text !== 'string' || !text.includes('<dsx:')) return text;
    let out = '';
    let rest = text;
    for (;;) {
      const open = OPEN_TAG.exec(rest);
      if (!open) return out + rest;
      out += rest.slice(0, open.index);
      const tagEnd = rest.indexOf('>', open.index);
      if (tagEnd === -1) return out;
      // <dsx:todo>…</dsx:todo> is a pair; <dsx:read path="x"/> is finished by its own slash.
      if (rest[tagEnd - 1] === '/') {
        rest = rest.slice(tagEnd + 1);
        continue;
      }
      // The close is matched with room for whitespace: the prompt tells the model a tag with no attributes needs a
      // space before its closing bracket, and it applies that to the closing tag too — `</dsx:mcp >`. A literal
      // search missed it and ran on to the next tag's close, so the body became two calls' worth of text: measured
      // 2026-11-27, "The arguments are not valid JSON: Unexpected non-whitespace character after JSON at position 37".
      const close = new RegExp(`</dsx:${open[1]}\\s*>`, 'i').exec(rest.slice(tagEnd + 1));
      if (!close) return out;
      rest = rest.slice(tagEnd + 1 + close.index + close[0].length);
    }
  }

  // File content must survive exactly, apart from the line breaks around the tags themselves.
  function cleanBody(tool, text) {
    if (tool === 'write' || tool === 'edit') return text.replace(/^\r?\n/, '').replace(/\r?\n$/, '');
    return text.replace(/^\s*\r?\n/, '').replace(/\s+$/, '');
  }

  // mode "call": replaces every tool call with a sentinel. Text between calls is held back until
  // the next call proves it was narration and not output the model made up, and text after the
  // last call is dropped. mode "strip": replaces every tool call with a placeholder (reasoning).
  function createToolScanner({ mode = 'call', nextId, startAfter = false, onOpen, onPartial, onCall, onIncomplete, onReasoningCall } = {}) {
    let buffer = '';
    let state = startAfter ? 'after' : 'text';
    let current = null;
    let held = '';
    let code = { open: false, run: 0 };

    function complete(body) {
      if (mode === 'call') {
        if (onCall) onCall({ ...current, command: cleanBody(current.tool, body) });
        // Text after a command is held back, because the model is describing output it has not seen yet. A task list
        // or a plan runs nothing, so what follows it is the model's answer: held, the page dropped the closing line
        // of a reply whose only tag was the list — measured 2026-12-07, "Bench is warm. Name the next plate." never
        // reached the screen or the answer the repairs read.
        state = current.tool === 'todo' || current.tool === 'plan' ? 'text' : 'after';
      } else {
        // A complete tag in reasoning is not a call, but it is a signal: the model meant to act and put the tag in
        // the wrong part of its reply. Only the stream that owns that decision asks for this callback.
        if (onReasoningCall) onReasoningCall({ tool: current.tool, command: cleanBody(current.tool, body), attributes: current.attributes || {} });
        state = 'text';
      }
      current = null;
    }

    function openCall(source, output) {
      buffer = buffer.slice(source.index + source[0].length);
      state = 'attributes';
      if (mode === 'call') {
        const id = nextId();
        current = { id, tool: source[1] };
        if (onOpen) onOpen(current);
        return output + sentinel(id);
      }
      current = { tool: source[1] };
      return output + STRIPPED_PLACEHOLDER;
    }

    function push(text) {
      buffer += text;
      let output = '';

      for (;;) {
        if (state === 'after') {
          const open = OPEN_TAG.exec(buffer);
          if (!open) {
            const hold = HOLD_BACK.exec(buffer);
            const end = hold ? hold.index : buffer.length;
            code = advanceCode(code, buffer.slice(0, end));
            held += buffer.slice(0, end);
            buffer = buffer.slice(end);
            return output;
          }
          if (mode === 'call' && codeNow(advanceCode(code, buffer.slice(0, open.index)))) {
            const literal = buffer.slice(0, open.index + open[0].length);
            code = advanceCode(code, literal);
            buffer = buffer.slice(literal.length);
            held += literal;
            continue;
          }
          code = advanceCode(code, buffer.slice(0, open.index));
          held += buffer.slice(0, open.index).replace(FENCE_BEFORE_TAG, '$1');
          output += held;
          held = '';
          output = openCall(open, output);
          continue;
        }

        if (state === 'text') {
          const open = OPEN_TAG.exec(buffer);
          if (!open) {
            const hold = HOLD_BACK.exec(buffer);
            const end = hold ? hold.index : buffer.length;
            code = advanceCode(code, buffer.slice(0, end));
            output += buffer.slice(0, end);
            buffer = buffer.slice(end);
            return output;
          }
          if (mode === 'call' && codeNow(advanceCode(code, buffer.slice(0, open.index)))) {
            const literal = buffer.slice(0, open.index + open[0].length);
            code = advanceCode(code, literal);
            buffer = buffer.slice(literal.length);
            output += literal;
            continue;
          }
          code = advanceCode(code, buffer.slice(0, open.index));
          output += buffer.slice(0, open.index).replace(FENCE_BEFORE_TAG, '$1');
          output = openCall(open, output);
          continue;
        }

        if (state === 'attributes') {
          const end = buffer.indexOf('>');
          if (end === -1) return output;
          const source = buffer.slice(0, end);
          current.attributes = Protocol.parseAttributes(source);
          buffer = buffer.slice(end + 1);
          if (source.trimEnd().endsWith('/')) complete('');
          else state = 'command';
          continue;
        }

        // state === 'command'. The same whitespace-tolerant close as the static path: `</dsx:mcp >` is what the
        // model writes when it follows the spacing rule it was given.
        const close = new RegExp(`</dsx:${current.tool}\\s*>`, 'i').exec(buffer);
        if (!close) {
          if (onPartial && current.id) {
            onPartial({ ...current, command: cleanBody(current.tool, buffer.replace(PARTIAL_CLOSE, '')) });
          }
          return output;
        }
        const body = buffer.slice(0, close.index);
        buffer = buffer.slice(close.index + close[0].length);
        complete(body);
      }
    }

    function flush() {
      let output = '';
      if (state === 'text') {
        output = buffer;
      } else if (state === 'after') {
        // Nothing followed the last call, so what was held back is the model's own made-up output.
        held = '';
      } else if (current && mode === 'call') {
        if (current.id && onIncomplete) onIncomplete({ ...current, command: cleanBody(current.tool, buffer) });
      } else if (current && onReasoningCall) {
        // A tag left open in reasoning. It is not a call either, and it is the same signal: the model meant to act
        // and was cut off before it finished writing the tag. Without this the reply ends in silence.
        onReasoningCall({ tool: current.tool, command: cleanBody(current.tool, buffer), attributes: current.attributes || {}, incomplete: true });
      }
      buffer = '';
      state = 'after';
      current = null;
      return output;
    }

    return { push, flush };
  }

  const api = { createToolScanner, stripToolTags };

  if (isNode) module.exports = api;
  else root.DsxToolScanner = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
