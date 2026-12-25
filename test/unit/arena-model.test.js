// The model row on Arena: which model the composer will send with, and how much context it holds. Arena publishes
// neither — the picker lists names only, and no request carries a window — so the name is read from the page's own
// model button and the window from the model's family, with 0 meaning "not known" rather than a made-up number.
const { test } = require('node:test');
const assert = require('node:assert');

// ui.js only calls DsxProviders.define at load, so a stand-in that keeps the object is enough to read the provider
// without a page.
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

test('a known model family answers its published window', () => {
  const ui = loadProvider().ui;
  assert.strictEqual(ui.contextWindowFor('gemini-4-argon-high'), 1_000_000);
  assert.strictEqual(ui.contextWindowFor('gpt-6-luna-max'), 400_000);
  assert.strictEqual(ui.contextWindowFor('claude-sonnet-5-5-high'), 200_000);
  assert.strictEqual(ui.contextWindowFor('deepseek-v4.1-flash-max'), 128_000);
});

test('a model whose family is unknown answers 0, so the meter shows no ceiling', () => {
  const ui = loadProvider().ui;
  assert.strictEqual(ui.contextWindowFor('muse-ember-max'), 0);
  assert.strictEqual(ui.contextWindowFor('Router'), 0);
  assert.strictEqual(ui.contextWindowFor(''), 0);
});

test('a comparison is measured on its first model', () => {
  const ui = loadProvider().ui;
  assert.strictEqual(ui.contextWindowFor('gemini-4-argon-high vs gpt-6-luna-max'), 1_000_000);
});
