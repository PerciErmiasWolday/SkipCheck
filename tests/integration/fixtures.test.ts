/**
 * Runs the real scanner (real Chromium, real key presses) against each
 * deterministic fixture and asserts structural/behavioural outcomes.
 * Expected values come from the fixture design documented in each HTML
 * file's header comment and in docs/methodology.md, never from tool output.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { scan } from '../../src/core/scanner.js';
import type { Finding, Metric, ScanResult } from '../../src/core/types.js';
import { resolveConfig, type ScanConfigInput } from '../../src/utils/validation.js';
import { startFixtureServer } from './fixture-server.js';

let server: Awaited<ReturnType<typeof startFixtureServer>>;
beforeAll(async () => {
  server = await startFixtureServer();
});
afterAll(() => server.close());

const run = (fixture: string, options: Omit<ScanConfigInput, 'url'> = {}) =>
  scan(resolveConfig({ url: `${server.baseUrl}/${fixture}.html`, ...options }));

const value = (m: Metric | undefined): number | null => (m?.status === 'measured' ? m.value : null);
const find = (r: ScanResult, code: Finding['code']) => r.findings.filter((f) => f.code === code);
const failures = (r: ScanResult) => r.findings.filter((f) => f.status === 'fail').map((f) => f.code).sort();

describe('fixture 01: working skip link', () => {
  let r: ScanResult;
  beforeAll(async () => {
    r = await run('01-working-skip-link');
  });

  it('completes and finds main', () => {
    expect(r.status).toBe('completed');
    expect(r.mainContent).toMatchObject({ status: 'detected', selector: '#main', strategy: 'main_element' });
  });

  it('measures baseline and assisted effort on the same endpoint', () => {
    const m = r.metrics!;
    expect(value(m.baselineTabsToMain)).toBe(10); // skip + 8 nav + first main link
    expect(value(m.tabsToSkipLink)).toBe(1);
    expect(value(m.tabsToMainWithSkip)).toBe(2);
    expect(value(m.totalKeystrokesWithSkip)).toBe(3);
    expect(value(m.keystrokesSaved)).toBe(7);
    expect(value(m.effortReductionPercent)).toBe(70);
    expect(m.endpointsComparable).toEqual({ status: 'observed', value: true });
  });

  it('observes the skip link through real keyboard behaviour', () => {
    expect(r.assisted.status).toBe('activated');
    if (r.assisted.status !== 'activated') return;
    expect(r.assisted.visibilityOnFocus.verdict).toBe('visible');
    expect(r.assisted.hashAfter).toBe('#main');
    expect(r.assisted.outcome).toMatchObject({ kind: 'bypassed', postActivationTabs: 1, endpoint: { idAttr: 'first-content-link' } });
    // tabindex="-1" on main: Enter moves DOM focus to main itself.
    expect(r.assisted.focusAfterEnter).toMatchObject({ kind: 'element', element: { isMain: true } });
  });

  it('passes with no failures', () => {
    expect(failures(r)).toEqual([]);
    expect(find(r, 'SKIP_LINK_NAVIGATION_SUCCESS')[0]?.status).toBe('pass');
  });

  it('records real keyboard traces', () => {
    expect(r.baseline!.trace.map((s) => s.key)).toEqual(Array(10).fill('Tab'));
    if (r.assisted.status === 'activated') expect(r.assisted.trace.map((s) => s.key)).toEqual(['Tab', 'Enter', 'Tab']);
  });
});

describe('fixture 02: skip link with missing target', () => {
  it('detects the broken target and the failed activation', async () => {
    const r = await run('02-missing-target');
    expect(r.status).toBe('completed');
    expect(failures(r)).toEqual(['SKIP_LINK_ACTIVATION_FAILED', 'SKIP_LINK_TARGET_MISSING']);
    expect(r.skipLinks.candidates[0]).toMatchObject({ targetExists: false, fragment: 'main-content' });
    if (r.assisted.status === 'activated') {
      expect(r.assisted.outcome).toMatchObject({ kind: 'sequential_start_unchanged', scrollChanged: false });
    } else {
      expect.unreachable('skip link should have been activated');
    }
    expect(value(r.metrics!.baselineTabsToMain)).toBe(10);
    expect(r.metrics!.keystrokesSaved.status).toBe('unavailable');
  });
});

describe('fixture 03: permanently hidden skip link', () => {
  it('reports invisibility on focus while recording that navigation works', async () => {
    const r = await run('03-permanently-hidden');
    expect(failures(r)).toEqual(['SKIP_LINK_NOT_VISIBLE_ON_FOCUS']);
    expect(find(r, 'SKIP_LINK_NAVIGATION_SUCCESS')[0]?.status).toBe('pass');
    if (r.assisted.status !== 'activated') return expect.unreachable();
    expect(r.assisted.visibilityOnFocus.verdict).toBe('hidden');
    expect(r.assisted.visibilityOnFocus.reasons).toEqual(expect.arrayContaining(['clipped']));
  });
});

describe('fixture 04: skip link visible only on focus', () => {
  it('is hidden before focus, visible on focus, and bypasses navigation', async () => {
    const r = await run('04-visible-on-focus');
    expect(failures(r)).toEqual([]);
    const candidate = r.skipLinks.candidates.find((c) => c.selector === r.skipLinks.testedSelector);
    expect(candidate?.visibilityBeforeFocus.verdict).toBe('hidden');
    expect(candidate?.visibilityBeforeFocus.reasons).toContain('outside_viewport');
    if (r.assisted.status !== 'activated') return expect.unreachable();
    expect(r.assisted.visibilityOnFocus.verdict).toBe('visible');
    // <main> has no tabindex: focus stays on body, but the next Tab continues inside main
    // (sequential focus navigation starting point moved by fragment navigation).
    expect(r.assisted.focusAfterEnter).toEqual({ kind: 'none' });
    expect(r.assisted.outcome).toMatchObject({ kind: 'bypassed', postActivationTabs: 1 });
    expect(value(r.metrics!.keystrokesSaved)).toBe(7);
  });
});

describe('fixture 05: no skip link', () => {
  it('measures baseline only and does not treat the absence as a failure', async () => {
    const r = await run('05-no-skip-link');
    expect(r.status).toBe('completed');
    expect(failures(r)).toEqual([]);
    expect(find(r, 'SKIP_LINK_NOT_DETECTED')[0]?.status).toBe('manual_review');
    expect(r.skipLinks.testedSelector).toBeNull();
    expect(r.assisted.status).toBe('not_run');
    // TOC and back-to-top links are recorded but rejected.
    expect(r.skipLinks.candidates.length).toBeGreaterThanOrEqual(3);
    expect(r.skipLinks.candidates.every((c) => c.confidence === 'low')).toBe(true);
    expect(value(r.metrics!.baselineTabsToMain)).toBe(6);
    expect(r.metrics!.keystrokesSaved.status).toBe('unavailable');
  });
});

describe('fixture 06: 30 navigation links', () => {
  it('measures the long baseline', async () => {
    const r = await run('06-long-navigation');
    expect(value(r.metrics!.baselineTabsToMain)).toBe(31);
    expect(r.metrics!.uniqueFocusedElements).toBe(31);
  });

  it('reports a tab limit as an incomplete scan, not an accessibility failure', async () => {
    const r = await run('06-long-navigation', { maxTabs: 20 });
    expect(r.status).toBe('partial');
    expect(find(r, 'TAB_LIMIT_REACHED')[0]).toMatchObject({ status: 'incomplete', path: 'baseline' });
    expect(failures(r)).toEqual([]);
    expect(r.metrics!.baselineTabsToMain.status).toBe('unavailable');
    expect(r.baseline!.trace).toHaveLength(20);
  });
});

describe('fixture 07: scroll-only skip link', () => {
  it('detects that scrolling did not move keyboard navigation', async () => {
    const r = await run('07-scroll-only');
    expect(failures(r)).toEqual(['SKIP_LINK_SCROLL_ONLY']);
    if (r.assisted.status !== 'activated') return expect.unreachable();
    expect(r.assisted.scrollAfter.y).toBeGreaterThan(r.assisted.scrollBefore.y);
    expect(r.assisted.outcome).toMatchObject({ kind: 'sequential_start_unchanged', scrollChanged: true });
  });
});
