'use strict';

// A site whose renderer eats an attribute-less tag asks for the space rule. Linear's markdown reads `dsx:todo` as a
// URL scheme and turns `<dsx:todo>` into a link, so the brackets never reach the scanner; a space before the closing
// bracket stops the autolink, and the scanner accepts it (OPEN_TAG matches on the name's word boundary).
const test = require('node:test');
const assert = require('node:assert');
const Protocol = require('../../extension/lib/protocol.js');

test('the space rule is sent only when the site asks for it', () => {
  const plain = Protocol.injectPrompt('hello', null, { full: false });
  assert.doesNotMatch(plain, /space before its closing bracket/);
  const spaced = Protocol.injectPrompt('hello', null, { full: false, tagStyle: 'space' });
  assert.match(spaced, /<dsx:todo >/);
  assert.match(spaced, /<dsx:plan >/);
  assert.match(spaced, /<dsx:shell >/);
  // A shell tag with attributes lost its opening bracket on the live page (2026-11-28), so the space rule
  // now covers tagged openings too and asks for a clean rewrite instead of a partial repair.
  assert.match(spaced, /<dsx:shell timeout="30" >/);
  assert.match(spaced, /write the whole tag again/);
  // Streaming re-renders interleaved a command and file reads into one unusable batch (2026-11-28).
  assert.match(spaced, /only one tag per reply/);
  assert.match(spaced, /several small edit tags/);
});

test('client access notes distinguish requests from execution',()=>{const out=Protocol.injectPrompt('hello',null,{full:false,assertAccess:true});assert.match(out,/external client output protocol/);assert.match(out,/subject to its approval rules/);assert.doesNotMatch(out,/This computer is reachable/);assert.doesNotMatch(out,/no setting, plan, workspace mode/);});
test('a shell tag may name the folder it runs in', () => {
  // The model invented `cwd="F:////Project////extension////yt-adblock"` on its own before the reminder said the attribute
  // existed. It runs in the workspace unless the tag names another folder.
  const plain = Protocol.injectPrompt('hello', null, { full: false });
  assert.match(plain, /A command runs in the workspace; add cwd="folder"/);
  assert.match(plain, /relative to the workspace or absolute/);
});
