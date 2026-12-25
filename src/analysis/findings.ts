import type {
  AssistedPath,
  BaselinePath,
  Finding,
  FocusState,
  GuidanceRef,
  MainContentDetection,
  NavigationMetrics,
  SkipLinkCandidate,
  StopReason,
} from '../core/types.js';

/**
 * WCAG references are attached only where the relationship is direct, and
 * wording is always "related to", never "violates": SkipCheck observes
 * behaviour, it does not make conformance determinations.
 */
export const GUIDANCE = {
  bypassBlocks: { title: 'WCAG 2.2 Understanding SC 2.4.1 Bypass Blocks', url: 'https://www.w3.org/WAI/WCAG22/Understanding/bypass-blocks.html' },
  focusVisible: { title: 'WCAG 2.2 Understanding SC 2.4.7 Focus Visible', url: 'https://www.w3.org/WAI/WCAG22/Understanding/focus-visible.html' },
  focusOrder: { title: 'WCAG 2.2 Understanding SC 2.4.3 Focus Order', url: 'https://www.w3.org/WAI/WCAG22/Understanding/focus-order.html' },
  noKeyboardTrap: { title: 'WCAG 2.2 Understanding SC 2.1.2 No Keyboard Trap', url: 'https://www.w3.org/WAI/WCAG22/Understanding/no-keyboard-trap.html' },
  skipLinkTechnique: { title: 'WCAG Technique G1: skip link to main content', url: 'https://www.w3.org/WAI/WCAG22/Techniques/general/G1' },
  landmarks: { title: 'WCAG Technique ARIA11: landmarks to identify regions', url: 'https://www.w3.org/WAI/WCAG22/Techniques/aria/ARIA11' },
  mainElement: { title: 'HTML Standard: the main element', url: 'https://html.spec.whatwg.org/multipage/grouping-content.html#the-main-element' },
} satisfies Record<string, GuidanceRef>;

export interface FindingInput {
  main: MainContentDetection;
  baseline: BaselinePath | null;
  candidates: readonly SkipLinkCandidate[];
  tested: SkipLinkCandidate | null;
  assisted: AssistedPath;
  metrics: NavigationMetrics;
  maxTabs: number;
}

export function describeFocus(focus: FocusState): string {
  if (focus.kind === 'none') return 'nothing in the page (focus left the document)';
  const el = focus.element;
  const name = el.name ? ` "${el.name}"` : '';
  const region = el.inMain ? 'main' : el.inNavigation ? 'navigation' : el.inBanner ? 'header' : 'other content';
  return `<${el.tagName.toLowerCase()}>${name} (${el.selector}, in ${region})`;
}

/** Turns observations into findings. Pure: same input always yields the same findings in the same order. */
export function deriveFindings(input: FindingInput): Finding[] {
  return [...mainFindings(input), ...baselineFindings(input), ...skipLinkFindings(input), ...comparisonFindings(input)];
}

