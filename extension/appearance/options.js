/* Storm Folio: local visual preferences only. No host-page or network access. */
(() => {
  'use strict';
  const KEY = 'obsidianStudioVisualPrefsV1';
  // Keep the saved schema compatible. The old accent and surface are not choices.
  function normalize(value) {
    const v = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    return { theme: v.theme === 'default' ? 'default' : 'obsidian',
      accent: 'iris', surface: 'smoke', quiet: v.quiet === true, interactive: v.interactive === true };
  }
  const equal = (a, b) => a.theme === b.theme && a.quiet === b.quiet && a.interactive === b.interactive;
  async function load(store) { return normalize((await store.get(KEY))[KEY]); }
  async function save(store, draft) { await store.set({ [KEY]: normalize(draft) }); }

  async function bind(doc, store, onChanged) {
    const $ = id => doc.getElementById(id);
    const form = $('controls'), controls = $('controls-inner'), folio = $('folio'),
      original = $('original'), quiet = $('quiet'), apply = $('apply'), reset = $('reset'),
      interactive = $('interactive'), status = $('status');
    let committed = normalize(null), draft = normalize(null), ready = false, writing = false;
    function draw() {
      const off = draft.theme === 'default', locked = !ready || writing;
      controls.disabled = locked;
      folio.checked = !off;
      original.checked = off;
      quiet.checked = draft.quiet;
      quiet.disabled = locked || off;
      interactive.checked = draft.interactive;
      interactive.disabled = locked || off || draft.quiet;
      apply.disabled = locked || equal(draft, committed);
      reset.disabled = locked || off;
    }
    const report = message => { status.textContent = message; };
    const savedText = () => committed.theme === 'default'
      ? 'Settings saved: original site appearance.' : 'Settings saved: Storm Folio.';
    form.addEventListener('change', () => {
      if (!ready || writing) return;
      draft = normalize({ theme: original.checked ? 'default' : 'obsidian', quiet: quiet.checked, interactive: interactive.checked });
      draw();
      report(equal(draft, committed) ? savedText() : 'Unsaved changes. Choose Apply appearance to save.');
    });
    reset.addEventListener('click', () => {
      if (!ready || writing) return;
      draft = normalize({ ...draft, theme: 'default' });
      draw();
      report(equal(draft, committed) ? savedText() : 'Original selected. Choose Apply appearance to restore Arena’s styling.');
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (!ready || writing || equal(draft, committed)) return;
      const next = normalize(draft);
      writing = true; draw(); report('Saving appearance…');
      try { await save(store, next); committed = next; report(savedText()); }
      catch { report('Appearance not saved. Your changes are still here. Try Apply appearance again.'); }
      finally { writing = false; draw(); }
    });
    draw();
    try {
      committed = await load(store);
      draft = normalize(committed); ready = true; draw();
      report(committed.theme === 'default' ? 'Current setting: original site appearance.' : 'Current setting: Storm Folio.');
      onChanged?.addListener((changes, area) => {
        if (area !== 'local' || !Object.prototype.hasOwnProperty.call(changes, KEY) || writing) return;
        const modified = !equal(draft, committed);
        committed = normalize(changes[KEY].newValue);
        if (!modified) draft = normalize(committed);
        draw();
        report(equal(draft, committed) ? savedText() : 'Settings changed elsewhere. Apply to keep your edits.');
      });
    } catch {
      ready = false; draw(); report('Appearance storage is unavailable. Reopen settings from the extension and try again.');
    }
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { normalize, load, save, bind };
  if (typeof document !== 'undefined') {
    const api = typeof browser !== 'undefined' ? browser : (typeof chrome !== 'undefined' ? chrome : null);
    void bind(document, api?.storage?.local, api?.storage?.onChanged);
  }
})();
