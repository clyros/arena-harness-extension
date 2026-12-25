'use strict';

// These tests run the shipped functions against a small DOM. Source-string assertions cannot see the
// regression this file guards: 1.2.2 deleted a complete <dsx:…> block from any prose row adoption had
// not marked, so a row adoption skipped for any reason lost its call. Every test below builds a real
// row, runs the real pass, and reads the row afterwards.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const CONTENT = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'content.js'), 'utf8');

function slice(start, end) {
  const a = CONTENT.indexOf(start);
  assert.ok(a >= 0, `${start} remains in content.js`);
  const b = CONTENT.indexOf(end, a);
  assert.ok(b > a, `${end} remains after ${start}`);
  return CONTENT.slice(a, b);
}

const SOURCE = [
  slice('  // Both passes must agree', '  function adoptRawTags(root) {'),
  slice('  // A block hidden by the display scrub', '  // Where the closing list starts and ends'),
  slice('  function renderedTodoRange(text) {', '  // The same range for any tool block'),
  slice('  function renderedTagRange(text) {', '  // Cut a raw tool block'),
  slice('  function scrubRenderedTags(root) {', '  // A tool round trip can leave the prefix'),
  slice('  const SIGNATURE_ONLY', '  function scrubRenderedTodos(root) {'),
].join('\n') + '\n;this.api = { adoptionPassOpen, adoptionEligibility, renderedTagRange, deleteAutolinkedTodo, visibleRowText, hideTextRange, hideCallText, scrubRenderedTags, hideEmptyAnswerRows };';

let seq = 0;

function text(value) {
  return { nodeType: 3, nodeValue: String(value), parentElement: null, order: ++seq };
}

function matches(el, selector) {
  if (!selector) return false;
  return selector.split(',').some((part) => {
    const sel = part.trim();
    if (sel[0] === '.') return String(el.className || '').split(/\s+/).includes(sel.slice(1));
    if (sel[0] === '[') return Object.keys(el.dataset).length > 0;
    return el.tagName.toLowerCase() === sel.toLowerCase();
  });
}

function flat(root, includeElements) {
  const out = [];
  const walk = (node) => {
    for (const child of node.childNodes || []) {
      if (child.nodeType === 1) {
        if (includeElements) out.push(child);
        walk(child);
      } else {
        out.push(child);
      }
    }
  };
  walk(root);
  return out;
}

function element(tag, className, children) {
  const el = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    className: className || '',
    dataset: {},
    childNodes: [],
    parentElement: null,
    firstChild: null,
    lastChild: null,
    order: ++seq,
    classList: {
      values: new Set((className || '').split(/\s+/).filter(Boolean)),
      contains(name) { return this.values.has(name); },
      add(name) { this.values.add(name); },
    },
    append(child) {
      child.parentElement = el;
      el.childNodes.push(child);
      el.firstChild = el.childNodes[0];
      el.lastChild = el.childNodes[el.childNodes.length - 1];
      return child;
    },
    appendChild(child) { return el.append(child); },
    setAttribute() {},
    querySelectorAll(selector) {
      return flat(el, true).filter((node) => node.nodeType === 1 && matches(node, selector));
    },
    querySelector(selector) { return el.querySelectorAll(selector)[0] || null; },
    closest(selector) {
      let node = el;
      while (node) {
        if (node.nodeType === 1 && matches(node, selector)) return node;
        node = node.parentElement;
      }
      return null;
    },
    contains(other) {
      let node = other;
      while (node) {
        if (node === el) return true;
        node = node.parentElement;
      }
      return false;
    },
    compareDocumentPosition(other) {
      if (el.contains(other)) return 20;
      if (other.contains && other.contains(el)) return 10;
      return other.order > el.order ? 4 : 2;
    },
    matches(selector) { return matches(el, selector); },
  };
  Object.defineProperty(el, 'textContent', {
    get() { return el.childNodes.map((c) => (c.nodeType === 3 ? c.nodeValue : c.textContent)).join(''); },
    set(value) { el.childNodes = []; el.append(text(value)); },
  });
  for (const child of children || []) el.append(child);
  return el;
}