function mainFindings({ main }: FindingInput): Finding[] {
  switch (main.status) {
    case 'not_found':
      return [
        {
          code: 'MAIN_CONTENT_NOT_DETECTED',
          severity: 'warning',
          status: 'manual_review',
          message: 'No primary content region could be identified, so effort to reach main content cannot be measured.',
          evidence: [main.reason],
          recommendation: 'Mark the primary content with a single <main> element, or pass --main-selector if the page uses another container.',
          guidance: [GUIDANCE.landmarks, GUIDANCE.mainElement],
        },
      ];
    case 'ambiguous':
      return [
        {
          code: 'MULTIPLE_MAIN_CANDIDATES',
          severity: 'warning',
          status: 'manual_review',
          message: `Found ${main.candidates.length} candidates for main content (${main.strategy}); SkipCheck will not guess which one is primary.`,
          evidence: main.candidates.map((c) => `Candidate: ${c}`),
          recommendation: 'Keep only one visible <main> element (hide others with the hidden attribute), or pass --main-selector.',
          guidance: [GUIDANCE.mainElement],
        },
      ];
    case 'detected': {
      const out: Finding[] = [];
      if (main.confidence === 'low') {
        out.push({
          code: 'MAIN_CONTENT_INFERRED',
          severity: 'info',
          status: 'manual_review',
          message: `Main content was inferred from a common id (${main.selector}) rather than a landmark.`,
          evidence: [`Strategy: ${main.strategy}`],
          recommendation: 'Confirm this is the primary content. A <main> landmark makes the region explicit for assistive technology.',
          guidance: [GUIDANCE.landmarks],
        });
      }
      if (main.focusableCount === 0) {
        out.push({
          code: 'MAIN_CONTENT_HAS_NO_FOCUSABLE_ELEMENTS',
          severity: 'info',
          status: 'manual_review',
          message: 'Main content contains no keyboard-focusable elements, so Tab-based effort toward it cannot be measured.',
          evidence: [`Main content: ${main.selector}`],
          recommendation: 'This is not necessarily a problem (text-only pages are valid). Verify manually that a keyboard user can reach and read the content.',
          guidance: [],
        });
      }
      return out;
    }
  }
}

function stopFindings(stop: StopReason, path: 'baseline' | 'assisted', maxTabs: number, context: string): Finding[] {
  switch (stop.kind) {
    case 'tab_limit':
      return [
        {
          code: 'TAB_LIMIT_REACHED',
          severity: 'warning',
          status: 'incomplete',
          path,
          message: `Stopped after ${maxTabs} Tab presses before ${context}. The result is incomplete, not a failure.`,
          evidence: [`Tab limit: ${maxTabs}`],
          recommendation: 'Re-run with a higher --max-tabs. If the page genuinely needs this many Tabs, that is itself worth investigating.',
          guidance: [],
        },
      ];
    case 'timeout':
      return [
        {
          code: 'NAVIGATION_TIMEOUT',
          severity: 'warning',
          status: 'incomplete',
          path,
          message: `The scan time budget ran out before ${context}.`,
          evidence: [],
          recommendation: 'Re-run with a higher --timeout or check whether the page is slow to respond.',
          guidance: [],
        },
      ];
    case 'unexpected_navigation':
      return [
        {
          code: 'UNEXPECTED_PAGE_NAVIGATION',
          severity: 'warning',
          status: 'incomplete',
          path,
          message: `The page navigated to another document during keyboard navigation (${path} path).`,
          evidence: [`Navigated to: ${stop.url}`],
          recommendation: 'Check for scripts that redirect on focus or on a timer; they also disorient keyboard users.',
          guidance: [GUIDANCE.focusOrder],
        },
      ];
    case 'possible_cycle':
    case 'focus_stuck':
      return [
        {
          code: 'POSSIBLE_FOCUS_CYCLE',
          severity: 'warning',
          status: 'manual_review',
          path,
          message:
            stop.kind === 'focus_stuck'
              ? `Focus stayed on the same element across repeated Tab presses before ${context}.`
              : `Focus repeated a sequence of ${stop.period} elements without reaching ${context}.`,
          evidence:
            stop.kind === 'focus_stuck' ? [`Stuck on: ${stop.selector}`] : stop.repeatedSelectors.map((s) => `Repeated: ${s}`),
          recommendation:
            'Check whether a modal, menu or widget is containing focus. Intentional containment (e.g. an open dialog) is valid if Escape or a close control releases it; otherwise this may be a keyboard trap.',
          guidance: [GUIDANCE.noKeyboardTrap],
        },
      ];
    case 'reached_goal':
    case 'document_wrap':
    case 'error':
      return [];
  }
}

