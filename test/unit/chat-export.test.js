'use strict';

// /export builds a file from the turns a chat page is showing. These tests cover the text it makes:
// the heading, the turns, the tool calls, and what it leaves out.

const test = require('node:test');
const assert = require('node:assert/strict');
const ChatExport = require('../../extension/lib/chat-export.js');

const DATE = new Date('2026-11-17T00:48:00');

const TURNS = [
  { role: 'user', text: 'hey', tools: [] },
  { role: 'assistant', text: 'Ready.', tools: ['chat-2-1', 'chat-2-2'] },
  { role: 'user', text: '', tools: [] },
];

test('the title drops the site name the page appends', () => {
  assert.equal(ChatExport.cleanTitle('Hey greeting - DeepSeek', 'DeepSeek'), 'Hey greeting');
  assert.equal(ChatExport.cleanTitle('Fix the export | Claude', 'Claude'), 'Fix the export');
  assert.equal(ChatExport.cleanTitle('Plain title', 'DeepSeek'), 'Plain title');
  // A title that is only the site name is left alone rather than emptied.
  assert.equal(ChatExport.cleanTitle('DeepSeek', 'DeepSeek'), 'DeepSeek');
});

test('the file name is a slug of the site and title, stamped to the second', () => {
  assert.equal(
    ChatExport.fileName({ site: 'DeepSeek', title: 'Hey greeting - DeepSeek', date: DATE, extension: 'md' }),
    'deepseek-hey-greeting-20261117-004800.md',
  );
  assert.equal(
    ChatExport.fileName({ site: 'Claude', title: '  ', date: DATE, extension: 'json' }),
    'claude-chat-20261117-004800.json',
  );
  // Long titles are cut, and a cut never leaves a trailing dash.
  const long = ChatExport.fileName({ site: 'Qwen', title: 'a'.repeat(120), date: DATE, extension: 'md' });
  assert.ok(long.length < 80, long);
  assert.doesNotMatch(long, /--/);
});

test('markdown lists every turn, names the tool calls and counts the sides', () => {
  const markdown = ChatExport.toMarkdown({
    site: 'DeepSeek',
    title: 'Hey greeting - DeepSeek',
    url: 'https://chat.deepseek.com/a/chat/s/abc',
    exportedAt: DATE,
    turns: TURNS,
    skipped: 3,
  });
  assert.match(markdown, /^# Hey greeting$/m);
  assert.match(markdown, /- Site: DeepSeek — https:\/\/chat\.deepseek\.com\/a\/chat\/s\/abc/);
  // Local time with its offset, not the UTC instant: the reader is where the export was taken.
  assert.match(markdown, /^- Exported: 2026-11-17 00:48:00 [+-]\d{2}:\d{2}$/m);
  assert.match(markdown, /- Turns: 3 \(2 you, 1 assistant\)/);
  assert.match(markdown, /- 3 hidden rows left out/);
  assert.match(markdown, /## You\n\nhey/);
  assert.match(markdown, /## Assistant\n\nTool calls: `chat-2-1`, `chat-2-2`\n\nReady\./);
  // An empty turn still gets a heading, so the transcript never loses its place.
  assert.match(markdown, /## You\n\n_\(no text\)_/);
});

test('markdown leaves out the hidden-row line when nothing was skipped', () => {
  const markdown = ChatExport.toMarkdown({ site: 'DeepSeek', title: 'T', exportedAt: DATE, turns: TURNS });
  assert.doesNotMatch(markdown, /hidden rows left out/);
});

test('json keeps the turns as data, with the schema and the skipped count', () => {
  const json = JSON.parse(ChatExport.toJson({
    site: 'DeepSeek',
    title: 'Hey greeting - DeepSeek',
    url: 'https://chat.deepseek.com/a/chat/s/abc',
    exportedAt: DATE,
    turns: TURNS,
    skipped: 2,
  }));
  assert.equal(json.schema, 'webchat-harness.chat-export.v1');
  assert.equal(json.title, 'Hey greeting');
  assert.equal(json.exported_at, DATE.toISOString());
  assert.equal(json.skipped_hidden_rows, 2);
  assert.deepEqual(json.turns[1], { role: 'assistant', text: 'Ready.', tools: ['chat-2-1', 'chat-2-2'] });
  assert.deepEqual(json.turns[2], { role: 'user', text: '', tools: [] });
});
