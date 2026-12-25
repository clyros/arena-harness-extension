/* Storm Folio: dated native presentation anchors only. Structural evidence:
   November audit plus bounded, offline-tested December variants. No page text, user data,
   editor values, transports, shadow roots, native events or geometry inference.
   Unknown/ambiguous surfaces remain native. This module owns only its role attrs. */
(() => {
  'use strict';
  if (window.top !== window || !document.documentElement) return;
  const root = document.documentElement;
  const key = 'data-obstudio-role';
  const applied = new Map();
  const appearance = 'data-obstudio-appearance';
  const shellSel = 'div[class~="group/sidebar-wrapper"].flex.min-h-svh.w-full';
  const mainSel = 'main.bg-background.relative.min-h-svh.w-full.flex-1.overflow-x-auto';
  const presentSel = 'div[role="presentation"].max-w-2xl.relative.flex.w-full.flex-col';
  const composerBase = 'div.bg-surface-secondary.relative.w-full[class~="rounded-[14px]"].border';
  const mediumComposer = composerBase + '.border-border-medium:not(.border-border-faint)[class~="transition-[border-color,box-shadow]"]';
  const composerSel = composerBase + '.border-border-faint:not(.border-border-medium),' + mediumComposer;
  const editorPath = ':scope > div.flex.w-full.flex-col.items-start.justify-center.p-2 > div.flex.w-full.flex-col.items-start.justify-center > div.flex.w-full.items-end.gap-2 > div.min-w-0.flex-1[class~="min-h-[32px]"] > div.editor-content[class~="max-h-[40vh]"][class~="min-h-[32px]"][class~="md:min-h-[32px]"],:scope > div.flex.w-full.flex-col.items-start.justify-center.p-2 > div.flex.w-full.flex-col.items-start.justify-center > div.flex.w-full.items-end.gap-2 > div.min-w-0.flex-1[class~="min-h-[32px]"][class~="md:min-h-[80px]"] > div.editor-content[class~="max-h-[40vh]"][class~="min-h-[32px]"][class~="md:min-h-[80px]"]';
  const editorSel = 'div.editor-content';
  const headingSel = 'h1.header-5xl';
  const groupCore = 'div[role="group"].pointer-events-auto.w-full.items-center.gap-2[class~="max-md:flex-nowrap"][class~="max-md:overflow-x-auto"][class~="md:flex-wrap"][class~="md:justify-center"]';
  const groupSel = groupCore + '.flex.pb-3[class~="md:hidden"],' + groupCore + '.hidden.pt-3[class~="md:flex"]';
  const chipSel = '.border-border-medium.bg-surface-primary.inline-flex.h-8.shrink-0.items-center[class~="gap-1.5"].rounded-lg.border.px-3';
  const suggestionSel = 'button[type="button"].body-sm.text-text-primary[class~="hover:bg-surface-tertiary"].flex.w-full.items-center[class~="gap-1.5"].rounded-md.p-3';
  const modeSel = 'button[role="combobox"][aria-label="Mode"][data-slot="tooltip-trigger"]';
  const closedModeSel = modeSel + '[aria-expanded="false"][data-state="closed"]';
  const sendSel = 'button[aria-label="Send message"]';
  const footerSel = 'div.flex.w-full.justify-between.gap-4.border-border-faint';
  const attachSel = 'button[type="button"].touch-hitbox.flex.size-8.flex-none.items-center.justify-center.rounded-md.transition-colors[aria-expanded="false"][aria-haspopup="dialog"][data-state="closed"][data-slot="tooltip-trigger"]';
  const sidebarHostSel = 'div[data-side="left"][data-variant="sidebar"][data-state]';
  const railSel = '[data-sidebar="sidebar"]';
  const navActionSel = 'a[data-sidebar="menu-button"][class~="peer/menu-button"],button[data-sidebar="menu-button"][class~="peer/menu-button"]';
  const cardSel = 'section.border-border-faint.bg-surface-secondary.flex.flex-col.gap-4.rounded-2xl.border.p-4[class~="sm:p-6"][class~="lg:px-10"]';
  const excluded = 'article,dialog,[role="article"],[role="log"],[role="alert"],[role="alertdialog"],[role="status"],[role="note"],[role="menu"],[role="listbox"],[role="dialog"],[aria-live],form,iframe,object,embed';
  const hidden = '[hidden],[inert],[aria-hidden="true"],[data-testid="app-shell-skeleton"],[data-testid="sidebar-history-skeleton"],.app-shell-skeleton,.sidebar-history-skeleton';
  const identity = '[data-slot], [data-sidebar]';
  let observer = null;
  let pending = 0;
  let freshMain = false;

  // Client rect existence is used solely for native visibility, never for
  // inferring widths, component identity, column geometry or card proximity.
  function visible(el) {
    if (!el || !el.isConnected || el.closest(hidden)) return false;
    const css = getComputedStyle(el);
    if (css.display === 'none' || css.visibility === 'hidden' || css.visibility === 'collapse') return false;
    // A display:contents structural wrapper has no box but its children can.
    return css.display === 'contents' ? [...el.children].some(visible) : el.getClientRects().length > 0;
  }
  function safe(el) { return visible(el) && !el.closest(excluded); }
  const all = (scope, sel) => [...scope.querySelectorAll(sel)].filter(safe);
  const direct = (scope, sel) => [...scope.children].filter(e => e.matches(sel) && safe(e));
  const one = list => list.length === 1 ? list[0] : null;
  const hasProtected = scope => !![...scope.querySelectorAll(excluded)].find(visible);
  const isClosed = el => el.getAttribute('aria-expanded') !== 'true' && el.getAttribute('data-state') !== 'open';
  const isDisabled = el => el.matches(':disabled,[aria-disabled="true"]');
  function hasOwnableAttr(el) {
    return !el.hasAttribute(key) || (applied.has(el) && el.getAttribute(key) === applied.get(el));
  }
  function mark(out, el, role) {
    if (el && safe(el) && hasOwnableAttr(el)) out.set(el, role);
  }
  // The tree outside audited opaque controls may contain only ancestors of
  // explicit anchors. Other visible branches (even an empty-looking widget)
  // are not guessed. Hidden responsive variants are ignored. SVG is treated
  // as opaque decoration only where it belongs to a verified anchor.
  function anchoredTree(scope, leaves, allowDecor = false) {
    const nodes = new Set([scope]);
    for (const leaf of leaves) {
      if (!scope.contains(leaf)) return false;
      for (let n = leaf; n && n !== scope; n = n.parentElement) nodes.add(n);
    }
    const opaque = new Set(leaves);
    function walk(n) {
      if (!visible(n)) return true;
      if (!safe(n)) return false;
      if (opaque.has(n)) return true;
      if (!nodes.has(n)) return allowDecor && ((n.matches('svg,hr') && !n.matches(identity)) || (n.matches('span.sr-only') && n.childElementCount === 0 && !n.hasAttribute('role')));
      // The harness injects its own dsx-* hosts (toolbar, status, todo/stats,
      // menus) inside the composer/main subtrees. They are the extension's own
      // UI, never a native wrapper to style: treat them as opaque, but only
      // when they sit outside every audited native leaf subtree.
      if (n.localName.startsWith('dsx-') || n.hasAttribute('data-dsx-arena-toolbar')) return true;
      // No custom-element host or possible shadow tree becomes a wrapper.
      if (n.localName.includes('-')) return false;
      return [...n.children].every(walk);
    }
    return walk(scope);
  }
  // A verified button is not an opaque boundary around another widget.
  function ordinaryContents(el) {
    return !el.querySelector('button,a,input,textarea,select,[contenteditable],[tabindex],[role]:not([role="img"])') &&
      ![...el.getElementsByTagName('*')].some(n => n.localName.includes('-'));
  }
  // December suggestion rows have a different surface signature. Require
  // only the previously audited decorative icon and plain label grammar;
  // do not take an unknown HTML/SVG widget opaque under a colored ancestor.
  function exactClasses(el, classes) {
    return el.classList.length === classes.length && classes.every(c => el.classList.contains(c));
  }
  function onlyAttrs(el, names) {
    return [...el.attributes].every(a => names.includes(a.localName) && !a.namespaceURI);
  }
  function suggestionIcon(el, variant = []) {
    if (!el || !el.matches('svg[aria-hidden="true"][width="16"][height="16"]') ||
        el.namespaceURI !== 'http://www.w3.org/2000/svg' ||
        !exactClasses(el, ['overflow-visible','pointer-events-none','select-none','shrink-0',...variant]) ||
        !onlyAttrs(el,['aria-hidden','class','fill','height','viewBox','width'])) return false;
    // No foreignObject/use/link, event/style/semantic attributes, or unknown
    // descendants; check names/structure, not path geometry or text values.
    const parts = {
      g:['fill','fill-rule'],
      path:['clip-rule','d','fill','fill-rule','stroke','stroke-linecap','stroke-width'],
      title:[], defs:[], clipPath:['id'], rect:['height','width']
    };
    return [...el.querySelectorAll('*')].every(n =>
      n.namespaceURI === el.namespaceURI &&
      Object.prototype.hasOwnProperty.call(parts,n.localName) &&
      onlyAttrs(n,parts[n.localName]));
  }
  function suggestionContents(button) {
    const children = [...button.children];
    const label = children.pop();
    if (!label?.matches('span') || label.hasAttributes() || label.childElementCount) return false;
    if (children.length === 2) {
      const [a,b] = children;
      return suggestionIcon(a,['dark:hidden']) && suggestionIcon(b,['hidden','dark:inline']);
    }
    if (children.length !== 1) return false;
    const icon = children[0];
    if (suggestionIcon(icon)) return true;
    return icon.matches('span') && onlyAttrs(icon,['class']) &&
      exactClasses(icon,['inline-flex','shrink-0','dark:text-black','dark:invert']) &&
      icon.childElementCount === 1 && suggestionIcon(icon.firstElementChild);
  }
  function chipGroup(group, out) {
    const compact = all(group, chipSel), rows = all(group, suggestionSel);
    if (compact.length && rows.length) return false;
    const chips = compact.length ? compact : rows;
    if (!chips.length || chips.length > 7) return false;
    if (!chips.every(chip => {
      if (!chip.matches('button,a[href],[role="button"]') || (chip.hasAttribute('role') && !chip.matches('[role="button"]')) ||
          chip.closest(excluded) || !ordinaryContents(chip) || (rows.length && !suggestionContents(chip))) return false;
      const p = chip.parentElement;
      return p === group || (p.parentElement === group && p.matches('div.flex') && !p.hasAttribute('role'));
    })) return false;
    if (!anchoredTree(group, chips, true)) return false;
    for (const chip of chips) if (isClosed(chip)) mark(out, chip, 'quick-chip');
    return true;
  }
  function nativeRail(shell, out) {
    const host = one(direct(shell, sidebarHostSel));
    if (!host) return;
    const rail = one(all(host, railSel));
    if (!rail || hasProtected(rail)) return;
    const outer = one(direct(rail,'div.flex.h-full.flex-col[class~="w-[calc(var(--sidebar-width)_-_1px)]"]'));
    const inner = outer && one(direct(outer,'div.ease-spring.flex.h-full[class~="w-[--sidebar-width]"].shrink-0.flex-col'));
    if (!outer || !inner) return;
    const header = one(direct(inner,'[data-sidebar="header"]'));
    const content = one(direct(inner,'[data-sidebar="content"]'));
    const footer = one(direct(inner,'[data-sidebar="footer"]'));
    if (!header || !content || !footer || ![...inner.children].filter(visible).every(c => [header,content,footer].includes(c))) return;
    const railToggle = direct(outer,'button[data-sidebar="rail"]');
    if (railToggle.length > 1 || ![...outer.children].filter(visible).every(c => [inner,...railToggle].includes(c)) || ![...rail.children].filter(visible).every(c=>c===outer)) return;
    const group = one(direct(content,'div[data-sidebar="group"].relative.flex.w-full.min-w-0.flex-col'));
    if (!group) return;
    const actions = all(group, navActionSel).filter(a => {
      const li = a.closest('li[data-sidebar="menu-item"]');
      const menu = li?.parentElement;
      return li && a.parentElement === li && menu?.matches('ul[data-sidebar="menu"]') && menu.parentElement === group;
    });
    if (actions.length !== 4 || !anchoredTree(group, actions, true)) return;
    // The captured unauthenticated-looking variant has an actual empty
    // history placeholder. Never infer emptiness from labels or values.
    const history = one(direct(content,'div.flex.flex-col.gap-6.pt-3'));
    if (!history || history.childNodes.length !== 0 || ![...content.children].filter(visible).every(c => c === group || c === history)) return;
    // No new geometry used to *find* a component. For optional art only,
    // prove there's a generous non-scrolling empty space below the menu.
    const emptySpace = host.getAttribute('data-state') === 'expanded' && content.clientHeight - group.clientHeight >= 190 && content.scrollHeight <= content.clientHeight + 1;
    mark(out, rail, 'rail');
    mark(out, header, 'rail-header');
    mark(out, content, emptySpace ? 'rail-endpaper' : 'rail-content');
    mark(out, footer, 'rail-footer');
    for (const a of actions) if (isClosed(a) && !isDisabled(a)) mark(out,a,'rail-action');
  }
  function approvedNativeHeader(column) {
    const head = one(direct(column,'div[class~="md:absolute"][class~="md:inset-x-0"][class~="md:top-0"][class~="md:z-20"]'));
    if (!head || hasProtected(head)) return null;
    const chrome = one(direct(head,'div[class~="from-surface-primary"][class~="to-surface-primary/0"].flex-shrink-0.bg-gradient-to-b[class~="from-75%"]'));
    if (!chrome || ![...head.children].filter(visible).every(c=>c===chrome)) return null;
    const mobile = one(direct(chrome,'div.flex.flex-col[class~="md:hidden"]'));
    const desktop = one(direct(chrome,'div.hidden[class~="min-h-[52px]"].items-center.gap-2[class~="md:flex"]'));
    if (!!mobile === !!desktop) return null;
    const variant = mobile || desktop;
    if (![...chrome.children].filter(visible).every(c=>c===variant)) return null;
    const controls = all(variant,'button.inline-flex.items-center.justify-center.gap-2.whitespace-nowrap');
    if (controls.length !== (mobile ? 3 : 2) || controls.some(c=>!isClosed(c))) return null;
    const spacers = all(variant,mobile ? 'div.flex.min-w-0.justify-center' : 'div.absolute.bottom-0.end-0.start-0.top-0');
    const spacer = one(spacers);
    if (!spacer || spacer.childNodes.length !== 0 || !anchoredTree(variant,[...controls,spacer],true)) return null;
    // Only the verified native chrome substrate may be colored; its
    // exact controls remain opaque, native, and unmodified.
    return {head,chrome};
  }
  function ordinaryEditor(editor) {
    // Test element structure only. Never read the draft, text nodes or values.
    if (!editor.childElementCount) return true;
    let textHost = editor;
    if (!editor.matches('[contenteditable="true"],[contenteditable="plaintext-only"]')) {
      const child = editor.firstElementChild;
      if (editor.childElementCount !== 1 || !child.matches('div.tiptap[contenteditable="true"]:is(.ProseMirror,[role="textbox"])')) return false;
      textHost = child;
    }
    return !textHost.querySelector(':not(p,br),[role],[tabindex],[contenteditable]');
  }
  function composerControls(composer, editor) {
    if (!ordinaryEditor(editor)) return null;
    const footers = all(composer, footerSel);
    if (!footers.length && composer.matches(mediumComposer) && anchoredTree(composer,[editor])) return {};
    const footer = one(footers);
    const frame = editor.closest('div.flex.w-full.flex-col.items-start.justify-center.p-2');
    if (!frame || !footer || footer.parentElement !== frame) return null;
    const left = one(direct(footer,'div.me-1.flex.min-w-0.items-center.h-8.gap-2'));
    const mode = left && one(direct(left,modeSel));
    const send = one(all(footer,sendSel + '[type="button"].touch-hitbox.inline-flex.items-center.justify-center.h-8.w-8'));
    const trigger = send?.parentElement, right = trigger?.parentElement;
    if (!mode || !send || !trigger?.matches('span.inline-block[data-slot="tooltip-trigger"]') ||
        !right?.matches('div.flex.items-center.gap-2') || right === left || right.parentElement !== footer ||
        !ordinaryContents(mode) || !ordinaryContents(send)) return null;
    const state = mode.getAttribute('data-state'), expanded = mode.getAttribute('aria-expanded');
    if (!((state === 'closed' && expanded === 'false') || (state === 'open' && expanded === 'true'))) return null;
    const attachments = direct(left,attachSel);
    if (attachments.length > 1 || attachments.some(a => !ordinaryContents(a))) return null;
    // A second tooltip is not evidence of a native model picker. A missing
    // Send label is not evidence of a send button. Unknown branches veto the
    // aggregate; never assign roles to them or replace the controls.
    return anchoredTree(composer,[editor,mode,send,...attachments]) ? {footer,mode,send} : null;
  }
  function nativeLanding(shell, main, out) {
    if (!main || hasProtected(main) || !hasOwnableAttr(main) || !hasOwnableAttr(shell)) return;
    const presentation = one(all(main, presentSel));
    const headline = one(all(main, headingSel));
    if (!presentation || !headline) return;
    // Actual chain is a flex landing view; do not use generic headings/forms.
    const stack = presentation.parentElement;
    const column = stack?.parentElement;
    const wrap = column?.parentElement;
    if (!stack?.matches('div.relative.flex.flex-1.flex-col.items-center.px-4[class~="md:justify-center"]') ||
        !column?.matches('div.relative.flex.h-full.flex-col') ||
        !wrap?.matches('div.min-h-0.flex-1.overflow-hidden') || wrap.parentElement !== main) return;
    const composer = one(all(presentation, composerSel));
    const editor = composer && one(all(composer, editorSel));
    if (!composer || !editor || !composer.parentElement?.matches('div.order-2') ||
        composer.parentElement.parentElement !== presentation || !hasOwnableAttr(composer)) return;
    if (all(main, editorSel).length !== 1 || one(all(composer, editorPath)) !== editor) return;
    const groups = all(presentation, groupSel);
    if (groups.length !== 1) return;
    const group = groups[0];
    const chipsWrap = group.parentElement;
    const desktopGroup = group.matches('.hidden.pt-3[class~="md:flex"]');
    // Captured responsive variant: the desktop chip wrapper is display:contents
    // on mobile. Its empty order-3 slot still has a rect even while its own
    // chip group is hidden. Validate the exact two native children in both
    // cases; include only the empty slot in the anchored walk, never treat
    // arbitrary contents wrappers or inactive groups as opaque decorations.
    const desktopWrap = one([...presentation.children].filter(c => c.matches('div.contents[class~="md:absolute"][class~="md:start-0"][class~="md:top-full"][class~="md:z-10"][class~="md:block"][class~="md:w-full"][class~="md:max-h-[calc(50dvh-6rem)]"][class~="md:overflow-y-auto"]')));
    if (!desktopWrap || desktopWrap.children.length !== 2 || [...desktopWrap.childNodes].some(n => n.nodeType !== Node.ELEMENT_NODE && n.nodeType !== Node.COMMENT_NODE)) return;
    const desktopChips = one([...desktopWrap.children].filter(c => c.matches(groupCore + '.hidden.pt-3[class~="md:flex"]')));
    const spacer = one([...desktopWrap.children].filter(c => c.matches('div.order-3') && !c.hasAttribute('role')));
    if (!desktopChips || !spacer || spacer.childNodes.length !== 0) return;
    if (desktopGroup ? chipsWrap !== desktopWrap || group !== desktopChips : chipsWrap !== presentation || visible(desktopChips)) return;
    const titleBox = headline.parentElement;
    if (!titleBox?.matches('div.flex.w-full[class~="max-w-[800px]"].flex-col.items-center')) return;
    const logo = one(direct(titleBox,'div.flex.items-center.mb-4[class~="motion-safe:animate-in"]'));
    if (!logo || logo.children.length !== 1 || !logo.firstElementChild.matches('svg.h-6.w-auto[class~="sm:h-7"]')) return;
    const header = approvedNativeHeader(column);
    if (!header) return;
    const files = direct(presentation,'input[type="file"][tabindex="-1"]');
    if (files.length > 1) return;
    const proposed = new Map();
    if (!chipGroup(group, proposed)) return;
    if (!anchoredTree(main, [header.head,headline,logo,composer,group,...(spacer?[spacer]:[]),...files], true)) return;
    const controls = composerControls(composer,editor);
    if (!controls) {
      // Only these verified sibling buttons set their own foreground AND
      // background. Do not tint the native headline/header, clear shell/main
      // backgrounds, or apply any role to an uncertain composer subtree.
      for (const [el, role] of proposed) out.set(el, role);
      return;
    }
    const {footer,mode,send} = controls;
    mark(proposed, shell, 'shell');
    mark(proposed, main, 'main');
    mark(proposed, presentation, 'presentation');
    mark(proposed, headline, 'headline');
    mark(proposed, header.chrome, 'header-chrome');
    mark(proposed, composer, 'composer');
    mark(proposed, editor, 'editor');
    mark(proposed, footer, 'composer-footer');
    if (mode?.matches(closedModeSel) && !isDisabled(mode)) mark(proposed, mode, 'mode');
    mark(proposed, send, 'send');
    for (const [el, role] of proposed) out.set(el, role);
  }
  function nativeLeaderboard(out) {
    const main = one(all(document,'main'));
    if (!main) return;
    const aside = one(all(main,'aside[class~="w-[232px]"]'));
    if (!aside || !(aside.matches('[aria-label="Leaderboards"]') || one(all(aside,'nav[aria-label="Leaderboards"]')))) return;
    const cards = all(main,cardSel);
    if (cards.length !== 3 || cards.some(c => aside.contains(c) || hasProtected(c))) return;
    // Only section substrate color/border. Never map chart, radio, tab,
    // score, semantic text or icon colors, nor install an art layer here.
    for (const c of cards) mark(out,c,'leaderboard-card');
  }
  function discover() {
    const next = new Map();
    const shell = one(all(document, shellSel));
    if (shell) {
      nativeRail(shell, next);
      const main = one(direct(shell, mainSel));
      if (main && all(document,'main,[role="main"]').length === 1) nativeLanding(shell,main,next);
    } else {
      nativeLeaderboard(next);
    }
    return next;
  }
  function reconcile(next) {
    for (const [node,owned] of applied) {
      if (next.get(node) !== owned || node.getAttribute(key) !== owned) {
        if (node.getAttribute(key) === owned) node.removeAttribute(key);
        applied.delete(node);
      }
    }
    for (const [node,role] of next) if (!applied.has(node) && !node.hasAttribute(key)) {
      node.setAttribute(key,role);
      applied.set(node,role);
    }
  }
  function scan() {
    pending = 0;
    if (root.getAttribute(appearance) !== 'obsidian') return reconcile(new Map());
    const next = discover();
    if (freshMain) {
      for (const [node, role] of applied) if (role === 'main' && next.get(node) === 'main' && node.getAttribute(key) === role) {
        node.removeAttribute(key); applied.delete(node);
      }
    }
    freshMain = false; reconcile(next);
  }
  function queue() { if (!pending) pending = requestAnimationFrame(scan); }
  function routeReceipt() { freshMain = true; queue(); }
  function sync() {
    if (root.getAttribute(appearance) !== 'obsidian') {
      observer?.disconnect(); observer = null;
      if (pending) cancelAnimationFrame(pending); pending = 0;
      window.removeEventListener('resize',queue);
      window.removeEventListener('popstate',routeReceipt); window.removeEventListener('pageshow',routeReceipt);
      freshMain = false;
      reconcile(new Map());
      return;
    }
    if (!observer) {
      observer = new MutationObserver(records => {
        const relevant = records.filter(record => !(record.target instanceof Element && record.target.closest('.obstudio-layer')));
        if (!relevant.length) return;
        if (relevant.some(r=>r.type==='childList' && r.target instanceof Element && !r.target.closest('.editor-content,button,a,[role=button],.obstudio-layer') && [...r.addedNodes,...r.removedNodes].some(n=>n instanceof Element && !n.matches('.obstudio-layer')))) freshMain=true;
        queue();
      });
      observer.observe(root,{subtree:true,childList:true,attributes:true,attributeFilter:[
        'class','style','hidden','inert','aria-hidden','aria-live','aria-label','aria-labelledby','aria-describedby','aria-current','aria-pressed','aria-selected','aria-checked','title','width','height','role','type','href','aria-expanded','aria-haspopup','aria-disabled','aria-readonly','disabled','readonly','contenteditable','data-slot','data-state','data-side','data-variant','data-sidebar','data-testid','tabindex'
      ]});
      window.addEventListener('resize',queue,{passive:true});
      window.addEventListener('popstate',routeReceipt,{passive:true}); window.addEventListener('pageshow',routeReceipt,{passive:true});
    }
    queue();
  }
  new MutationObserver(sync).observe(root,{attributes:true,attributeFilter:[appearance]});
  sync();
})();