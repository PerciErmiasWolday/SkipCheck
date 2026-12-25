/**
 * In-page agent.
 *
 * `installAgent` is serialized by Playwright (`context.addInitScript`) and
 * executed inside every document before page scripts run. It must therefore
 * be completely self-contained: no imports, no references to module scope.
 * Type-only imports are fine because they are erased at compile time.
 *
 * Why an agent instead of many ad-hoc `page.evaluate` calls?
 *  - Element identity needs state that survives between evaluations: a
 *    WeakMap<Element, number> lives here for the lifetime of the document,
 *    and does not keep removed elements alive.
 *  - Helpers (visibility, selectors, regions) are defined once.
 *
 * All DOM-wide queries are O(n) in the number of elements; per-element
 * helpers are O(d) in the element's depth.
 */
import type {
  ElementInfo,
  FocusState,
  MainCandidate,
  MainCandidatesRaw,
  RawSkipLink,
  TargetRelation,
  VisibilityReason,
  VisibilityReport,
} from '../core/types.js';

export interface SkipcheckAgent {
  validateSelector(selector: string): boolean;
  detectMainCandidates(userSelector: string | null, commonIds: readonly string[]): MainCandidatesRaw;
  setMain(selector: string | null): boolean;
  detectSkipLinks(userSelector: string | null): RawSkipLink[];
  inspectFocus(): FocusState;
  isFocused(selector: string): boolean;
  visibilityOf(selector: string): VisibilityReport | null;
  scroll(): { x: number; y: number };
  settleAnimations(selector: string, maxMs: number): Promise<void>;
  waitForDomQuiet(quietMs: number, maxMs: number): Promise<boolean>;
  nextFrames(): Promise<void>;
}

declare global {
  interface Window {
    __skipcheckAgent?: SkipcheckAgent;
  }
}

