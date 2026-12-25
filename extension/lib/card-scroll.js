// Follows the active running tool card in the chat transcript, pauses automatically as soon as the
// user scrolls up (via scrollbar, wheel, touch, or keys), and resumes once the user scrolls back
// all the way to the bottom.
(function (root) {
  'use strict';

  const BOTTOM_RESUME_PX = 16;
  const MOVE_UP_PX = 2;
  const USER_UP_COOLDOWN_MS = 180;
  const PROGRAMMATIC_WINDOW_MS = 500;
  const UP_KEYS = new Set(['ArrowUp', 'PageUp', 'Home']);

  function createAutoScroll({ win = root, doc = root.document, getComposerTop = null, now = () => Date.now() } = {}) {
    let following = true;
    let scroller = null;
    let cleanupScroller = null;
    let docBound = false;
    let lastScrollTop = 0;
    let lastUserUpAt = -Infinity;
    let programmaticUntil = -Infinity;
    let programmaticDir = null;
    let programmaticTargetTop = null;
    let pendingTarget = null;
    let rafId = 0;
    let touchStartY = null;
    let resumeTimer = null;

    function cancelResume() {
      if (resumeTimer !== null) clearTimeout(resumeTimer);
      resumeTimer = null;
    }

    function inTranscript(target) {
      for (let node = target; node; node = node.parentElement) {
        if (node === scroller) return true;
        if (node.tagName === 'ASIDE' || canScrollVertically(node) && win.getComputedStyle && isOverflowScrollable(win.getComputedStyle(node))) return false;
      }
      return scroller === rootScroller();
    }

    function rootScroller() {
      if (!doc) return null;
      return doc.scrollingElement || doc.documentElement || doc.body || null;
    }

    function isOverflowScrollable(style) {
      if (!style) return false;
      const ov = style.overflowY || style.overflow || '';
      return ov === 'auto' || ov === 'scroll' || ov === 'overlay';
    }

    function canScrollVertically(node) {
      if (!node || typeof node.scrollHeight !== 'number' || typeof node.clientHeight !== 'number') return false;
      return node.scrollHeight > node.clientHeight + 2;
    }

    function findScroller(target) {
      if (!doc || !target) return rootScroller();
      const getStyle = typeof win.getComputedStyle === 'function' ? (n) => win.getComputedStyle(n) : () => null;
      let firstOverflowNode = null;
      for (let node = target.parentElement; node && node !== doc.documentElement; node = node.parentElement) {
        if (node.tagName === 'ASIDE' || node.localName?.startsWith('dsx-')) continue;
        if (typeof node.hasAttribute === 'function' && node.hasAttribute('data-dsx-ui')) continue;
        const style = getStyle(node);
        if (isOverflowScrollable(style)) {
          if (canScrollVertically(node)) return node;
          firstOverflowNode = firstOverflowNode || node;
        }
      }
      const rootEl = rootScroller();
      if (canScrollVertically(rootEl)) return rootEl;
      return firstOverflowNode || rootEl;
    }

    function maxScrollTop(el) {
      if (!el) return 0;
      return Math.max(0, (el.scrollHeight || 0) - (el.clientHeight || 0));
    }

    function pauseFollowing() {
      cancelResume();
      following = false;
      lastUserUpAt = now();
      programmaticUntil = -Infinity;
      programmaticDir = null;
      programmaticTargetTop = null;
      pendingTarget = null;
    }

    function isInChatEditable(event) {
      const target = event && event.target;
      if (!target || target.nodeType !== 1) return false;
      if (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT') return true;
      return Boolean(target.isContentEditable || (typeof target.closest === 'function' && target.closest('[contenteditable="true"], dsx-terminal, dsx-menus, dsx-commands')));
    }

    function handleWheel(event) {
      if (!event || event.deltaY === undefined) return;
      if (event.deltaY < 0 && inTranscript(event.target) && !isInChatEditable(event)) pauseFollowing();
    }

    function handleTouchStart(event) {
      if (!inTranscript(event?.target)) { touchStartY = null; return; }
      const touch = event && event.touches && event.touches[0];
      touchStartY = touch ? touch.clientY : null;
    }

    function handleTouchMove(event) {
      if (touchStartY === null || isInChatEditable(event)) return;
      const touch = event && event.touches && event.touches[0];
      if (!touch) return;
      // Moving the finger downward scrolls the viewport upward toward older messages.
      if (touch.clientY - touchStartY > 4) pauseFollowing();
      touchStartY = touch.clientY;
    }

    function handleTouchEnd() {
      touchStartY = null;
    }

    function handleKeyDown(event) {
      if (!event || isInChatEditable(event)) return;
      if (event.target !== doc.body && event.target !== doc.documentElement && !inTranscript(event.target)) return;
      if (UP_KEYS.has(event.key) || (event.key === ' ' && event.shiftKey)) {
        pauseFollowing();
      }
    }

    function bindDocumentListeners() {
      if (docBound || !doc || typeof doc.addEventListener !== 'function') return;
      docBound = true;
      doc.addEventListener('wheel', handleWheel, { passive: true, capture: true });
      doc.addEventListener('touchstart', handleTouchStart, { passive: true, capture: true });
      doc.addEventListener('touchmove', handleTouchMove, { passive: true, capture: true });
      doc.addEventListener('touchend', handleTouchEnd, { passive: true, capture: true });
      doc.addEventListener('keydown', handleKeyDown, { passive: true, capture: true });
    }

    function handleScroll() {
      if (!scroller) return;
      const currentTop = Number(scroller.scrollTop) || 0;
      const maxTop = maxScrollTop(scroller);
      const t = now();
      const inProgrammatic = t <= programmaticUntil;
      const delta = currentTop - lastScrollTop;

      const expectedDown = inProgrammatic && programmaticDir === 'down';
      const expectedUp = inProgrammatic && programmaticDir === 'up' && (programmaticTargetTop === null || currentTop >= programmaticTargetTop - 4);

      if (delta < -MOVE_UP_PX && !expectedUp) {
        pauseFollowing();
        lastScrollTop = currentTop;
        return;
      }

      if (!following) {
        cancelResume();
        const cooledDown = t - lastUserUpAt >= USER_UP_COOLDOWN_MS;
        const atBottom = maxTop > 0 && (maxTop - currentTop) <= BOTTOM_RESUME_PX;
        if (delta >= 0 && cooledDown && atBottom) {
          following = true;
        } else if (delta > 0 && atBottom) {
          resumeTimer = setTimeout(() => {
            resumeTimer = null;
            if (scroller && maxScrollTop(scroller) - scroller.scrollTop <= BOTTOM_RESUME_PX) following = true;
          }, USER_UP_COOLDOWN_MS - (t - lastUserUpAt));
        }
      }

      if (expectedDown && programmaticTargetTop !== null && Math.abs(currentTop - programmaticTargetTop) <= 2) {
        programmaticUntil = -Infinity;
      }
      lastScrollTop = currentTop;
    }

    function attachScroller(next) {
      if (!next || next === scroller) return;
      if (cleanupScroller) cleanupScroller();
      scroller = next;
      lastScrollTop = Number(scroller.scrollTop) || 0;
      const scrollTarget = scroller === rootScroller() && doc ? doc : scroller;
      if (scrollTarget && typeof scrollTarget.addEventListener === 'function') {
        scrollTarget.addEventListener('scroll', handleScroll, { passive: true });
        cleanupScroller = () => {
          if (typeof scrollTarget.removeEventListener === 'function') {
            scrollTarget.removeEventListener('scroll', handleScroll, { passive: true });
          }
          cleanupScroller = null;
        };
      }
      bindDocumentListeners();
    }

    function prefersReducedMotion() {
      return Boolean(win && typeof win.matchMedia === 'function' && win.matchMedia('(prefers-reduced-motion: reduce)').matches);
    }

    function viewportBounds(el) {
      const rootEl = rootScroller();
      const winH = Number(win && win.innerHeight) || Number(el && el.clientHeight) || 0;
      if (!el || el === rootEl || typeof el.getBoundingClientRect !== 'function') {
        return { top: 0, bottom: winH };
      }
      const rect = el.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom };
    }

    function applyScroll(host) {
      if (!following || !host || !host.isConnected || typeof host.getBoundingClientRect !== 'function') return;
      const el = findScroller(host);
      if (!el) return;
      attachScroller(el);
      const cardRect = host.getBoundingClientRect();
      if (!cardRect || (cardRect.width === 0 && cardRect.height === 0)) return;
      const bounds = viewportBounds(el);
      let effectiveBottom = bounds.bottom;
      if (typeof getComposerTop === 'function') {
        const composerTop = getComposerTop();
        if (Number.isFinite(composerTop) && composerTop > bounds.top + 120 && composerTop < bounds.bottom) {
          effectiveBottom = Math.min(bounds.bottom, composerTop - 14);
        }
      }
      let delta = 0;
      if (cardRect.bottom > effectiveBottom - 8) {
        const wanted = (cardRect.bottom + 16) - effectiveBottom;
        const cardTooTall = cardRect.height > (effectiveBottom - bounds.top - 24);
        delta = cardTooTall ? Math.max(0, Math.min(wanted, cardRect.top - (bounds.top + 16))) : wanted;
      } else if (cardRect.top < bounds.top + 12) {
        delta = cardRect.top - (bounds.top + 16);
      }
      if (Math.abs(delta) < 4) return;
      const maxTop = maxScrollTop(el);
      const nextTop = Math.max(0, Math.min((Number(el.scrollTop) || 0) + delta, maxTop));
      if (Math.abs(nextTop - (Number(el.scrollTop) || 0)) < 2) return;

      programmaticDir = nextTop >= (Number(el.scrollTop) || 0) ? 'down' : 'up';
      programmaticTargetTop = nextTop;
      programmaticUntil = now() + PROGRAMMATIC_WINDOW_MS;
      if (typeof el.scrollTo === 'function' && !prefersReducedMotion()) {
        try {
          el.scrollTo({ top: nextTop, behavior: 'smooth' });
          return;
        } catch {
          // Fall back to direct assignment on custom elements or fake DOMs.
        }
      }
      el.scrollTop = nextTop;
      lastScrollTop = nextTop;
    }

    function schedule(host) {
      if (!following || !host) return;
      pendingTarget = host;
      if (rafId) return;
      const raf = typeof win.requestAnimationFrame === 'function' ? win.requestAnimationFrame : null;
      if (!raf) {
        const target = pendingTarget;
        pendingTarget = null;
        applyScroll(target);
        return;
      }
      rafId = raf(() => {
        rafId = 0;
        const target = pendingTarget;
        pendingTarget = null;
        if (target) applyScroll(target);
      });
    }

    function reset() {
      cancelResume();
      following = true;
      lastUserUpAt = -Infinity;
      programmaticUntil = -Infinity;
      programmaticDir = null;
      programmaticTargetTop = null;
      pendingTarget = null;
      if (rafId && typeof win.cancelAnimationFrame === 'function') {
        win.cancelAnimationFrame(rafId);
      }
      rafId = 0;
      if (scroller) lastScrollTop = Number(scroller.scrollTop) || 0;
    }

    function destroy() {
      reset();
      if (cleanupScroller) cleanupScroller();
      if (docBound && doc && typeof doc.removeEventListener === 'function') {
        doc.removeEventListener('wheel', handleWheel, { passive: true, capture: true });
        doc.removeEventListener('touchstart', handleTouchStart, { passive: true, capture: true });
        doc.removeEventListener('touchmove', handleTouchMove, { passive: true, capture: true });
        doc.removeEventListener('touchend', handleTouchEnd, { passive: true, capture: true });
        doc.removeEventListener('keydown', handleKeyDown, { passive: true, capture: true });
        docBound = false;
      }
      scroller = null;
    }

    return {
      follow: schedule,
      isFollowing: () => following,
      reset,
      destroy,
    };
  }

  const api = { createAutoScroll };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DsxCardScroll = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