function row(textValue, children) {
  const el = element('div', 'prose', children || [text(textValue)]);
  el._isRow = true;
  return el;
}

function rowFor(node) {
  let current = node;
  while (current) {
    if (current._isRow) return current;
    current = current.parentElement;
  }
  return null;
}

function textsIn(node) {
  if (!node) return [];
  return node.nodeType === 3 ? [node] : flat(node, false);
}

function makeContext(rows) {
  const document = {
    querySelectorAll: () => rows,
    createElement: (tag) => element(tag, ''),
    createTreeWalker(root, whatToShow) {
      const all = flat(root, true);
      const nodes = all.filter((n) => (n.nodeType === 1 ? (whatToShow & 1) : (whatToShow & 4)));
      let at = 0;
      return { nextNode: () => (at < nodes.length ? nodes[at++] : null) };
    },
    createRange() {
      let startNode = null;
      let startOffset = 0;
      let endNode = null;
      let endOffset = 0;
      let removed = '';
      const range = {
        setStart(node, offset) { startNode = node; startOffset = offset; },
        setEnd(node, offset) { endNode = node; endOffset = offset; },
        setStartBefore(node) {
          const first = textsIn(node)[0];
          if (first) { startNode = first; startOffset = 0; }
        },
        setEndAfter(node) {
          const nodes = textsIn(node);
          const last = nodes[nodes.length - 1];
          if (last) { endNode = last; endOffset = last.nodeValue.length; }
        },
        get collapsed() { return startNode === endNode && startOffset === endOffset; },
        extractContents() {
          removed = range._cut();
          const fragment = element('span', '');
          if (removed) fragment.append(text(removed));
          return fragment;
        },
        deleteContents() { range._cut(); },
        insertNode(holder) {
          const source = rowFor(startNode) || rows[0];
          if (source) source.append(holder);
        },
        _cut() {
          const source = rowFor(startNode);
          const all = source ? flat(source, false) : [];
          const from = all.indexOf(startNode);
          const to = all.indexOf(endNode);
          if (!source || from < 0 || to < 0 || to < from) return '';
          if (from === to) {
            const cut = startNode.nodeValue.slice(startOffset, endOffset);
            startNode.nodeValue = startNode.nodeValue.slice(0, startOffset) + startNode.nodeValue.slice(endOffset);
            return cut;
          }
          let cut = startNode.nodeValue.slice(startOffset);
          startNode.nodeValue = startNode.nodeValue.slice(0, startOffset);
          for (let i = from + 1; i < to; i += 1) {
            cut += all[i].nodeValue;
            all[i].nodeValue = '';
          }
          cut += endNode.nodeValue.slice(0, endOffset);
          endNode.nodeValue = endNode.nodeValue.slice(endOffset);
          return cut;
        },
      };
      return range;
    },
  };
  const context = {
    document,
    Node: { DOCUMENT_POSITION_FOLLOWING: 4 },
    NodeFilter: { SHOW_ELEMENT: 1, SHOW_TEXT: 4 },
    rows,
    MESSAGE_SELECTOR: '.prose',
    liveSessions: new Set(['chat-1']),
    liveMessageIds: new Set(),
    liveBoundary: null,
    streamStarts: 3,
    streamsOpen: 1,
    hiddenPlan: null,
    chatSessionId: () => 'chat-1',
    messageIdOf: () => '',
    replyInFlight: () => false,
    isComposerNode: () => false,
    isUserMessageRow: () => false,
    ui: { messages: { selector: '.prose', proseSelector: '.prose' } },
  };
  vm.createContext(context);
  vm.runInContext(SOURCE, context);
  return context;
}

const PROBE = '<dsx:probe>echo x</dsx:probe>';

