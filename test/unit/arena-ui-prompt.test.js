const { test } = require('node:test');
const assert = require('node:assert');

function loadProvider() {
  const saved = globalThis.DsxProviders;
  let config = null;
  globalThis.DsxProviders = { define: (id, value) => { config = { id, value }; } };
  try {
    delete require.cache[require.resolve('../../extension/providers/arena/ui.js')];
    require('../../extension/providers/arena/ui.js');
  } finally {
    if (saved === undefined) delete globalThis.DsxProviders;
    else globalThis.DsxProviders = saved;
  }
  return config.value;
}

test('sidebar linkSelector matches both /c/ and /agent/ chats', () => {
  const ui = loadProvider().ui;
  assert.ok(ui.sidebar.linkSelector.includes('a[href*="/c/"]'));
  assert.ok(ui.sidebar.linkSelector.includes('a[href*="/agent/"]'));
});

test('dismissPrompt ignores voting-like buttons inside chat message bubbles', () => {
  const ui = loadProvider().ui;
  const clicked = new Array();
  const makeBtn = (label, inMessage) => ({
    textContent: label,
    attrs: new Set(),
    hasAttribute(name) { return this.attrs.has(name); },
    setAttribute(name) { this.attrs.add(name); },
    closest(sel) { return inMessage && sel === '[data-chat-message-id]' ? {} : null; },
    click() { clicked.push(label); },
  });
  const msgBtn = makeBtn('Skip', true);
  const cardBtn = makeBtn('Both are good', false);
  const root = {
    querySelectorAll(sel) { return sel === 'button' ? new Array(msgBtn, cardBtn) : new Array(); },
  };
  ui.dismissPrompt(root);
  assert.deepStrictEqual(clicked, new Array('Both are good'));
});

test('dismissPrompt skips disabled buttons without poisoning them or tripping quiet cooldown', () => {
  const ui = loadProvider().ui;
  const clicked = [];
  const skipBtn = {
    textContent: 'Skip',
    disabled: true,
    attrs: new Set(),
    hasAttribute(name) { return this.attrs.has(name); },
    setAttribute(name) { this.attrs.add(name); },
    getAttribute() { return null; },
    click() { clicked.push('Skip'); },
  };
  const ariaDisabledBtn = {
    textContent: 'Continue with A',
    disabled: false,
    attrs: new Set(),
    hasAttribute(name) { return this.attrs.has(name); },
    setAttribute(name) { this.attrs.add(name); },
    getAttribute(name) { return name === 'aria-disabled' ? 'true' : null; },
    click() { clicked.push('Continue with A'); },
  };
  const root = {
    querySelectorAll(sel) { return sel === 'button' ? [skipBtn, ariaDisabledBtn] : []; },
  };
  ui.dismissPrompt(root);
  assert.deepStrictEqual(clicked, []);
  assert.strictEqual(skipBtn.hasAttribute('data-dsx-hidden'), false);
  assert.strictEqual(ariaDisabledBtn.hasAttribute('data-dsx-hidden'), false);

  skipBtn.disabled = false;
  ui.dismissPrompt(root);
  assert.deepStrictEqual(clicked, ['Skip']);
});

test('dismissPrompt clicks Skip inside [data-testid="battle-card"] inside a message wrapper', () => {
  const ui = loadProvider().ui;
  const clicked = [];
  const battleSkip = {
    textContent: 'Skip',
    attrs: new Set(),
    hasAttribute(name) { return this.attrs.has(name); },
    setAttribute(name) { this.attrs.add(name); },
    closest(sel) { return (sel === '[data-chat-message-id]' || sel === '[data-testid="battle-card"]') ? {} : null; },
    click() { clicked.push('battle-Skip'); },
  };
  const msgSkip = {
    textContent: 'Skip',
    attrs: new Set(),
    hasAttribute(name) { return this.attrs.has(name); },
    setAttribute(name) { this.attrs.add(name); },
    closest(sel) { return sel === '[data-chat-message-id]' ? {} : null; },
    click() { clicked.push('msg-Skip'); },
  };
  const root = {
    querySelectorAll(sel) { return sel === 'button' ? [msgSkip, battleSkip] : []; },
  };
  ui.dismissPrompt(root);
  assert.deepStrictEqual(clicked, ['battle-Skip']);
});