function baselineFindings({ main, baseline, maxTabs }: FindingInput): Finding[] {
  if (!baseline || main.status !== 'detected') return [];
  if (baseline.endpoint) {
    return [
      {
        code: 'MAIN_CONTENT_REACHED',
        severity: 'info',
        status: 'observation',
        path: 'baseline',
        message: `Without a skip link, the first focusable element in main content was reached after ${baseline.tabsPressed} Tab presses.`,
        evidence: [`Endpoint: ${describeFocus({ kind: 'element', element: baseline.endpoint })}`],
        recommendation: 'Use this as the baseline when evaluating navigation changes.',
        guidance: [],
      },
    ];
  }
  const out = stopFindings(baseline.stop, 'baseline', maxTabs, 'reaching main content');
  if (baseline.stop.kind === 'document_wrap' && main.focusableCount > 0) {
    out.push({
      code: 'MAIN_CONTENT_NOT_REACHED',
      severity: 'warning',
      status: 'manual_review',
      path: 'baseline',
      message: 'Tab navigation traversed the whole page without focusing any element inside main content, although main appears to contain focusable elements.',
      evidence: [`Main content: ${main.selector}`, `Tab presses until wrap: ${baseline.tabsPressed}`],
      recommendation: 'Check for inert, hidden, or tabindex-manipulated content inside main, or elements inside shadow DOM / iframes.',
      guidance: [GUIDANCE.focusOrder],
    });
  }
  return out;
}

function skipLinkFindings({ candidates, tested, assisted, maxTabs, metrics }: FindingInput): Finding[] {
  if (!tested) {
    const lowConfidence = candidates.filter((c) => c.confidence === 'low');
    const baseline = metrics.baselineTabsToMain;
    return [
      {
        code: 'SKIP_LINK_NOT_DETECTED',
        severity: 'info',
        status: 'manual_review',
        message: 'No skip link was detected. This alone is not a failure: landmarks, headings, or a short navigation path can also let keyboard users bypass repeated content.',
        evidence: [
          baseline.status === 'measured'
            ? `Baseline effort to main content: ${baseline.value} Tab presses`
            : `Baseline effort unavailable: ${baseline.reason}`,
          ...lowConfidence.slice(0, 5).map((c) => `Low-confidence fragment link ignored: "${c.text}" (${c.href ?? 'no href'})`),
        ],
        recommendation:
          'If many Tab presses precede main content, consider adding a skip link as the first focusable element, or pass --skip-link-selector if one exists but was not recognised.',
        guidance: [GUIDANCE.bypassBlocks, GUIDANCE.skipLinkTechnique],
      },
    ];
  }

  const out: Finding[] = [];
  const label = `"${tested.text}" (${tested.selector})`;

  if (!tested.targetExists) {
    out.push({
      code: 'SKIP_LINK_TARGET_MISSING',
      severity: 'error',
      status: 'fail',
      message: `The skip link points to "#${tested.fragment ?? ''}", but no element with that id or name exists.`,
      evidence: [`Skip link: ${label}`, `href: ${tested.href ?? '(none)'}`],
      recommendation: `Add id="${tested.fragment ?? ''}" to the main content container, or update the link's href to an existing id.`,
      guidance: [GUIDANCE.bypassBlocks, GUIDANCE.skipLinkTechnique],
    });
  }

  switch (assisted.status) {
    case 'not_run':
    case 'error':
      out.push({
        code: 'SKIP_LINK_NOT_TESTED',
        severity: 'warning',
        status: 'incomplete',
        path: 'assisted',
        message: 'A skip link was detected but its behaviour could not be tested.',
        evidence: [assisted.status === 'error' ? assisted.message : assisted.reason],
        recommendation: 'Re-run the scan; if the problem persists, report it with the JSON output.',
        guidance: [],
      });
      break;
    case 'skip_link_not_reached':
      if (assisted.stop.kind === 'document_wrap' || assisted.stop.kind === 'possible_cycle' || assisted.stop.kind === 'focus_stuck') {
        out.push({
          code: 'SKIP_LINK_NOT_KEYBOARD_REACHABLE',
          severity: 'error',
          status: 'fail',
          path: 'assisted',
          message: 'The skip link exists in the page but never received focus through Tab navigation.',
          evidence: [`Skip link: ${label}`, `Tab presses before ${assisted.stop.kind.replaceAll('_', ' ')}: ${assisted.tabsPressed}`],
          recommendation: 'Ensure the link is not display:none, visibility:hidden, inert, or tabindex="-1". Hide it visually with an off-screen technique that reveals it on :focus.',
          guidance: [GUIDANCE.bypassBlocks, GUIDANCE.skipLinkTechnique],
        });
      } else {
        out.push(...stopFindings(assisted.stop, 'assisted', maxTabs, 'reaching the skip link'));
      }
      break;
    case 'activated':
      out.push(...visibilityFinding(assisted.visibilityOnFocus, label));
      out.push(...outcomeFindings(assisted, label, maxTabs));
      break;
  }
  return out;
}

