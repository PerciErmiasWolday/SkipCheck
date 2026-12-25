import { describe, expect, it } from 'vitest';
import { computeMetrics, effortReduction, round1 } from '../../src/analysis/metrics.js';
import type { AssistedPath, BaselinePath, ElementInfo } from '../../src/core/types.js';
import { element, snap } from './helpers.js';

const endpoint = element({ sessionId: 99, selector: '#first-content-link', inMain: true });

function baseline(tabs: number, reached = true): BaselinePath {
  const trace = Array.from({ length: tabs }, (_, i) => snap(i + 1, element({ sessionId: i + 1, selector: `a:nth-of-type(${i + 1})` })));
  return { stop: reached ? { kind: 'reached_goal' } : { kind: 'tab_limit' }, trace, endpoint: reached ? endpoint : null, tabsPressed: tabs };
}

function activated(tabsToSkipLink: number, postTabs: number, end: ElementInfo = endpoint): AssistedPath {
  return {
    status: 'activated',
    candidateSelector: 'a.skip',
    tabsToSkipLink,
    visibilityOnFocus: { verdict: 'visible', reasons: [], rect: { x: 0, y: 0, width: 10, height: 10 } },
    scrollBefore: { x: 0, y: 0 },
    scrollAfter: { x: 0, y: 500 },
    hashBefore: '',
    hashAfter: '#main',
    focusAfterEnter: { kind: 'none' },
    outcome: { kind: 'bypassed', postActivationTabs: postTabs, endpoint: end, focusMovedToTarget: false },
    trace: [],
  };
}

describe('effortReduction', () => {
  it('matches the documented example: 24 -> 3 is 87.5%', () => {
    expect(effortReduction(24, 3)).toEqual({ status: 'measured', value: 87.5 });
  });
  it('keeps negative savings as a real measurement', () => {
    expect(effortReduction(2, 3)).toEqual({ status: 'measured', value: -50 });
  });
  it('refuses a zero denominator', () => {
    expect(effortReduction(0, 3).status).toBe('unavailable');
  });
  it('rounds to one decimal place', () => {
    expect(effortReduction(3, 1)).toEqual({ status: 'measured', value: 66.7 });
    expect(round1(0.1 + 0.2)).toBe(0.3);
  });
});

describe('computeMetrics', () => {
  it('computes savings when both paths reach the same endpoint', () => {
    const m = computeMetrics(baseline(24), activated(1, 1));
    expect(m.baselineTabsToMain).toEqual({ status: 'measured', value: 24 });
    expect(m.tabsToSkipLink).toEqual({ status: 'measured', value: 1 });
    expect(m.tabsToMainWithSkip).toEqual({ status: 'measured', value: 2 });
    expect(m.totalKeystrokesWithSkip).toEqual({ status: 'measured', value: 3 });
    expect(m.keystrokesSaved).toEqual({ status: 'measured', value: 21 });
    expect(m.effortReductionPercent).toEqual({ status: 'measured', value: 87.5 });
    expect(m.endpointsComparable).toEqual({ status: 'observed', value: true });
  });

  it('does not compare different destinations', () => {
    const m = computeMetrics(baseline(24), activated(1, 1, element({ selector: '#deep-link', inMain: true })));
    expect(m.endpointsComparable).toEqual({ status: 'observed', value: false });
    expect(m.keystrokesSaved.status).toBe('unavailable');
    expect(m.totalKeystrokesWithSkip).toEqual({ status: 'measured', value: 3 });
  });

  it('reports observed assisted effort even when the baseline is incomplete', () => {
    const m = computeMetrics(baseline(100, false), activated(1, 1));
    expect(m.baselineTabsToMain.status).toBe('unavailable');
    expect(m.totalKeystrokesWithSkip).toEqual({ status: 'measured', value: 3 });
    expect(m.keystrokesSaved.status).toBe('unavailable');
  });

  it('never fabricates numbers when no skip link was tested', () => {
    const m = computeMetrics(baseline(6), { status: 'not_run', reason: 'no candidate' });
    expect(m.tabsToSkipLink).toEqual({ status: 'unavailable', reason: 'no candidate' });
    expect(m.keystrokesSaved.status).toBe('unavailable');
    expect(m.mainContentReached).toEqual({ baseline: true, assisted: { status: 'not_tested', reason: 'no candidate' } });
  });

  it('marks a failed activation as an observed negative, not unknown', () => {
    const failed: AssistedPath = {
      ...(activated(1, 1) as Extract<AssistedPath, { status: 'activated' }>),
      outcome: { kind: 'sequential_start_unchanged', scrollChanged: true, hashChanged: false, nextFocus: { kind: 'none' } },
    };
    const m = computeMetrics(baseline(10), failed);
    expect(m.mainContentReached.assisted).toEqual({ status: 'observed', value: false });
    expect(m.tabsToMainWithSkip.status).toBe('unavailable');
  });

  it('counts unique and repeated focus events from the baseline trace', () => {
    const b = baseline(3);
    b.trace.push(snap(4, element({ sessionId: 1 })));
    const m = computeMetrics(b, { status: 'not_run', reason: 'x' });
    expect(m.uniqueFocusedElements).toBe(3);
    expect(m.repeatedFocusEvents).toBe(1);
  });
});
