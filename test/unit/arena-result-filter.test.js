'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const CONTENT = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'content.js'), 'utf8');
const ARENA_UI = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'providers', 'arena', 'ui.js'), 'utf8');

test('Arena message scanning is scoped to stored messages, not its ProseMirror composer', () => {
  // Agent Mode keeps the stable wrapper; a Direct chat has none and uses both its raised user bubble and assistant flex-col prose.
  assert.match(ARENA_UI, /selector: '\[data-chat-message-id\] \[class\*="prose"\]:not\(\[contenteditable="true"\]\), \[class\*="bg-surface-raised"\] > \.prose:not\(\[contenteditable="true"\]\), div\[class\*="flex-col"\]\[class\*="gap-3"\]:not\(\[class\*="ps-6"\]\) > \.prose:not\(\[contenteditable="true"\]\)'/);
  assert.match(ARENA_UI, /proseSelector: '\.prose:not\(\[contenteditable="true"\]\)'/);
  assert.match(CONTENT, /function isComposerNode\(node\)/);
  assert.match(CONTENT, /if \(isComposerNode\(message\)\) continue;/);
  assert.match(CONTENT, /if \(isComposerNode\(row\) \|\| isUserMessageRow\(row\)\) continue;/);
});