test('adoptionPassOpen closes on each of the four global bail-outs', () => {
  const rows = [];
  const ctx = makeContext(rows);
  assert.equal(ctx.api.adoptionPassOpen(), true, 'a live chat with a seen reply is open');
  ctx.replyInFlight = () => true;
  assert.equal(ctx.api.adoptionPassOpen(), false, 'replyInFlight');
  ctx.replyInFlight = () => false;
  ctx.streamStarts = 0;
  assert.equal(ctx.api.adoptionPassOpen(), false, 'streamStarts === 0');
  ctx.streamStarts = 3;
  ctx.chatSessionId = () => 'chat-from-history';
  assert.equal(ctx.api.adoptionPassOpen(), false, 'a chat that is not live');
  ctx.chatSessionId = () => 'chat-1';
  ctx.ui.messages.adopt = false;
  assert.equal(ctx.api.adoptionPassOpen(), false, 'a provider that reports its own calls');
});

test('the scrub never deletes a character: textContent keeps the call, visible text does not', () => {
  const r = row(`[sig] ${PROBE} tail`);
  const ctx = makeContext([r]);
  ctx.api.scrubRenderedTags();
  assert.equal(ctx.api.visibleRowText(r), '[sig]  tail', 'the block is no longer drawn');
  assert.match(r.textContent, /<dsx:probe>echo x<\/dsx:probe>/, 'the call is still in textContent for adoption');
  assert.equal(r.querySelectorAll('.dsx-tag-hidden').length, 1, 'exactly one hidden wrapper');
  ctx.api.scrubRenderedTags();
  assert.equal(r.querySelectorAll('.dsx-tag-hidden').length, 1, 'a second pass does not re-wrap the same block');
});

test('a closed adoption pass still hides the tag, and still removes nothing', () => {
  // A reloaded transcript has never seen a live turn, and its stored tags were on screen in full until the next
  // message was sent — measured 2026-11-27. Hiding is display only; adoption is what must stay closed, because that
  // is what would run a call again.
  const r = row(`[sig] ${PROBE}`);
  const ctx = makeContext([r]);
  ctx.streamStarts = 0;
  ctx.api.scrubRenderedTags();
  assert.equal(r.querySelectorAll('.dsx-tag-hidden').length, 1, 'the block is hidden');
  assert.equal(r.textContent, `[sig] ${PROBE}`, 'and not one character was removed');
  assert.ok(!r.dataset.dsxAdopted, 'nothing was adopted');
});

test('a tag-only row in a live reply is recorded as the plan the reply never wrote', () => {
  // Measured 2026-12-07: the model planned its call in the thinking block, the display scrub hid the tag there, and
  // the reply was drawn as the model's badge and its collapsed thought with nothing under them. The reply-end repair
  // has to be able to say what happened, so the row the scrub emptied is remembered with this turn's stamp.
  const r = row(PROBE);
  const ctx = makeContext([r]);
  ctx.api.scrubRenderedTags();
  assert.equal(r.classList.contains('dsx-hidden'), true, 'the row had nothing but the call');
  assert.ok(ctx.hiddenPlan, 'the hidden call is remembered for the reply-end repair');
  assert.equal(ctx.hiddenPlan.tool, 'probe');
  assert.equal(ctx.hiddenPlan.streamStarts, 3, 'stamped with the turn it was seen in');
  assert.equal(ctx.hiddenPlan.row, r, 'the row itself, so adoption can still claim it');
});

test('a tag-only row on a page with no reply open is hidden but not read as a plan', () => {
  const r = row(PROBE);
  const ctx = makeContext([r]);
  ctx.streamsOpen = 0;
  ctx.api.scrubRenderedTags();
  assert.equal(r.classList.contains('dsx-hidden'), true, 'a stored tag is still taken off the screen');
  assert.equal(ctx.hiddenPlan, null, 'but a row from an older reply cannot answer a later one');
});

test('renderedTagRange skips an unclosed opening tag and finds the next complete block', () => {
  const ctx = makeContext([]);
  const text = `plan <dsx:shell timeout="15">still writing ${PROBE} tail`;
  const found = ctx.api.renderedTagRange(text);
  assert.ok(found, 'one stale opening tag no longer hides the rest of the row');
  assert.equal(text.slice(found.start, found.end), PROBE);
});

