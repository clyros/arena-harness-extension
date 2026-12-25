'use strict';

// The three replies Linear's agent gave in one chat on 2026-11-26, and the two shapes they share. The first version
// of this rule was written against the first shape only, and with a straight apostrophe — it matched neither of the
// two that actually arrived. These tests run on the strings themselves.

const test = require('node:test');
const assert = require('node:assert');
const Protocol = require('../../extension/lib/protocol.js');

const DENIAL = 'I don\u2019t have access to your local F:\\Project\\extension folder here. Upload manifest.json or paste its contents, and I\u2019ll summarize it';
const UPLOAD = 'Please upload F:\\Project\\extension\\manifest.json or paste its contents so I can summarize its purpose, permissions, scripts, and configuration';
const ATTACH = 'I haven\u2019t received the file contents. Please attach manifest.json or paste its JSON here so I can summarize it accurately';
const POWERSHELL = 'I can\u2019t read that folder. Run this in PowerShell to find matching files: Get-ChildItem -Path \'F:\\Project\\extension\'';
const CONNECTION = 'The tests remain unrun. I don\u2019t have an executable terminal connection to F:\\Project\\extension\\yt-adblock in this chat';
const QUESTION = 'Do you mean F:\\Project\\extension or F:\\Project\\extension\\yt-adblock?';
const ANSWER = 'The manifest declares two content-script blocks, a service worker and one web-accessible resource.';
const SUMMARY = 'I\u2019ll review the source, blocking rules, and available tests in F:////Project////extension////yt-adblock for bugs and reliability issues without changing files.';
const ACCESSED = 'I haven\u2019t accessed the manifest, so I can\u2019t summarize it accurately. Attach manifest.json or paste it here.';
const GITHUB = 'I don\u2019t have access to F:////Project////extension////yt-adblock from this chat. Upload the source files, or ask a workspace admin to enable GitHub code access.';

test('a denial with a typographic apostrophe is a hand-back', () => {
  assert.equal(Protocol.isHandBack(DENIAL), true, 'don\u2019t, not don\'t');
});

test('asking for a file that is on the machine is a hand-back too', () => {
  assert.equal(Protocol.isHandBack(UPLOAD), true, 'no denial in it at all — this is the shape the first rule missed');
});

test('a command printed for the person to run is a hand-back', () => {
  assert.equal(Protocol.isHandBack(POWERSHELL), true);
});

test('a wording nobody predicted is still a hand-back, because it names a path and asks nothing', () => {
  // Third wording in two days. The pattern game loses; the shape does not: a path on this computer, no question.
  assert.equal(Protocol.isHandBack(CONNECTION), true);
});

test('a clarifying question that quotes a path is not a refusal', () => {
  assert.equal(Protocol.isHandBack(QUESTION), false);
});

test('asking for a file that was not attached looks the same, and the decision moves to the caller', () => {
  // The prompt says to ask for an attached file, and the wording is identical to a refusal: "I haven't received its
  // contents. Please attach manifest.json". Whether the person attached anything is a fact only the content script
  // has, so the classifier says yes and `noAccessCorrectionFor` stays quiet when an attachment was sent this turn.
  assert.equal(Protocol.isHandBack(ATTACH), true);
  const CONTENT = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', '..', 'extension', 'content.js'), 'utf8');
  assert.ok(CONTENT.includes('if (attachmentsThisTurn > 0)'), 'the caller holds the fact');
  assert.ok(CONTENT.includes('attachmentsThisTurn = 0;'), 'and it is per turn');
});

test('a summary that names the folder is not a hand-back', () => {
  // Measured live 2026-11-26: a legitimate answer carried the path and was flagged by the path rule alone. The
  // vocabulary of not being able to reach something is what separates the two.
  assert.equal(Protocol.isHandBack(SUMMARY), false);
});

test('a denial with an ask for the file, and no path at all, is a hand-back', () => {
  // Fifth wording in two days, measured 2026-11-26. It names no path, so the path rules cannot see it.
  assert.equal(Protocol.isHandBack(ACCESSED), true);
});

test('offering the site’s own integration instead is a hand-back', () => {
  assert.equal(Protocol.isHandBack(GITHUB), true);
});

test('an answer is not a hand-back', () => {
  assert.equal(Protocol.isHandBack(ANSWER), false);
  assert.equal(Protocol.isHandBack(''), false);
  assert.equal(Protocol.isHandBack(null), false);
});

test('the hook decides it once, on the event the content script reads', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const HOOK = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'page-hook.js'), 'utf8');
  assert.ok(HOOK.includes('Protocol.isHandBack(event.answer)'), 'the verdict is made where the module lives');
  assert.ok(HOOK.includes("event.type === 'reply-end'"), 'on reply-end only');
});