export function installAgent(): void {
  if (window.__skipcheckAgent) return;

  const FOCUSABLE =
    'a[href], area[href], button, input, select, textarea, iframe, summary, [tabindex], [contenteditable]:not([contenteditable="false"]), audio[controls], video[controls]';
  const MAX_TEXT = 120;

  const ids = new WeakMap<Element, number>();
  let nextId = 1;
  let mainEl: Element | null = null;

  const idOf = (el: Element): number => {
    let id = ids.get(el);
    if (id === undefined) {
      id = nextId++;
      ids.set(el, id);
    }
    return id;
  };

  const clean = (text: string | null | undefined): string => {
    const t = (text ?? '').replace(/\s+/g, ' ').trim();
    return t.length > MAX_TEXT ? `${t.slice(0, MAX_TEXT - 1)}…` : t;
  };

  const uniqueId = (el: Element): boolean => el.id !== '' && document.querySelectorAll(`#${CSS.escape(el.id)}`).length === 1;

  /** Structural path, anchored at the nearest unique id. Stable across identical page loads. */
  const cssPath = (el: Element): string => {
    const parts: string[] = [];
    let cur: Element | null = el;
    while (cur && cur !== document.documentElement) {
      if (uniqueId(cur)) {
        parts.unshift(`#${CSS.escape(cur.id)}`);
        return parts.join(' > ');
      }
      const tag = cur.localName;
      let index = 1;
      for (let sib = cur.previousElementSibling; sib; sib = sib.previousElementSibling) {
        if (sib.localName === tag) index++;
      }
      parts.unshift(`${tag}:nth-of-type(${index})`);
      cur = cur.parentElement;
    }
    parts.unshift('html');
    return parts.join(' > ');
  };

  const implicitRole = (el: Element): string | null => {
    const tag = el.localName;
    if ((tag === 'a' || tag === 'area') && el.hasAttribute('href')) return 'link';
    if (tag === 'button' || tag === 'summary') return 'button';
    if (tag === 'select') return 'combobox';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'main') return 'main';
    if (tag === 'nav') return 'navigation';
    if (tag === 'input') {
      const type = (el.getAttribute('type') ?? 'text').toLowerCase();
      if (['button', 'submit', 'reset', 'image'].includes(type)) return 'button';
      if (type === 'checkbox' || type === 'radio') return type;
      return 'textbox';
    }
    return null;
  };

  /** Approximate accessible name: aria-labelledby > aria-label > label/alt > text > title. */
  const nameOf = (el: Element): string | null => {
    const labelledBy = el.getAttribute('aria-labelledby');
    if (labelledBy) {
      const text = labelledBy
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent ?? '')
        .join(' ');
      if (clean(text)) return clean(text);
    }
    const aria = el.getAttribute('aria-label');
    if (aria && clean(aria)) return clean(aria);
    if (el instanceof HTMLInputElement && el.labels && el.labels.length > 0) return clean(el.labels[0]?.textContent);
    const text = clean((el as HTMLElement).innerText ?? el.textContent);
    if (text) return text;
    const alt = el.querySelector('img[alt]')?.getAttribute('alt');
    if (alt) return clean(alt);
    const title = el.getAttribute('title');
    return title ? clean(title) : null;
  };

  const isRendered = (el: Element): boolean => {
    const withCheck = el as Element & { checkVisibility?: (o?: object) => boolean };
    if (typeof withCheck.checkVisibility === 'function') return withCheck.checkVisibility({ visibilityProperty: true });
    return el.getClientRects().length > 0;
  };

  /** Approximation of "reachable by Tab" used only for scoring/counting; real Tab presses decide reachability. */
  const sequentiallyFocusable = (el: Element): boolean => {
    const h = el as HTMLElement & { disabled?: boolean; inert?: boolean };
    if (typeof h.tabIndex !== 'number' || h.tabIndex < 0) return false;
    if (h.disabled === true) return false;
    if (el instanceof HTMLInputElement && el.type === 'hidden') return false;
    if (el.closest('[inert]')) return false;
    return isRendered(el);
  };

  const inBanner = (el: Element): boolean => {
    if (el.closest('[role="banner"]')) return true;
    const header = el.closest('header');
    return header !== null && header.parentElement?.closest('article, aside, main, nav, section') == null;
  };

  const parseClipArea = (clip: string): number | null => {
    const m = /rect\(\s*(-?[\d.]+)px,?\s*(-?[\d.]+)px,?\s*(-?[\d.]+)px,?\s*(-?[\d.]+)px\s*\)/.exec(clip);
    if (!m) return null;
    const [top, right, bottom, left] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
    return Math.max(0, right - left) * Math.max(0, bottom - top);
  };

  /** Heuristic perceivability check. Colour contrast and text-indent tricks are not evaluated. */
  const visibility = (el: Element): VisibilityReport => {
    const r = el.getBoundingClientRect();
    const rect = { x: r.x, y: r.y, width: r.width, height: r.height };
    const strong: VisibilityReason[] = [];
    const weak: VisibilityReason[] = [];
    const done = (): VisibilityReport => ({
      verdict: strong.length > 0 ? 'hidden' : weak.length > 0 ? 'uncertain' : 'visible',
      reasons: [...strong, ...weak],
      rect,
    });

    if (!el.isConnected) {
      strong.push('not_connected');
      return done();
    }
    if (el.getClientRects().length === 0) {
      strong.push('not_rendered');
      return done();
    }
    const style = getComputedStyle(el);
    if (style.visibility !== 'visible') strong.push('css_hidden');
    if (r.width < 2 || r.height < 2) strong.push('too_small');

    let opacity = 1;
    let visibleBox = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    let escapeStatic = style.position === 'absolute';
    const fixed = style.position === 'fixed';

    for (let node: Element | null = el; node && node !== document.documentElement; node = node.parentElement) {
      const s = node === el ? style : getComputedStyle(node);
      opacity *= Number(s.opacity);
      const clipArea = s.position === 'absolute' || s.position === 'fixed' ? parseClipArea(s.clip) : null;
      if (clipArea !== null && clipArea <= 1) strong.push('clipped');
      if (s.clipPath !== 'none') {
        const inset = /^inset\(\s*(\d+(?:\.\d+)?)%/.exec(s.clipPath);
        if (inset && Number(inset[1]) >= 50) strong.push('clipped');
        else weak.push('clip_path_unrecognized');
      }
      if (node !== el && !fixed) {
        const clipsOverflow = s.overflowX !== 'visible' || s.overflowY !== 'visible';
        const appliesToEl = !(escapeStatic && s.position === 'static');
        if (clipsOverflow && appliesToEl) {
          const a = node.getBoundingClientRect();
          visibleBox = {
            left: Math.max(visibleBox.left, a.left),
            top: Math.max(visibleBox.top, a.top),
            right: Math.min(visibleBox.right, a.right),
            bottom: Math.min(visibleBox.bottom, a.bottom),
          };
        }
        if (s.position !== 'static') escapeStatic = s.position === 'absolute';
      }
    }
    if (opacity < 0.05) strong.push('transparent');
    const area = Math.max(0, visibleBox.right - visibleBox.left) * Math.max(0, visibleBox.bottom - visibleBox.top);
    if (area < 4 && r.width >= 2 && r.height >= 2) strong.push('clipped_by_ancestor');

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const inViewport = {
      left: Math.max(visibleBox.left, 0),
      top: Math.max(visibleBox.top, 0),
      right: Math.min(visibleBox.right, vw),
      bottom: Math.min(visibleBox.bottom, vh),
    };
    const viewportArea = Math.max(0, inViewport.right - inViewport.left) * Math.max(0, inViewport.bottom - inViewport.top);
    if (viewportArea < 4 && area >= 4) strong.push('outside_viewport');

    if (strong.length === 0 && viewportArea >= 4) {
      const hit = document.elementFromPoint((inViewport.left + inViewport.right) / 2, (inViewport.top + inViewport.bottom) / 2);
      if (hit && hit !== el && !el.contains(hit)) weak.push('possibly_obscured');
    }
    return done();
  };

  const describe = (el: Element): ElementInfo => {
    const h = el as HTMLElement;
    return {
      sessionId: idOf(el),
      tagName: el.tagName,
      idAttr: el.id || null,
      role: el.getAttribute('role')?.split(/\s+/)[0] ?? implicitRole(el),
      name: nameOf(el),
      href: el.getAttribute('href'),
      selector: cssPath(el),
      tabIndex: typeof h.tabIndex === 'number' ? h.tabIndex : -1,
      sequentiallyFocusable: sequentiallyFocusable(el),
      isFrame: el.localName === 'iframe' || el.localName === 'frame',
      isMain: mainEl !== null && el === mainEl,
      inMain: mainEl !== null && mainEl.contains(el),
      inNavigation: el.closest('nav, [role="navigation"]') !== null,
      inBanner: inBanner(el),
      visibility: visibility(el),
    };
  };

  const tabbables = (root: ParentNode): Element[] => Array.from(root.querySelectorAll(FOCUSABLE)).filter(sequentiallyFocusable);

  const mainCandidate = (el: Element): MainCandidate => ({ selector: cssPath(el), focusableCount: tabbables(el).length });

  const renderedMatches = (selector: string): MainCandidate[] =>
    Array.from(document.querySelectorAll(selector)).filter(isRendered).map(mainCandidate);

  const fragmentOf = (a: HTMLAnchorElement | HTMLAreaElement): string | null => {
    const raw = a.getAttribute('href');
    if (raw === null) return null;
    let url: URL;
    try {
      url = new URL(a.href);
    } catch {
      return null;
    }
    const here = new URL(location.href);
    if (url.origin !== here.origin || url.pathname !== here.pathname || url.search !== here.search) return null;
    if (url.hash === '' && !raw.startsWith('#')) return null;
    try {
      return decodeURIComponent(url.hash.slice(1));
    } catch {
      return url.hash.slice(1);
    }
  };

  const targetFor = (fragment: string): Element | null => {
    if (fragment === '') return null;
    return document.getElementById(fragment) ?? document.getElementsByName(fragment)[0] ?? null;
  };

  const relation = (target: Element | null): TargetRelation => {
    if (!target) return 'missing';
    if (!mainEl) return 'no_main';
    if (target === mainEl) return 'is_main';
    if (target.contains(mainEl)) return 'contains_main';
    if (mainEl.contains(target)) return 'inside_main';
    return 'outside_main';
  };

  const agent: SkipcheckAgent = {
    validateSelector(selector) {
      try {
        document.createDocumentFragment().querySelector(selector);
        return true;
      } catch {
        return false;
      }
    },

    detectMainCandidates(userSelector, commonIds) {
      const commonMatches: MainCandidate[] = [];
      for (const id of commonIds) {
        const el = document.getElementById(id);
        if (el && isRendered(el)) commonMatches.push(mainCandidate(el));
      }
      return {
        userSelector: userSelector ? { selector: userSelector, matches: renderedMatches(userSelector) } : null,
        mainElements: renderedMatches('main'),
        roleMain: renderedMatches('[role="main"]'),
        commonIds: commonMatches,
      };
    },

    setMain(selector) {
      mainEl = selector ? document.querySelector(selector) : null;
      return mainEl !== null;
    },

    detectSkipLinks(userSelector) {
      const order = tabbables(document);
      const indexOf = new Map<Element, number>(order.map((el, i) => [el, i]));
      const userEls = new Set(userSelector ? Array.from(document.querySelectorAll(userSelector)) : []);
      const links = new Set<Element>([...Array.from(document.querySelectorAll('a[href], area[href]')), ...userEls]);
      const out: RawSkipLink[] = [];
      for (const el of links) {
        const isLink = el instanceof HTMLAnchorElement || el instanceof HTMLAreaElement;
        const fragment = isLink ? fragmentOf(el) : null;
        const userProvided = userEls.has(el);
        if (fragment === null && !userProvided) continue;
        const target = fragment ? targetFor(fragment) : null;
        out.push({
          selector: cssPath(el),
          text: nameOf(el) ?? '',
          href: el.getAttribute('href'),
          fragment,
          targetExists: target !== null,
          targetSelector: target ? cssPath(target) : null,
          targetRelation: relation(target),
          targetPrecedesLink: target !== null && (target.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 && !target.contains(el),
          linkInsideMain: mainEl !== null && mainEl.contains(el),
          tabOrderIndex: indexOf.get(el) ?? null,
          userProvided,
          visibilityBeforeFocus: visibility(el),
        });
      }
      return out;
    },

    inspectFocus() {
      const el = document.activeElement;
      if (!el || el === document.body || el === document.documentElement) return { kind: 'none' };
      return { kind: 'element', element: describe(el) };
    },

    isFocused(selector) {
      const el = document.querySelector(selector);
      return el !== null && el === document.activeElement;
    },

    visibilityOf(selector) {
      const el = document.querySelector(selector);
      return el ? visibility(el) : null;
    },

    scroll() {
      return { x: Math.round(window.scrollX), y: Math.round(window.scrollY) };
    },

    async settleAnimations(selector, maxMs) {
      const el = document.querySelector(selector);
      if (!el || typeof document.getAnimations !== 'function') return;
      const relevant = document.getAnimations().filter((a) => {
        const target = (a.effect as KeyframeEffect | null)?.target;
        const finite = Number.isFinite(a.effect?.getComputedTiming().endTime ?? Infinity);
        return finite && target instanceof Element && (target === el || target.contains(el));
      });
      if (relevant.length === 0) return;
      await Promise.race([
        Promise.allSettled(relevant.map((a) => a.finished)),
        new Promise((resolve) => setTimeout(resolve, maxMs)),
      ]);
    },

    waitForDomQuiet(quietMs, maxMs) {
      return new Promise<boolean>((resolve) => {
        let quietTimer = setTimeout(finish, quietMs, true);
        const maxTimer = setTimeout(finish, maxMs, false);
        const observer = new MutationObserver(() => {
          clearTimeout(quietTimer);
          quietTimer = setTimeout(finish, quietMs, true);
        });
        observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
        function finish(quiet: boolean): void {
          observer.disconnect();
          clearTimeout(quietTimer);
          clearTimeout(maxTimer);
          resolve(quiet);
        }
      });
    },

    nextFrames() {
      return new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    },
  };

  Object.defineProperty(window, '__skipcheckAgent', { value: agent, enumerable: false, configurable: false, writable: false });
}