test('renderedTagRange accepts the escaped result terminator', () => {
  const ctx = makeContext([]);
  const text = 'note <dsx:result id="x" status="ok">body</dsx:result_> after';
  const found = ctx.api.renderedTagRange(text);
  assert.ok(found);
  assert.equal(text.slice(found.start, found.end), '<dsx:result id="x" status="ok">body</dsx:result_>');
});

test('an autolinked dsx:todo is cut by DOM node, keeping the prose before it', () => {
  const r = row('', [
    text('[sig] '),
    element('a', '', [text('dsx:todo')]),
    text('[~] Inspect source\n[ ] Run checks\n[ ] Report\n</dsx:todo>'),
  ]);
  const ctx = makeContext([r]);
  assert.equal(ctx.api.deleteAutolinkedTodo(r), true);
  assert.equal(ctx.api.visibleRowText(r), '[sig] ', 'the autolink, the list and the literal close are gone');
  assert.equal(ctx.api.deleteAutolinkedTodo(r), false, 'a second call finds nothing to cut');
});

test('the autolinked todo shape has no literal opening tag, which is why the old regex missed it', () => {
  const ctx = makeContext([]);
  assert.equal(/<dsx:todo/i.test('[sig] dsx:todo[~] work</dsx:todo>'), false);
  assert.equal(ctx.api.renderedTagRange('[sig] dsx:todo[~] work</dsx:todo>'), null);
});

test('the shipped pass calls the node-based todo scrub', () => {
  const body = slice('  function scrubRenderedTodos(root) {', "  // The site's own notice");
  assert.match(body, /deleteAutolinkedTodo\(row\)/);
  assert.match(body, /renderedTodoRange\(visibleRowText\(row\)\)/);
});

test('several hidden blocks are flat siblings, never nested', () => {
  const r = row(`[sig] ${PROBE} mid ${PROBE} end`);
  const ctx = makeContext([r]);
  ctx.api.scrubRenderedTags();
  const wrappers = r.querySelectorAll('.dsx-tag-hidden');
  assert.equal(wrappers.length, 2, 'both blocks were hidden in one pass');
  for (const w of wrappers) assert.equal(w.parentElement, r, 'each wrapper is a direct child of the row');
  assert.equal(ctx.api.visibleRowText(r), '[sig]  mid  end');
  assert.equal((r.textContent.match(/<dsx:probe>/g) || []).length, 2, 'both calls stay in textContent');
});

test('a self-closing tool call is hidden as one whole block', () => {
  const ctx = makeContext([]);
  const value = 'plan <dsx:read path="a.js"/> tail';
  const found = ctx.api.renderedTagRange(value);
  assert.ok(found);
  assert.equal(value.slice(found.start, found.end), '<dsx:read path="a.js"/>');
});

test('a bare dsx:todo text node is cut, with the close in the same node', () => {
  const r = row('', [text('[sig] dsx:todo[~] work\n[ ] checks\n</dsx:todo>')]);
  const ctx = makeContext([r]);
  assert.equal(ctx.api.deleteAutolinkedTodo(r), true);
  assert.equal(ctx.api.visibleRowText(r), '[sig] ');
});

test('prose that merely mentions dsx:todo is left alone', () => {
  const r = row('', [text('[sig] The dsx:todo tag is internal transport syntax.')]);
  const ctx = makeContext([r]);
  assert.equal(ctx.api.deleteAutolinkedTodo(r), false);
  assert.match(ctx.api.visibleRowText(r), /internal transport syntax/);
});

test('empty and signature-only answer stubs are hidden beside a tool card', () => {
  const wrapper = element('div', '', []);
  wrapper.dataset.chatMessageId = 'm1';
  wrapper.append(element('dsx-card', ''));
  const stub = row('', [text('[sig] ')]);
  const blank = row('', [text('')]);
  const answer = row('', [text('[sig] The checks passed.')]);
  for (const r of [stub, blank, answer]) wrapper.append(r);
  const ctx = makeContext([stub, blank, answer]);
  ctx.api.hideEmptyAnswerRows();
  assert.equal(stub.classList.contains('dsx-hidden'), true);
  assert.equal(blank.classList.contains('dsx-hidden'), true);
  assert.equal(answer.classList.contains('dsx-hidden'), false, 'a real answer is kept');
});

