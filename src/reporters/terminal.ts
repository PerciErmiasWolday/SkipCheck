import { describeFocus } from '../analysis/findings.js';
import type { Finding, FindingStatus, FocusSnapshot, Metric, Observation, ScanResult } from '../core/types.js';

/**
 * Plain-text report. Status is always spelled out (PASS / FAIL / REVIEW ...)
 * so meaning never depends on colour; no ANSI codes are emitted at all,
 * which also keeps output safe to pipe into files and CI logs.
 */
const LABEL: Record<FindingStatus, string> = {
  fail: 'FAIL  ',
  manual_review: 'REVIEW',
  incomplete: 'INCOMPLETE',
  pass: 'PASS  ',
  observation: 'INFO  ',
};
const ORDER: FindingStatus[] = ['fail', 'manual_review', 'incomplete', 'pass', 'observation'];

const row = (label: string, value: string): string => `  ${label.padEnd(22)}${value}`;

function metric(m: Metric | undefined, unit = ''): string {
  if (!m) return 'not measured';
  return m.status === 'measured' ? `${m.value}${unit}` : `not available (${m.reason})`;
}

function yesNo(o: Observation<boolean> | boolean | null): string {
  if (o === null) return 'not tested';
  if (typeof o === 'boolean') return o ? 'Yes' : 'No';
  if (o.status === 'observed') return o.value ? 'Yes' : 'No';
  return `${o.status === 'not_tested' ? 'Not tested' : 'Inconclusive'} (${o.reason})`;
}

export function formatTerminalReport(result: ScanResult, options: { verbose?: boolean } = {}): string {
  const lines: string[] = [];
  const push = (...l: string[]): void => {
    lines.push(...l);
  };

  push('SKIPCHECK', 'Keyboard Navigation Analysis', '');
  push(row('Website', result.url));
  if (result.finalUrl && result.finalUrl !== result.url) push(row('Final URL', result.finalUrl));
  push(row('Browser', `${result.environment.browser} ${result.environment.browserVersion ?? ''}`.trim()));
  push(row('Viewport', `${result.environment.viewport.width}x${result.environment.viewport.height}`));
  push(row('Scan status', result.status.toUpperCase()));
  const main = result.mainContent;
  push(
    row(
      'Main content',
      !main ? 'not inspected' : main.status === 'detected' ? `${main.selector} (${main.strategy.replaceAll('_', ' ')}, ${main.confidence} confidence)` : main.status.replaceAll('_', ' '),
    ),
  );

  const m = result.metrics;
  if (m) {
    push('', 'NAVIGATION METRICS', '');
    push(row('Baseline effort', metric(m.baselineTabsToMain, ' Tab presses')));
    push(row('Tabs to skip link', metric(m.tabsToSkipLink)));
    push(row('Assisted effort', metric(m.totalKeystrokesWithSkip, ' keystrokes (Tab + Enter)')));
    push(row('Keystrokes saved', metric(m.keystrokesSaved)));
    push(row('Effort reduction', metric(m.effortReductionPercent, '%')));
    push(row('Unique focus stops', `${m.uniqueFocusedElements} (baseline path)`));
  }

  push('', 'SKIP LINK ANALYSIS', '');
  if (!result.mainContent) push('  Not inspected (the page could not be scanned)');
  const tested = result.skipLinks.candidates.find((c) => c.selector === result.skipLinks.testedSelector) ?? null;
  if (result.mainContent) push(row('Detected', tested ? `Yes: "${tested.text}" -> ${tested.href ?? ''} (${tested.confidence} confidence)` : 'No'));
  if (tested) {
    const a = result.assisted;
    push(row('Target exists', yesNo(tested.targetExists)));
    push(
      row(
        'Keyboard reachable',
        a.status === 'activated'
          ? `Yes (after ${a.tabsToSkipLink} Tab press${a.tabsToSkipLink === 1 ? '' : 'es'})`
          : a.status === 'skip_link_not_reached'
            ? ['document_wrap', 'possible_cycle', 'focus_stuck'].includes(a.stop.kind)
              ? 'No'
              : `Unknown (stopped: ${a.stop.kind.replaceAll('_', ' ')})`
            : 'Not tested',
      ),
    );
    push(row('Hidden before focus', tested.visibilityBeforeFocus.verdict === 'visible' ? 'No' : `Yes (${tested.visibilityBeforeFocus.reasons.join(', ')})`));
    if (a.status === 'activated') {
      const v = a.visibilityOnFocus;
      push(row('Visible on focus', v.verdict === 'visible' ? 'Yes' : v.verdict === 'hidden' ? `No (${v.reasons.join(', ')})` : `Uncertain (${v.reasons.join(', ')})`));
      push(row('Navigation bypassed', a.outcome.kind === 'bypassed' ? 'Yes' : `No (${a.outcome.kind.replaceAll('_', ' ')})`));
    }
  }

  push('', 'FINDINGS', '');
  const sorted = [...result.findings].sort((x, y) => ORDER.indexOf(x.status) - ORDER.indexOf(y.status));
  if (sorted.length === 0) push('  (none)', '');
  for (const f of sorted) push(...formatFinding(f, options.verbose ?? false), '');

  if (result.limitations.length > 0) {
    push('LIMITATIONS', '');
    for (const l of result.limitations) push(`  - ${l}`);
    push('');
  }
  if (result.errors.length > 0) {
    push('ERRORS (technical, not accessibility results)', '');
    for (const e of result.errors) push(`  - [${e.stage}] ${e.message}`);
    push('');
  }

  if (options.verbose) {
    if (result.baseline) push('BASELINE TRACE', '', ...formatTrace(result.baseline.trace), '');
    if ('trace' in result.assisted) push('ASSISTED TRACE', '', ...formatTrace(result.assisted.trace), '');
  }

  push('SkipCheck reports observed keyboard behaviour. It does not determine WCAG conformance.');
  return lines.join('\n');
}

function formatFinding(f: Finding, verbose: boolean): string[] {
  const out = [`${LABEL[f.status]}  ${f.code}${f.path ? ` [${f.path}]` : ''}`, `        ${f.message}`];
  const evidence = verbose ? f.evidence : f.evidence.slice(0, 3);
  for (const e of evidence) out.push(`        - ${e}`);
  if (!verbose && f.evidence.length > 3) out.push(`        - ... ${f.evidence.length - 3} more (use --verbose)`);
  if (f.status !== 'pass' && f.status !== 'observation') out.push(`        What to do: ${f.recommendation}`);
  for (const g of f.guidance) if (verbose) out.push(`        See: ${g.title} <${g.url}>`);
  return out;
}

function formatTrace(trace: readonly FocusSnapshot[]): string[] {
  return trace.map((s) => `  ${String(s.step).padStart(3)}  ${s.key.padEnd(5)}  ${describeFocus(s.focus)}`);
}
