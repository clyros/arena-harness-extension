#!/usr/bin/env node
// Structural check for the standalone Arena build. Complements installer/check-extension.js
// (which only parses the scripts) with the wiring facts that a single-site copy can get wrong.
//
//   npm run verify
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const EXT = path.join(ROOT, 'extension');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const failures = [];
const notes = [];

function check(label, condition, detail) {
  if (condition) notes.push(`  ok  ${label}`);
  else failures.push(`${label}${detail ? `: ${detail}` : ''}`);
}

const manifest = JSON.parse(read('extension/manifest.json'));
const registry = read('extension/providers/registry.js');
const background = read('extension/background.js');
const hook = read('extension/page-hook.js');
const content = read('extension/content.js');
const stream = read('extension/providers/arena/stream.js');
const net = read('extension/providers/arena/net.js');
const hostInstaller = read('host/install.js');
const setup = read('installer/Setup.cs');

// Every file Chrome is told to load has to be on disk, and a file can only live in one world.
const named = [
  manifest.background.service_worker,
  ...Object.values(manifest.icons),
  ...manifest.content_scripts.flatMap((entry) => [...entry.js, ...(entry.css || [])]),
];
for (const file of named) check(`file exists: ${file}`, fs.existsSync(path.join(EXT, file)));

// The registry, the native host and the installer all have to agree on one identity.
const sandbox = { location: { hostname: 'arena.ai' } };
vm.createContext(sandbox);
vm.runInContext(registry, sandbox);
const sites = Object.values(sandbox.DsxProviders.SITES);

// Every site in the registry is wired the same way: one block per world, a host permission, and a provider
// folder with its four files. The build used to name one site here; it names the registry instead, so adding a
// site cannot half-wire it.
check('the registry names Arena only', sites.map((site) => site.id).sort().join(',') === 'arena', sites.map((site) => site.id).join(','));
// The Obsidian appearance layer is a third, arena-only block at document_idle; everything else is the two per-site blocks.
const appearanceBlocks = manifest.content_scripts.filter((entry) => (entry.js || []).includes('appearance/runtime.js'));
const coreBlocks = manifest.content_scripts.filter((entry) => !appearanceBlocks.includes(entry));
check('one appearance block, scoped to arena and document_idle', appearanceBlocks.length === 1
  && appearanceBlocks[0].matches.length === 1 && appearanceBlocks[0].matches[0] === 'https://arena.ai/*'
  && appearanceBlocks[0].run_at === 'document_idle'
  && (appearanceBlocks[0].css || []).includes('appearance/appearance.css')
  && (appearanceBlocks[0].css || []).includes('appearance/studio.css')
  && (appearanceBlocks[0].js || []).includes('appearance/surfaces.js'), JSON.stringify(appearanceBlocks.map((entry) => ({ matches: entry.matches, run_at: entry.run_at }))));
check('two content-script blocks per site', coreBlocks.length === sites.length * 2, `got ${coreBlocks.length}`);
check('every block runs at document_start', coreBlocks.every((entry) => entry.run_at === 'document_start'));
for (const site of sites) {
  const match = `${site.origin}/*`;
  const entries = coreBlocks.filter((entry) => entry.matches.includes(match));
  check(`${site.id} has a page-world block and an extension-world block`, entries.length === 2, `got ${entries.length}`);
  const page = entries.find((entry) => entry.world === 'MAIN');
  const extension = entries.find((entry) => entry.world !== 'MAIN');
  check(`${site.id}: no file is named in both worlds`, Boolean(page && extension) && page.js.every((file) => !extension.js.includes(file)));
  check(`${site.id}: the page world loads its own net half`, Boolean(page) && page.js.includes(`providers/${site.id}/net.js`));
  check(`${site.id}: the extension world loads its own ui half`, Boolean(extension) && extension.js.includes(`providers/${site.id}/ui.js`));
  check(`${site.id}: every block matches that site alone`, entries.every((entry) => entry.matches.length === 1 && entry.matches[0] === match));
  check(`${site.id} is allowed as a host`, manifest.host_permissions.includes(match));
  for (const file of ['net.js', 'ui.js', 'page.css']) check(`${site.id}: providers/${site.id}/${file} exists`, fs.existsSync(path.join(EXT, 'providers', site.id, file)));
}
check('host permissions name the sites and nothing else', manifest.host_permissions.length === sites.length);
check('feedback page is shipped and exposed', (manifest.web_accessible_resources || []).some((entry) => entry.resources.includes('FEEDBACK.md')) && fs.existsSync(path.join(EXT, 'FEEDBACK.md')));
check('no site folder is shipped that the registry does not name', fs.readdirSync(path.join(EXT, 'providers')).filter((name) => fs.statSync(path.join(EXT, 'providers', name)).isDirectory()).sort().join(',') === sites.map((site) => site.id).sort().join(','));