test('a blank row without a tool card is not ours to hide', () => {
  const wrapper = element('div', '', []);
  wrapper.dataset.chatMessageId = 'm2';
  const blank = row('', [text('')]);
  wrapper.append(blank);
  const ctx = makeContext([blank]);
  ctx.api.hideEmptyAnswerRows();
  assert.equal(blank.classList.contains('dsx-hidden'), false);
});

test('a closing tag whose opening half is already hidden is hidden too', () => {
  // Measured live 2026-11-27: the command streamed in fragments, so the scrub hid eight ranges as they arrived and
  // the opening tag went with one of them. The lone `</dsx:shell>` stayed on a line of its own under the answer.
  const r = row('', [
    text('[sig] I will rerun the coverage.'),
    element('p', '', [text('</dsx:shell>')]),
    element('span', 'dsx-tag-hidden', [text('<dsx:shell timeout="120">cmd')]),
  ]);
  const ctx = makeContext([r]);
  assert.equal(ctx.api.hideCallText(r), false, 'the row is not hidden');
  assert.equal(ctx.api.visibleRowText(r).includes('</dsx:shell>'), false, 'the orphan close is not drawn');
  assert.match(ctx.api.visibleRowText(r), /rerun the coverage/, 'the words around it are kept');
});

test('prose that quotes a closing tag is left alone', () => {
  // No call was hidden in this row, so a closing tag here is the model explaining the syntax, not transport residue.
  const r = row('[sig] write </dsx:read> to close it.');
  const ctx = makeContext([r]);
  ctx.api.hideCallText(r);
  assert.match(ctx.api.visibleRowText(r), /<\/dsx:read>/);
});

test('a row that carries an answer keeps its words when its call is taken', () => {
  // Measured live 2026-11-27: a 4,300-character review ended with a 113-character `<dsx:todo>` call, and adoption
  // hid the row whole — the person saw a card and no review.
  const answer = 'The Linear provider has a sensible adapter structure. '.repeat(20);
  const r = row(`[sig] ${answer}<dsx:todo >[x] Map the provider</dsx:todo>`);
  const ctx = makeContext([r]);
  assert.equal(ctx.api.hideCallText(r), false, 'the row is not hidden');
  assert.equal(r.classList.contains('dsx-hidden'), false);
  assert.match(ctx.api.visibleRowText(r), /sensible adapter structure/, 'the answer is still drawn');
  assert.equal(ctx.api.visibleRowText(r).includes('dsx:todo'), false, 'the call is not');
  assert.equal(r.querySelectorAll('.dsx-tag-hidden').length, 1, 'exactly one hidden block');
});

test('a row that is only a call is hidden whole', () => {
  const r = row('<dsx:read path="a.js"></dsx:read>');
  const ctx = makeContext([r]);
  assert.equal(ctx.api.hideCallText(r), true);
  assert.equal(r.classList.contains('dsx-hidden'), true);
});

test('adoption hides the call, not the row', () => {
  const body = slice('  function adoptRawTags(root) {', "  // True when a row's text is our marker");
  assert.match(body, /hideCallText\(row\);/, 'both adoption branches ask for the call to be hidden');
  assert.doesNotMatch(body, /row\.classList\.add\('dsx-hidden'\)/, 'and never hide the row themselves');
});

test('every reconnect path shares one paced retry and reads lastError after connect', () => {
  assert.match(CONTENT, /const connectError = chrome\.runtime\.lastError \? chrome\.runtime\.lastError\.message : '';/);
  assert.match(CONTENT, /function scheduleReconnect\(\) \{/);
  assert.match(CONTENT, /try \{\s*port = chrome\.runtime\.connect\(\{ name: 'dsx-tab' \}\);?\s*\} catch \(error\) \{/);
  assert.doesNotMatch(CONTENT, /setTimeout\(connect, globalThis\.DsxRecovery\.reconnectDelay/);
  assert.match(CONTENT, /STALE_CHECK_MIN_GAP_MS/);
});
