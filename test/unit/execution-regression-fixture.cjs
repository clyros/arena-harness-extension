'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../../extension/content.js'), 'utf8');

function section(from, to) {
  const start = source.indexOf(from), end = source.indexOf(to, start);
  assert.ok(start !== -1 && end > start, `Missing content handler: ${from}`);
  return source.slice(start, end);
}

// Run the shipped comparison, dispatch and completion paths together. Only the page,
// card renderer, approval input and native transport are replaced by local stand-ins.
function executionFixture(provider = 'arena') {
  const cards = new Map(), posted = [], sent = [], executed = new Set();
  const b = {
    provider: { id: provider }, settings: { cwd: '/work' }, hostInfo: { home: '/home', platform: 'linux' },
    resultDocumentId: 'document', resultGeneration: 1, chatSessionId: () => 'chat',
    transportInterrupted: false, extensionAlive: () => true,
    turn: { id: 'turn-1', ids: [], results: [] }, currentTurn: () => b.turn,
    store: {
      get: id => cards.get(id),
      set(id, patch) { const card = { ...cards.get(id), ...patch, id }; cards.set(id, card); return card; },
    },
    port: { postMessage: message => posted.push(message) },
    markExecuted: id => executed.add(id), executedIds: () => executed,
    ACK_REQUIRED: new Set(), JOB_TOOLS: new Set(['poll', 'kill']), READ_ONLY_TOOLS: new Set(['read','glob','grep']),
    FALLBACK_TIMEOUT_SECONDS: 120, MODEL_OUTPUT_LIMIT_CHARS: 20000, REPLY_WINDOW_MARGIN_MS: 8000, BOUNDED_WAIT_FLOOR_MS: 5000,
    attachmentPieces: new Map(), takeAttachment: () => null,
    sendResult: (tool, result) => sent.push({ id: tool.id, ...result }),
    DsxProviders: { define(_id, site) { b.ui = site.ui; } },
  };
  vm.createContext(b);
  vm.runInContext(fs.readFileSync(require.resolve(`../../extension/providers/${provider}/ui.js`), 'utf8'), b);
  // Arena's ui half has no snapshotApproval gate (that was a Linear-only
  // surface); content.js skips the consume check when it is absent.
  vm.runInContext([
    section('  const commandResults =', '  // Results handed to the page'),
    section('  function isSameCallTwice(', '  let streamStarts'),
    section('  function isTestCommand(', '  function runApprovedCommands('),
    section('  function finishCommand(', '  // Armed when a result is recorded'),
    section('  async function undoChanges(', '  async function retryCall('),
  ].join('\n'), b);
  function card(fields = {}) {
    const { id = 'call' } = fields;
    cards.delete(id);
    return b.store.set(id, { kind: 'shell', command: 'echo test', attributes: {}, timeoutSeconds: 30,
      cwd: '/work', sessionId: 'chat', resultDocumentId: 'document', resultGeneration: 1, status: 'awaiting', ...fields });
  }
  function run(fields = {}) {
    const tool = card(fields);
    b.ui.messages.snapshotApproval?.approve(tool.id, b.toolSnapshot(tool));
    b.runCommand(tool.id);
  }
  function finish(output, fields = {}) {
    b.finishCommand({ id: 'call', status: 'ok', code: 0, durationMs: 3, output, ...fields });
  }
  return { b, posted, sent, cards, card, run, finish };
}
module.exports = { executionFixture, section };
