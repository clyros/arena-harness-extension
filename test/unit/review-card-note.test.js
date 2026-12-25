'use strict';

// The note exists to say what a card offered when its controls are unknown. It fired whether or not a card was on the
// page, so every load filled the extension's Errors page with the page's own buttons — "Open sidebar", "Mode Agent",
// "Stop generating" — and buried the one error that mattered.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const NET = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'providers', 'arena', 'net.js'), 'utf8');

test('the note only speaks when a card is there', () => {
  assert.match(NET, /function reviewCardPresent\(\)/);
  assert.match(NET, /if \(!reviewCardPresent\(\)\) return;/, 'no card, nothing to report');
  assert.match(NET, /querySelector\('\[role="dialog"\], \[aria-modal="true"\]'\)/, 'a dialog counts as one');
  assert.match(NET, /which \(answer\|response\)\|keep working/i, 'and so does the card\'s own wording');
});

test('and says a little, not forty labels', () => {
  assert.match(NET, /labels\.slice\(0, 8\)\.join\(' \| '\)/);
});
