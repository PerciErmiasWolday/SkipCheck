import { describe, expect, it } from 'vitest';
import { deriveFindings, type FindingInput } from '../../src/analysis/findings.js';
import { computeMetrics } from '../../src/analysis/metrics.js';
import type { AssistedPath, BaselinePath, MainContentDetection } from '../../src/core/types.js';
import { scoreSkipLink } from '../../src/detection/skip-links.js';
import { element, rawLink, snap } from './helpers.js';

const main: MainContentDetection = { status: 'detected', selector: '#main', strategy: 'main_element', confidence: 'high', focusableCount: 2 };
const endpoint = element({ sessionId: 50, selector: '#first', inMain: true });
const baseline: BaselinePath = { stop: { kind: 'reached_goal' }, trace: [snap(1, endpoint)], endpoint, tabsPressed: 10 };

function input(overrides: Partial<FindingInput>): FindingInput {
  const assisted: AssistedPath = overrides.assisted ?? { status: 'not_run', reason: 'no candidate' };
  const b = overrides.baseline === undefined ? baseline : overrides.baseline;
  return { main, baseline: b, candidates: [], tested: null, assisted, metrics: computeMetrics(b, assisted), maxTabs: 100, ...overrides };
}

const codes = (i: FindingInput) => deriveFindings(i).map((f) => `${f.status}:${f.code}`);

describe('deriveFindings', () => {
  it('treats a missing skip link as manual review, never as a failure', () => {
    const findings = deriveFindings(input({}));
    const f = findings.find((x) => x.code === 'SKIP_LINK_NOT_DETECTED');
    expect(f?.status).toBe('manual_review');
    expect(findings.some((x) => x.status === 'fail')).toBe(false);
  });

  it('reports a tab limit as incomplete, not fail', () => {
    const b: BaselinePath = { stop: { kind: 'tab_limit' }, trace: [], endpoint: null, tabsPressed: 20 };
    expect(codes(input({ baseline: b, maxTabs: 20 }))).toContain('incomplete:TAB_LIMIT_REACHED');
  });

  it('reports a missing target as a failure', () => {
    const tested = scoreSkipLink(rawLink({ targetExists: false, targetRelation: 'missing', targetSelector: null }));
    expect(codes(input({ tested, candidates: [tested] }))).toContain('fail:SKIP_LINK_TARGET_MISSING');
  });

  it('distinguishes unreachable (measured) from not-reached-within-limit (unknown)', () => {
    const tested = scoreSkipLink(rawLink());
    const base = { status: 'skip_link_not_reached' as const, candidateSelector: 'a.skip', tabsPressed: 12, trace: [] };
    expect(codes(input({ tested, assisted: { ...base, stop: { kind: 'document_wrap' } } }))).toContain('fail:SKIP_LINK_NOT_KEYBOARD_REACHABLE');
    const limited = codes(input({ tested, assisted: { ...base, stop: { kind: 'tab_limit' } } }));
    expect(limited).toContain('incomplete:TAB_LIMIT_REACHED');
    expect(limited).not.toContain('fail:SKIP_LINK_NOT_KEYBOARD_REACHABLE');
  });

  it('flags possible focus cycles for manual review only', () => {
    const b: BaselinePath = { stop: { kind: 'possible_cycle', period: 3, repeatedSelectors: ['a', 'b', 'c'] }, trace: [], endpoint: null, tabsPressed: 8 };
    const findings = deriveFindings(input({ baseline: b }));
    const f = findings.find((x) => x.code === 'POSSIBLE_FOCUS_CYCLE');
    expect(f?.status).toBe('manual_review');
    expect(f?.evidence).toHaveLength(3);
  });

  it('separates scroll-only from no-effect activation', () => {
    const tested = scoreSkipLink(rawLink());
    const assisted = (scrollChanged: boolean): AssistedPath => ({
      status: 'activated',
      candidateSelector: 'a.skip',
      tabsToSkipLink: 1,
      visibilityOnFocus: { verdict: 'visible', reasons: [], rect: { x: 0, y: 0, width: 10, height: 10 } },
      scrollBefore: { x: 0, y: 0 },
      scrollAfter: { x: 0, y: scrollChanged ? 900 : 0 },
      hashBefore: '',
      hashAfter: '',
      focusAfterEnter: { kind: 'none' },
      outcome: { kind: 'sequential_start_unchanged', scrollChanged, hashChanged: false, nextFocus: { kind: 'none' } },
      trace: [],
    });
    expect(codes(input({ tested, assisted: assisted(true) }))).toContain('fail:SKIP_LINK_SCROLL_ONLY');
    expect(codes(input({ tested, assisted: assisted(false) }))).toContain('fail:SKIP_LINK_ACTIVATION_FAILED');
  });

  it('never uses conformance language', () => {
    const all = deriveFindings(input({})).flatMap((f) => [f.message, f.recommendation]).join(' ');
    expect(all).not.toMatch(/\b(violat|non-?complian|not compliant|WCAG compliant|fully accessible)/i);
  });
});