check('registry finds Arena by host', sandbox.DsxProviders.siteForHost('arena.ai').id === 'arena');
check('registry uses the Agent Mode chat path', sandbox.DsxProviders.chatPath(sandbox.DsxProviders.SITES.arena, 'x') === '/agent/x');
check('the helper tool is gone from the protocol', !read('extension/lib/protocol.js').includes("'agent'") && !read('extension/lib/protocol.js').includes('<dsx:agent'));
check('the helper modules are gone', !fs.existsSync(path.join(EXT, 'lib', 'agent-pool.js')) && !fs.existsSync(path.join(EXT, 'lib', 'agent-view.js')) && !fs.existsSync(path.join(EXT, 'lib', 'agent-registry.js')));
check('no helper messages or pool remain', !/helperPool|helperRegistry|agent-start|agent-hello|agent-result|dsx:agent/.test(background + content + hook));
check('a tool reply ends after its last tag, not its first', read('extension/providers/arena/net.js').includes('settleAfterTool()') && !/core\.post\(\{ type: 'tool-call', \.\.\.call \}\);\s*finish\(\);/m.test(read('extension/providers/arena/net.js')));
check('a closed turn waits for the settle before it flushes', content.includes('TURN_SETTLE_MS') && /case 'stream-end':[\s\S]{0,900}settleTurn\(\);/.test(content));
check('the live Stop label is recognised in both halves', read('extension/providers/arena/ui.js').includes('Stop generating') && read('extension/providers/arena/net.js').includes('Stop generating'));
check('the send gate does not wait on the Stop control', /if \(!accepted && area && activeStreams === 0\) \{/.test(hook));
check('a closing task list is applied without a result', content.includes('const closing = currentTurn().ids.length === 1'));
check('a rendered closing list is scrubbed from the message', content.includes('function renderedTodoRange(text)') && content.includes('scrubRenderedTodos(root);') && content.includes('if (replyInFlight()) return;'));
check('a dsx tag latches the sandbox fallback', content.includes('let dsxTagThisTurn = false') && content.includes('&& !dsxTagThisTurn') && content.includes('if (dsxTagThisTurn) { sandboxCorrectionPending = null; return; }'));
check('a repair armed before leaving the tab is dropped', content.includes('let recoveryEpoch = 0') && content.includes("addEventListener('visibilitychange'") && content.includes('inSameSession(message.sessionId)'));
check('a chat title is cut at an internal marker', content.includes('const TITLE_MARKER') && content.includes('cleanTitle(value)'));
check('adoption is limited to a live chat and a live message', content.includes('liveSessions.has(String(session))') && content.includes('function adoptionEligibility(selector) {') && content.includes('const eligible = adoptionEligibility(selector);') && content.includes('const rowEligible = eligible(row)') && content.includes('if (!rowEligible) continue;'));
check('the job boundary is drawn and dropped with the live job', /case 'stream-start':[\s\S]{0,900}liveBoundary = rows\[rows\.length - 1\] \|\| null;/.test(content) && /A chat change in the same tab[\s\S]{0,600}liveBoundary = null;/.test(content));
check('every repair timer captures the epoch and its own chat', (content.match(/const epoch = recoveryEpoch;/g) || []).length >= 5 && (content.match(/inSameSession\(message\.sessionId\)/g) || []).length >= 4);
check('the title cleaner also reaches tooltips and accessible names', /function trimInjected\(root\) \{[\s\S]{0,3000}\['title', 'aria-label'\]/.test(content));
check('result markers are hidden in user bubbles, not only prose rows', content.includes("'[data-chat-message-id]'") && content.includes('function resultRowCandidates(root) {') && content.includes('isResultMarkerText(text)'));
check('stranded marker text is swept on every pass', (content.match(/sweepStoredMarkers\(/g) || []).length >= 4 && content.includes("node.nodeValue = ''"));
check('the tool-call budget counts reads as well as changes', content.includes('maxToolSteps: 20') && /function decide\(id\) \{[\s\S]{0,1200}const stop = toolStopNote\(\);[\s\S]{0,400}isSafeRead\(tool\)/.test(content) && content.includes('toolSteps += 1;'));
check('a completed task list stops later tool calls', content.includes('tasksComplete = closing;') && content.includes('if (settings.stopAfterTasks !== false && tasksComplete)'));
check('only a real user message resets the tool-call budget', (()=>{const at=content.indexOf("case 'user-turn':");if(at<0)return false;const block=content.slice(at,at+1200);const steps=block.indexOf('toolSteps = 0;'),done=block.indexOf('tasksComplete = false;');return steps>0&&done>steps;})());
check('a stopped call is answered with a stop note, not paused', content.includes('refuseCommand(id, stop)') && content.includes('const TASKS_DONE_NOTE') && content.includes('const STEP_LIMIT_NOTE'));
check('the tool-call budget has a menu, not only a console key', read('extension/menus.js').includes("active.view === 'tool-steps'") && read('extension/page-controls.js').includes('onSetMaxToolSteps') && /onSetMaxToolSteps: \(value\) => saveSettings\(\{ maxToolSteps: value \}\)/.test(content) && /onSetStopAfterTasks: \(value\) => saveSettings\(\{ stopAfterTasks: value \}\)/.test(content) && /maxToolSteps: toolStepLimit\(\),/.test(content));
check('every stream chunk refreshes the byte-quiet clock', hook.includes('function streamActivity()') && hook.includes('streamActivity,') && net.includes('core.streamActivity({ sessionId: request.sessionId })'));
check('cancelled streams close their accounting', (net.match(/cancel\(\) \{/g) || []).length >= 2 && net.includes('Cancellation never reaches flush'));
check('the send queue trusts bytes, not the Stop control', hook.includes('if (quiet < RESULT_QUIET_MS) {') && !hook.includes('function pageGenerating() {') && hook.includes('if (!accepted && area && activeStreams === 0) {'));
check('both stream counters reset together', hook.includes("post({ type: 'stream-stall-reset'") && /case 'stream-stall-reset':[\s\S]{0,500}streamsOpen = 0;/.test(content));
check('an unfinished tool tag no longer blocks stall recovery', /function recoverStalledReply\(\) \{[\s\S]{0,1800}tool\.status !== 'writing' && PENDING\.has\(tool\.status\)/.test(content));
check('the result cap can be raised for large file batches', content.includes('maxMessageChars: 0,') && content.includes('maxMessageChars: Number(settings.maxMessageChars) || 0') && hook.includes('const cap = Number(config.maxMessageChars) || 0;'));
check('a Direct chat is found without a message-id wrapper', read('extension/providers/arena/ui.js').includes('[class*="bg-surface-raised"] > .prose:not([contenteditable="true"])') && read('extension/providers/arena/ui.js').includes("proseSelector: '.prose:not([contenteditable=\"true\"])'"));
check('a raw tag in reasoning is cut from the display', content.includes('function renderedTagRange(text)') && content.includes('function scrubRenderedTags(root)') && (content.match(/scrubRenderedTags\(/g) || []).length === 4);
check('the tag scrub hides blocks without deleting them', /function scrubRenderedTags\(root\) \{[\s\S]{0,1800}if \(row\.dataset\.dsxAdopted\) continue;/.test(content) && /function scrubRenderedTags\(root\) \{[\s\S]{0,1800}hideCallText\(row\)/.test(content) && /function hideCallText\(row\) \{[\s\S]{0,1200}hideTextRange\(row, range\.start, range\.end\)/.test(content) && !/function hideCallText\(row\) \{[\s\S]{0,1200}deleteTextRange\(/.test(content) && !/function scrubRenderedTags\(root\) \{[\s\S]{0,1800}row\.matches\(MESSAGE_SELECTOR\)/.test(content));
check('every pass adopts before it scrubs', content.indexOf('adoptRawTags(root);') > 0 && content.indexOf('adoptRawTags(root);') < content.indexOf('scrubRenderedTags(root);') && content.indexOf('  adoptRawTags();') < content.indexOf('  scrubRenderedTags();'));
check('adoption is gated and the display scrub is not', content.includes('function adoptionPassOpen() {')
  && content.includes('function adoptionEligibility(selector) {')
  // One gate, on adoption: that is what would run a stored call again. The scrub only hides, and a reloaded page has
  // never seen a turn, so gating it left every stored tag on screen.
  && (content.match(/if \(!adoptionPassOpen\(\)\) return;/g) || []).length === 1);
check('a hidden transport block stays in textContent', content.includes('function hideTextRange(row, start, end)') && content.includes('function visibleRowText(row)') && read('extension/page.css').includes('.dsx-tag-hidden'));
check('one unclosed opening tag cannot hide the rest of a row', /function renderedTagRange\(text\) \{[\s\S]{0,1600}openings\.lastIndex = after;/.test(content) && content.includes('open[1]}_?'));
check('a self-closing tool call is hidden too', content.includes('.test(open[0])) return { start: open.index'));
check('an autolinked or bare dsx:todo is cut without eating hidden tags', content.includes('function deleteAutolinkedTodo(row)') && content.includes('rowTextNodes(row).pop()') && content.includes('dsx:todo(?='));
check('a hidden tag block is a flat sibling, never nested', /function hideTextRange\(row, start, end\) \{[\s\S]{0,900}row\.appendChild\(holder\);/.test(content));
check('empty and signature-only answer stubs are hidden on every pass', content.includes('function hideEmptyAnswerRows(root)') && (content.match(/hideEmptyAnswerRows\(/g) || []).length === 4 && content.includes('row.dataset.dsxEmptyAnswer'));
check('repeated reads are answered from a cache, not re-run', content.includes('const readResults = new Map();') && content.includes('readResults.get(readReplayKey(tool))') && content.includes('const replayKey = readReplayKey(tool, tool.checkpointWorkspace)') && content.includes('readResults.set(replayKey'));
check('a spent step budget refuses once and stops waking turns', content.includes('let stepLimitHit = false;') && /function refuseCommand\(id, note\) \{[\s\S]{0,700}if \(stepLimitHit\) return;/.test(content) && /function recoverStalledReply\(\) \{[\s\S]{0,300}if \(stepLimitHit\) return;/.test(content) && content.includes('stepLimitHit = false;'));
check('a chat change clears the carried-over budget', /A chat change in the same tab[\s\S]{0,700}toolSteps = 0;[\s\S]{0,300}stepLimitHit = false;[\s\S]{0,200}readResults\.clear\(\);/.test(content));
check('Agent Mode events chunks refresh the byte-quiet clock', /function rewriteEventStream[\s\S]{0,20000}const transform = new TransformStream\(\{[\s\S]{0,900}core\.streamActivity\(\{ sessionId \}\)/.test(net));
check('an autolinked todo tag is cut by DOM node', content.includes('function deleteAutolinkedTodo(row)') && (content.match(/deleteAutolinkedTodo\(row\)/g) || []).length >= 2 && content.includes('renderedTodoRange(visibleRowText(row))'));
check('reconnects read lastError and share one paced retry', content.includes('const connectError = chrome.runtime.lastError') && content.includes('function scheduleReconnect() {') && !content.includes('setTimeout(connect, globalThis.DsxRecovery.reconnectDelay') && content.includes('STALE_CHECK_MIN_GAP_MS'));
check('the stale-script guard can read the files it hashes', ['content.js', 'page-hook.js', 'lib/protocol.js', 'providers/arena/stream.js', 'providers/arena/net.js'].every((file) => manifest.web_accessible_resources.some((entry) => (entry.resources || []).includes(file))));
check('the provider retry policy is not named after helpers', !read('extension/providers/arena/ui.js').includes('helpers: {'));

const digest = crypto.createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest();
const extensionId = [...digest.subarray(0, 16)]
  .map((byte) => String.fromCharCode(97 + (byte >> 4)) + String.fromCharCode(97 + (byte & 15)))
  .join('');
const HOST_NAME = 'com.arena.harness.host';
check('background uses its own native host', background.includes(`const HOST_NAME = '${HOST_NAME}'`));
check('host installer uses the same name', hostInstaller.includes(`const HOST_NAME = '${HOST_NAME}'`));
check('Windows setup uses the same name', setup.includes(`const string HostName = "${HOST_NAME}"`));
check('Windows setup allows this extension id', setup.includes(`const string ExtensionId = "${extensionId}"`));
check('Windows setup allows this Firefox id', setup.includes(`const string GeckoId = "${manifest.browser_specific_settings.gecko.id}"`));
check('Windows setup installs under its own name', setup.includes('"ArenaHarness"') && !/AppDir[^;]*DeepSeekShellTool/.test(setup));
check('Windows setup copies the computed host payload', read('installer/build.ps1').includes('installer\\host-files.js') || read('installer/build.ps1').includes('installer/host-files.js'));
check('Firefox id is unique to this build', manifest.browser_specific_settings.gecko.id === 'arena-harness@local');
check('upstream update check is off by default', background.includes('checkForUpdates: false'));

// The improvements that make this more than a copy.
check('content script refuses unauthenticated page messages', content.includes('if (message.token !== bridgeToken) return;'));
check('page hook seals its messages with the bridge secret', hook.includes('source: \'dsx-page\', ...message, token: bridgeToken'));
check('page hook consumes the offer privately', hook.includes('event.stopImmediatePropagation()'));
check('result-taken clears the acknowledgement retry', /case 'result-taken':[\s\S]{0,600}clearTimeout\(pendingAcks\.get\(message\.id\)\)/.test(content));
// Reliable delivery tightened this: a stream that starts after the press is no longer proof. Only the page
// consuming this result's own marker accepts the send; anything else stays uncertain instead of being retried.
// A mangled tag must not cancel the whole reply, and the refusal note must not read as assistant prose.
// The person should not have to type "continue". A live reply that promises more work gets one
// bounded automatic message, and real tool results clear the no-work streak so a long job keeps going.
check('an agentic job keeps going without the person typing continue',
  read('extension/lib/recovery.js').includes('allowAutoReply(')
  && read('extension/lib/recovery.js').includes('DEFAULT_MAX_AUTO_REPLIES')
  && content.includes('function continueJobLater(message)')
  && content.includes('nudge-continue-')
  && content.includes('recovery.allowAutoReply(')
  && content.includes('recovery.progress()')
  && read('extension/menus.js').includes("action: 'tool-steps-continue'")
  && content.includes('onSetAutoContinue: (value) => saveSettings({ autoContinue: value })'));
// A tag the reply never closed is not a call: nothing ran and nothing can be duplicated. It must be answered
// with the "write it again" repair, not a transport interruption that leaves the stream counter open for ever.
// (Arena-only: the Linear cut-off/quiet-cap/route-identity checks were removed with the provider.)
// A synthetic correction result has no tool card behind it. The durable-delivery permit accepts only
// nudge-prefixed ids, so a "cut-off-" or "broken-tag-" id was retained and the model never got told.
check('a repair answer can pass the durable-delivery permit',
  content.includes('nudge-cut-off-') && content.includes('nudge-broken-tag-')
  && !content.includes('id: `cut-off-') && !content.includes('id: `broken-tag-'));
// A visible note was only noise, and a skipped call with no answer stopped the agent's loop entirely.
// The mangled payload is still refused, but the model is answered with a deliverable nudge result.
// (Arena-only: the Linear quiet-window hard-cap check was removed with the provider.)
check('a mangled tag keeps complete read calls and answers the model instead of showing a note',
  content.includes('function recoverLiteralReads(')
  && content.includes('recoverLiteralReads(text)')
  && content.includes('answerMangledReply(row, mangled)')
  && content.includes('nudge-mangled-')
  && !content.includes("note.className='dsx-payload-warning'")
  && content.includes('function mergedTagSyntax(')
  && content.includes('const merged = mergedTagSyntax(literal === null ? text : literal)')
  && content.includes('MANGLED_OUTPUT[reason]')
  && content.includes('const rowEligible = eligible(row)')
  && content.includes('dsxPayloadRecovered')
  && read('extension/lib/protocol.js').includes('write the whole tag again'));
// Nothing writes these any more: the note was removed and its readers were left behind, running a querySelectorAll
// on the two hottest paths in the extension. The probe wrote to the page on every boot. Deleted 2026-12-01.
check('the dead payload-note machinery, the debug probe and the unused event are gone',
  !content.includes('dsx-payload-warning')
  && !content.includes('probePass')
  && !content.includes('data-dsx-probe')
  && !content.includes("case 'tool-incomplete'"));
// (Arena-only: the Linear route-identity check was removed with the provider.)
check('acceptance needs this result marker consumed, not just a stream after the press',
  /while \(waited < ACCEPT_WAIT_MS && pendingResults\.has\(entry\.key\)\)/.test(hook)
  && hook.includes('if(!pendingResults.has(entry.key))return {accepted:true,delivered:consumedKeys.has(entry.key)};')
  && hook.includes('return { uncertain: true, interrupted: true };')
  && hook.includes('submitComposer(area, attempt, pressEpoch);'));
check('a deferred result stops the queue', /deferResult\(entry\);[\s\S]{0,400}break;/.test(hook));
check('the page is told while it holds a result', hook.includes('RESULT_DEFERRED_WARN_MS') && hook.includes("type: 'result-blocked'"));
check('Arena gives its slow submit path two minutes', read('extension/providers/arena/ui.js').includes('deferredMaxMs: 120000'));
check('a stranded batch marker is recognised', hook.includes('/^dsx-result:([\\w+-]+)$/'));
check('a refused first connection is retried', /try \{\s*port = chrome\.runtime\.connect/.test(content) && content.includes('else if (!port) connect();'));
check('the events rewriter is deduplicated', (stream.match(/^\s*flushTools\(\);$/gm) || []).length === 1);
check('a closing result tag inside output is escaped', read('extension/lib/protocol.js').includes("'</dsx:result' + underscores + '__>'"));
check('Agent Mode New Chat link is handled', read('extension/providers/arena/ui.js').includes('a[href="/agent"]'));
check('chat titles have the hidden prompt cut out', content.includes("root.closest(ui.sidebar.linkSelector)"));

// Repeated wrong re-encoding (UTF-8 read as Windows-1252 and saved as UTF-8 again) leaves telltale byte sequences
// like U+00C3 + continuation or U+00E2 U+20AC. Refuse them across source and docs.
const MOJIBAKE_RE = /\u00C3[\u0080-\u00BF\u0152\u0153\u0160\u0161\u0178\u017D\u017E\u0192\u02C6\u02DC\u2013-\u203A]|\u00E2\u20AC/;
const MOJIBAKE_EXTS = new Set(['.js', '.cjs', '.css', '.json', '.md', '.cs']);
const MOJIBAKE_DOC_EXEMPT = new Set([
  'docs/final-build-review-2026-12-11.md',
  'docs/superpowers/plans/2026-12-11-final-build-readiness.md',
]);
const mojibakeHits = [];
(function scanMojibake(dirs) {
  for (const dir of dirs) {
    const start = path.join(ROOT, dir);
    if (!fs.existsSync(start)) continue;
    (function walkDir(current) {
      for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) walkDir(full);
        else if (MOJIBAKE_EXTS.has(path.extname(entry.name))) {
          const rel = path.relative(ROOT, full).replace(/\\/g, '/');
          if (MOJIBAKE_DOC_EXEMPT.has(rel)) continue;
          const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/);
          for (let i = 0; i < lines.length; i += 1) {
            if (MOJIBAKE_RE.test(lines[i])) mojibakeHits.push(`${rel}:${i + 1}`);
          }
        }
      }
    })(start);
  }
})(['extension', 'host', 'tools', 'installer', 'test', 'docs']);
check('no mojibake in source', mojibakeHits.length === 0, mojibakeHits.slice(0, 10).join(', '));

// Single-line minified source files cannot be reviewed in a diff. Refuse any JS source file over 1 KB whose average
// line length exceeds 400 characters.
const minifiedHits = [];
(function scanMinified(dirs) {
  for (const dir of dirs) {
    const start = path.join(ROOT, dir);
    if (!fs.existsSync(start)) continue;
    (function walkDir(current) {
      for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) walkDir(full);
        else if (entry.name.endsWith('.js')) {
          const text = fs.readFileSync(full, 'utf8');
          const bytes = Buffer.byteLength(text, 'utf8');
          if (bytes <= 1024) continue;
          const newlines = (text.match(/\n/g) || []).length;
          if (newlines < Math.ceil(bytes / 400)) {
            minifiedHits.push(`${path.relative(ROOT, full).replace(/\\/g, '/')} (${newlines + 1} lines, ${bytes} bytes)`);
          }
        }
      }
    })(start);
  }
})(['extension', 'host']);
check('no minified source', minifiedHits.length === 0, minifiedHits.join(', '));

// Every extension-world block must load lib/host-compat.js before page-controls.js so the status pill can warn
// when the native host is older than the extension.
const extBlocks = manifest.content_scripts.filter((entry) => entry.world !== 'MAIN' && (entry.js || []).includes('page-controls.js'));
check(
  'the pill reads host compatibility',
  extBlocks.length === sites.length
    && extBlocks.every((entry) => {
      const compatIndex = entry.js.indexOf('lib/host-compat.js');
      const controlsIndex = entry.js.indexOf('page-controls.js');
      return compatIndex >= 0 && controlsIndex > compatIndex;
    })
    && read('extension/page-controls.js').includes('DsxHostCompat.assess('),
);

// Chrome would load a half-written file for the life of the document, so all scripts must parse.
const scripts = [];
(function walk(dir, prefix = '') {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const name = prefix + entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, `${name}/`);
    else if (entry.name.endsWith('.js')) scripts.push(full);
  }
})(EXT);
let parsed = 0;
for (const file of scripts) {
  try {
    new vm.Script(fs.readFileSync(file, 'utf8'), { filename: path.relative(ROOT, file) });
    parsed += 1;
  } catch (error) {
    failures.push(`parse ${path.relative(ROOT, file)}: ${error.message}`);
  }
}

console.log(`Arena Harness ${manifest.version} — ${parsed}/${scripts.length} scripts parse`);
console.log(`Chromium extension id: ${extensionId}`);
console.log(`Native host name:      ${HOST_NAME}`);
console.log(notes.join('\n'));
if (failures.length) {
  console.error(`\n${failures.length} problem(s):`);
  for (const failure of failures) console.error(`  FAIL  ${failure}`);
  process.exit(1);
}
console.log(`\nAll ${notes.length} wiring checks passed.`);
