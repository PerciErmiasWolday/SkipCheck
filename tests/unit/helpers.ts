import type { ElementInfo, FocusSnapshot, RawSkipLink, VisibilityReport } from '../../src/core/types.js';

export const visible: VisibilityReport = { verdict: 'visible', reasons: [], rect: { x: 0, y: 0, width: 100, height: 20 } };

export function element(overrides: Partial<ElementInfo> = {}): ElementInfo {
  return {
    sessionId: 1,
    tagName: 'A',
    idAttr: null,
    role: 'link',
    name: 'Link',
    href: '/x',
    selector: 'a.x',
    tabIndex: 0,
    sequentiallyFocusable: true,
    isFrame: false,
    isMain: false,
    inMain: false,
    inNavigation: false,
    inBanner: false,
    visibility: visible,
    ...overrides,
  };
}

export function snap(step: number, el: ElementInfo | null): FocusSnapshot {
  return {
    step,
    key: 'Tab',
    focus: el ? { kind: 'element', element: el } : { kind: 'none' },
    scrollX: 0,
    scrollY: 0,
    urlHash: '',
    elapsedMs: step * 10,
  };
}

export function rawLink(overrides: Partial<RawSkipLink> = {}): RawSkipLink {
  return {
    selector: 'a.skip',
    text: 'Skip to main content',
    href: '#main',
    fragment: 'main',
    targetExists: true,
    targetSelector: '#main',
    targetRelation: 'is_main',
    targetPrecedesLink: false,
    linkInsideMain: false,
    tabOrderIndex: 0,
    userProvided: false,
    visibilityBeforeFocus: visible,
    ...overrides,
  };
}
