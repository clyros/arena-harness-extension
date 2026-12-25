'use strict';

// Guards the motion and polish pass across the extension's UI surfaces: strong custom curves, compositor-only
// properties, origin-aware popovers, instant subsequent tooltips, instant keyboard-triggered slash menu,
// pointer-gated hover styles, and reduced-motion fallbacks.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const EXT = path.join(__dirname, '..', '..', 'extension');
const readExt = (rel) => fs.readFileSync(path.join(EXT, rel), 'utf8');

const UI_FILES = [
  'page.css',
  path.join('providers', 'arena', 'page.css'),
  'cards.js',
  'page-controls.js',
  'menus.js',
  'slash-commands.js',
  'terminal.js',
  'sidebar-projects.js',
  'activity-panel.js',
];

test('no UI stylesheet uses transition: all, scale(0), or bare ease-in', () => {
  for (const rel of UI_FILES) {
    const src = readExt(rel);
    assert.doesNotMatch(src, /transition\s*:\s*all\b/i, `${rel} must specify exact transition properties`);
    assert.doesNotMatch(src, /scale\(\s*0\s*\)/, `${rel} must not animate from scale(0)`);
    assert.doesNotMatch(src, /\bease-in(?!-out)\b/, `${rel} must not use ease-in on UI elements`);
  }
});

test('every interactive UI surface ships reduced-motion and pointer-gated hover rules', () => {
  for (const rel of ['cards.js', 'page-controls.js', 'menus.js', 'slash-commands.js', 'terminal.js', 'sidebar-projects.js', 'activity-panel.js']) {
    const src = readExt(rel);
    assert.match(src, /prefers-reduced-motion:\s*reduce/, `${rel} must handle prefers-reduced-motion`);
    assert.match(src, /@media\s*\(hover:\s*hover\)\s+and\s+\(pointer:\s*fine\)/, `${rel} must gate hover rules for fine pointers`);
  }
});

test('Arena stylesheet defines strong custom easing tokens', () => {
  const arenaCss = readExt(path.join('providers', 'arena', 'page.css'));
  assert.match(arenaCss, /--dsx-ease:\s*cubic-bezier\(0\.23,\s*1,\s*0\.32,\s*1\)/);
  assert.match(arenaCss, /--dsx-ease-in-out:\s*cubic-bezier\(0\.77,\s*0,\s*0\.175,\s*1\)/);
  assert.match(arenaCss, /--dsx-ease-drawer:\s*cubic-bezier\(0\.32,\s*0\.72,\s*0,\s*1\)/);
});

test('popovers are origin-aware and tooltips skip animation on subsequent hovers', () => {
  const menus = readExt('menus.js');
  assert.match(menus, /panel\.dataset\.side\s*=/);
  assert.match(menus, /panel\.dataset\.align\s*=/);
  assert.match(menus, /transform-origin:\s*bottom left/);
  assert.match(menus, /transform-origin:\s*top right/);

  const controls = readExt('page-controls.js');
  assert.match(controls, /bubble\.dataset\.side\s*=\s*side/);
  assert.match(controls, /bubble\.dataset\.instant/);
  assert.match(controls, /div\[data-instant\]\s*\{\s*animation:\s*none;\s*\}/);
  assert.match(controls, /todoFill\.style\.transform\s*=\s*`scaleX\(/);
});

test('keyboard-triggered slash command listbox opens without entrance delay while status toast animates', () => {
  const slash = readExt('slash-commands.js');
  const panelRule = /\.panel\s*\{[^}]*\}/.exec(slash);
  assert.ok(panelRule, '.panel rule exists');
  assert.doesNotMatch(panelRule[0], /animation:/, 'keyboard-triggered slash menu must appear instantly');
  assert.match(slash, /\.message\s*\{[^}]*animation:\s*msg-in/);
});

test('tool cards animate once on mount, shimmer on active runs, and confirm copy clicks', () => {
  const cards = readExt('cards.js');
  assert.match(cards, /:host\s*\{[^}]*animation:\s*card-in/);
  assert.match(cards, /\.card\.running::after,\s*\.card\.writing::after/);
  assert.match(cards, /copy\.classList\?\.add\('copied'\)/);
  assert.match(cards, /className:\s*'diff-mark'/);
  assert.match(cards, /\.kind-pill\.kind-edit/);
});

test('Liquid Glass surfaces ship reduced-transparency fallbacks and Firefox-safe backdrop-filter', () => {
  for (const rel of UI_FILES) {
    const src = readExt(rel);
    assert.match(src, /backdrop-filter:/, `${rel} must apply Liquid Glass backdrop-filter`);
    assert.match(src, /prefers-reduced-transparency:\s*reduce/, `${rel} must handle prefers-reduced-transparency`);
    // Firefox invalidates the entire backdrop-filter declaration if url() is combined with blur().
    assert.doesNotMatch(src, /backdrop-filter\s*:[^;\n]*url\(/i, `${rel} must not use SVG url() inside backdrop-filter`);
  }
});

test('Smart Stack activity bento metrics and Liquid Glass slash command kbd footer', () => {
  const activity = readExt('activity-panel.js');
  assert.match(activity, /grid-template-columns:repeat\(4,1fr\)/);
  assert.match(activity, /metric-val/);
  assert.match(activity, /metric-key/);

  const slash = readExt('slash-commands.js');
  assert.match(slash, /<kbd>Tab<\/kbd>/);
  assert.match(slash, /<kbd>Enter<\/kbd>/);
  assert.match(slash, /<kbd>Esc<\/kbd>/);

  const controls = readExt('page-controls.js');
  assert.match(controls, /\.part\.kind-llm/);
  assert.match(controls, /\.part\.kind-ctx/);
  assert.match(controls, /@keyframes chip-glint-a/);
  assert.match(controls, /@keyframes stats-sweep/);
});
