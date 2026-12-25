// Arena draws two different composers: a textarea named "message" on a comparison (/c/<id>), and a ProseMirror
// editor with no textarea and no form on Agent Mode (/agent/<id>). The provider has to find both, or the toolbar
// never mounts and a tool result has nowhere to be typed.
const { test } = require('node:test');
const assert = require('node:assert');

// ui.js only calls DsxProviders.define at load, so a stand-in is enough to read the provider. It reads `document`
// when it is asked to find something, not at load, so the fake page stays installed for the whole case.
function withPage(query, run) {
  const saved = { providers: globalThis.DsxProviders, document: globalThis.document };
  let config = null;
  globalThis.DsxProviders = { define: (id, value) => { config = { id, value }; } };
  globalThis.document = { querySelector: query };
  try {
    delete require.cache[require.resolve('../../extension/providers/arena/ui.js')];
    require('../../extension/providers/arena/ui.js');
    return run(config.value);
  } finally {
    if (saved.providers === undefined) delete globalThis.DsxProviders;
    else globalThis.DsxProviders = saved.providers;
    if (saved.document === undefined) delete globalThis.document;
    else globalThis.document = saved.document;
  }
}

const TEXTAREA = { tagName: 'TEXTAREA', value: 'typed into the textarea' };
const EDITOR = { tagName: 'DIV', innerText: 'typed into the editor' };

function reviewPanel(title) {
  const clicks = { close: 0, vote: 0 };
  const close = {
    textContent: '',
    getAttribute: (name) => name === 'aria-label' ? 'Close review panel' : null,
    hasAttribute: () => false,
    click: () => { clicks.close += 1; },
  };
  const votes = ['Yes', 'No', 'Keep working'].map((textContent) => ({
    textContent,
    getAttribute: () => null,
    hasAttribute: () => false,
    click: () => { clicks.vote += 1; },
  }));
  const panel = {
    querySelectorAll: (selector) => selector === 'button[aria-label]' ? [close] : selector === 'button' ? [close, ...votes] : [],
  };
  const heading = {
    textContent: title,
    closest: (selector) => selector === 'div[tabindex="-1"]' ? panel : null,
  };
  const root = {
    querySelectorAll: (selector) => selector === 'span' ? [heading] : selector === 'button' ? [close, ...votes] : [],
  };
  return { root, clicks };
}

test('a comparison finds the textarea named message', () => {
  withPage((selector) => (selector.includes('textarea[name="message"]') ? TEXTAREA : null), ({ ui }) => {
    assert.strictEqual(ui.composer.find(), TEXTAREA);
    assert.strictEqual(ui.composer.text(), 'typed into the textarea');
  });
});

test('an agent chat finds the ProseMirror editor when there is no textarea', () => {
  withPage((selector) => (selector.includes('div.tiptap') ? EDITOR : null), ({ ui }) => {
    assert.strictEqual(ui.composer.find(), EDITOR);
    assert.strictEqual(ui.composer.text(), 'typed into the editor');
  });
});

test('a page with neither composer answers null and empty, not a throw', () => {
  withPage(() => null, ({ ui }) => {
    assert.strictEqual(ui.composer.find(), null);
    assert.strictEqual(ui.composer.text(), '');
    assert.strictEqual(ui.composer.setText('x'), false);
  });
});

// The composer is not in the page on the first passes, and the box finder reads its parent. Asking it about
// nothing threw on every mutation pass of a loading page, so mount has to answer before it asks.
test('mount does not ask for a composer box when there is no composer', () => {
  withPage(() => null, ({ ui }) => {
    let asked = false;
    const box = ui.composer.mount({}, { findComposerBox: () => { asked = true; return null; } });
    assert.strictEqual(asked, false, 'the box finder is left alone');
    assert.strictEqual(box, null, 'and mount reports that it placed nothing');
  });
});

test('Arena task-review panel closes without casting a vote after local work settles', () => {
  withPage(() => null, ({ ui }) => {
    const panel = reviewPanel('Was this task successful?');
    ui.dismissPrompt(panel.root, { localToolWorkPending: true });
    assert.strictEqual(panel.clicks.close, 0, 'pending tool work keeps the panel available for the page hook to resume');
    ui.dismissPrompt(panel.root);
    ui.dismissPrompt(panel.root);
    assert.strictEqual(panel.clicks.close, 1);
    assert.strictEqual(panel.clicks.vote, 0);
  });
});

test('an unrelated review panel is not closed', () => {
  withPage(() => null, ({ ui }) => {
    const panel = reviewPanel('Was this response helpful?');
    ui.dismissPrompt(panel.root);
    assert.strictEqual(panel.clicks.close, 0);
    assert.strictEqual(panel.clicks.vote, 0);
  });
});