function visibilityFinding(v: Extract<AssistedPath, { status: 'activated' }>['visibilityOnFocus'], label: string): Finding[] {
  if (v.verdict === 'visible') return [];
  const hidden = v.verdict === 'hidden';
  return [
    {
      code: 'SKIP_LINK_NOT_VISIBLE_ON_FOCUS',
      severity: hidden ? 'error' : 'warning',
      status: hidden ? 'fail' : 'manual_review',
      path: 'assisted',
      message: hidden
        ? 'The skip link received keyboard focus but remained visually hidden, so sighted keyboard users cannot see where focus is.'
        : 'Could not establish whether the focused skip link is visible.',
      evidence: [
        `Skip link: ${label}`,
        `Signals: ${v.reasons.join(', ')}`,
        `Bounding box while focused: ${Math.round(v.rect.width)}x${Math.round(v.rect.height)} at (${Math.round(v.rect.x)}, ${Math.round(v.rect.y)})`,
      ],
      recommendation: 'Reveal the link on :focus (e.g. undo the clip/off-screen positioning in a :focus or :focus-visible rule). Verify visually.',
      guidance: [GUIDANCE.focusVisible],
    },
  ];
}

function outcomeFindings(assisted: Extract<AssistedPath, { status: 'activated' }>, label: string, maxTabs: number): Finding[] {
  const o = assisted.outcome;
  const activation = [
    `Skip link focused after ${assisted.tabsToSkipLink} Tab press${assisted.tabsToSkipLink === 1 ? '' : 'es'}: ${label}`,
    `Enter pressed; URL fragment "${assisted.hashBefore}" -> "${assisted.hashAfter}"`,
    `Scroll (${assisted.scrollBefore.x}, ${assisted.scrollBefore.y}) -> (${assisted.scrollAfter.x}, ${assisted.scrollAfter.y})`,
    `Focus after Enter: ${describeFocus(assisted.focusAfterEnter)}`,
  ];
  switch (o.kind) {
    case 'bypassed':
      return [
        {
          code: 'SKIP_LINK_NAVIGATION_SUCCESS',
          severity: 'info',
          status: 'pass',
          path: 'assisted',
          message: 'Activating the skip link moved keyboard navigation into main content.',
          evidence: [
            ...activation,
            o.postActivationTabs === 0
              ? `Enter placed focus directly on ${describeFocus({ kind: 'element', element: o.endpoint })}`
              : `Next ${o.postActivationTabs === 1 ? 'Tab' : `${o.postActivationTabs} Tabs`} reached ${describeFocus({ kind: 'element', element: o.endpoint })}`,
          ],
          recommendation: 'Preserve this behaviour; consider running SkipCheck in CI to catch regressions.',
          guidance: [GUIDANCE.skipLinkTechnique],
        },
      ];
    case 'sequential_start_unchanged':
      return [
        o.scrollChanged
          ? {
              code: 'SKIP_LINK_SCROLL_ONLY',
              severity: 'error',
              status: 'fail',
              path: 'assisted',
              message: 'The skip link scrolled the page, but the next Tab continued from the link as if it had not been activated.',
              evidence: [...activation, `Next Tab focused ${describeFocus(o.nextFocus)}, the same element as without activation`],
              recommendation:
                'If a script handles the click, avoid preventDefault + scrollTo alone; move focus to the target (give it tabindex="-1" and call focus()) or let the browser follow the fragment.',
              guidance: [GUIDANCE.bypassBlocks, GUIDANCE.focusOrder],
            }
          : {
              code: 'SKIP_LINK_ACTIVATION_FAILED',
              severity: 'error',
              status: 'fail',
              path: 'assisted',
              message: `Activating the skip link with Enter did not change where keyboard navigation continues${o.hashChanged ? ' (only the URL fragment changed)' : ''}.`,
              evidence: [...activation, `Next Tab focused ${describeFocus(o.nextFocus)}, the same element as without activation`],
              recommendation: 'Check that the link target exists and that no script cancels the activation.',
              guidance: [GUIDANCE.bypassBlocks],
            },
      ];
    case 'focus_returned_to_repeated_content':
      return [
        {
          code: 'FOCUS_RETURNS_TO_HEADER',
          severity: 'error',
          status: 'fail',
          path: 'assisted',
          message: 'After activating the skip link, the next Tab moved focus into the header or navigation instead of main content.',
          evidence: [...activation, `Next Tab focused ${describeFocus(o.nextFocus)}`],
          recommendation: 'Check for scripts that reset focus, and that the target element is inside (or is) the main content.',
          guidance: [GUIDANCE.bypassBlocks, GUIDANCE.focusOrder],
        },
      ];
    case 'main_not_reached':
      return [
        {
          code: 'SKIP_LINK_ACTIVATION_FAILED',
          severity: 'warning',
          status: 'manual_review',
          path: 'assisted',
          message: `After activating the skip link, ${o.postActivationTabs} further Tab presses did not reach main content.`,
          evidence: [...activation, `Stopped: ${o.stop.kind}`],
          recommendation: 'Inspect the assisted trace to see where focus went after activation.',
          guidance: [GUIDANCE.bypassBlocks],
        },
        ...stopFindings(o.stop, 'assisted', maxTabs, 'reaching main content after activation').filter((f) => f.code !== 'TAB_LIMIT_REACHED'),
      ];
    case 'not_verifiable':
      return [
        {
          code: 'SKIP_LINK_ACTIVATION_FAILED',
          severity: 'info',
          status: 'manual_review',
          path: 'assisted',
          message: `Skip link behaviour could not be verified: ${o.reason}.`,
          evidence: activation,
          recommendation: 'Verify manually that activating the link moves the reading position to the main content.',
          guidance: [GUIDANCE.bypassBlocks],
        },
      ];
    case 'unexpected_navigation':
      return stopFindings({ kind: 'unexpected_navigation', url: o.url }, 'assisted', maxTabs, '');
  }
}

function comparisonFindings({ metrics }: FindingInput): Finding[] {
  const out: Finding[] = [];
  const c = metrics.endpointsComparable;
  if (c.status === 'observed' && !c.value) {
    out.push({
      code: 'INCOMPARABLE_NAVIGATION_PATHS',
      severity: 'info',
      status: 'manual_review',
      message: 'The baseline and skip-link paths reached different first elements inside main content, so keystroke savings are not calculated.',
      evidence: ['Compare the endpoint of each trace in the JSON report.'],
      recommendation: 'This often means the skip link targets a region deeper inside main. Confirm the target is where users expect to land.',
      guidance: [],
    });
  }
  const saved = metrics.keystrokesSaved;
  if (saved.status === 'measured' && saved.value <= 0) {
    out.push({
      code: 'NO_EFFORT_REDUCTION',
      severity: 'info',
      status: 'observation',
      message:
        saved.value === 0
          ? 'Using the skip link took the same number of keystrokes as ordinary tabbing.'
          : `Using the skip link took ${-saved.value} more keystroke${saved.value === -1 ? '' : 's'} than ordinary tabbing.`,
      evidence: [],
      recommendation: 'Normal on pages with little repeated content before main. No action needed unless navigation grows.',
      guidance: [],
    });
  }
  return out;
}
