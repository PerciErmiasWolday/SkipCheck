import type { AssistedPath, BaselinePath, Metric, NavigationMetrics, Observation } from '../core/types.js';
import { countFocusVisits } from './focus-sequence.js';

const measured = (value: number): Metric => ({ status: 'measured', value });
const unavailable = (reason: string): Metric => ({ status: 'unavailable', reason });

/** Rounds to one decimal place without floating-point artefacts like 87.50000001. */
export function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * reduction = (baseline - assisted) / baseline * 100.
 * Negative values are real measurements (the shortcut costs more than it saves) and are kept.
 */
export function effortReduction(baselineKeystrokes: number, assistedKeystrokes: number): Metric {
  if (!Number.isFinite(baselineKeystrokes) || !Number.isFinite(assistedKeystrokes)) return unavailable('non-finite input');
  if (baselineKeystrokes <= 0) return unavailable('baseline effort is zero, so a percentage is undefined');
  return measured(round1(((baselineKeystrokes - assistedKeystrokes) / baselineKeystrokes) * 100));
}

/**
 * Derives all navigation metrics from the two observed paths.
 * Savings are only computed when both paths reached the *same* endpoint
 * element; comparing different destinations would be meaningless.
 */
export function computeMetrics(baseline: BaselinePath | null, assisted: AssistedPath): NavigationMetrics {
  const ids = (baseline?.trace ?? []).map((s) => (s.focus.kind === 'element' ? s.focus.element.sessionId : null));
  const visits = countFocusVisits(ids);

  const baselineTabs: Metric = !baseline
    ? unavailable('baseline navigation did not run')
    : baseline.endpoint
      ? measured(baseline.tabsPressed)
      : unavailable(`main content not reached by Tab (stopped: ${baseline.stop.kind})`);

  let tabsToSkipLink: Metric;
  let tabsWithSkip: Metric;
  let assistedReached: Observation<boolean>;
  let assistedEndpointSelector: string | null = null;

  switch (assisted.status) {
    case 'not_run':
      tabsToSkipLink = unavailable(assisted.reason);
      tabsWithSkip = unavailable(assisted.reason);
      assistedReached = { status: 'not_tested', reason: assisted.reason };
      break;
    case 'error':
      tabsToSkipLink = unavailable(`assisted path failed: ${assisted.message}`);
      tabsWithSkip = tabsToSkipLink;
      assistedReached = { status: 'inconclusive', reason: assisted.message };
      break;
    case 'skip_link_not_reached':
      tabsToSkipLink = unavailable(`skip link not reached by Tab (stopped: ${assisted.stop.kind})`);
      tabsWithSkip = tabsToSkipLink;
      assistedReached = { status: 'not_tested', reason: 'skip link could not be reached and activated' };
      break;
    case 'activated': {
      tabsToSkipLink = measured(assisted.tabsToSkipLink);
      const outcome = assisted.outcome;
      if (outcome.kind === 'bypassed') {
        tabsWithSkip = measured(assisted.tabsToSkipLink + outcome.postActivationTabs);
        assistedReached = { status: 'observed', value: true };
        assistedEndpointSelector = outcome.endpoint.selector;
      } else if (outcome.kind === 'not_verifiable' || outcome.kind === 'unexpected_navigation') {
        const reason = outcome.kind === 'not_verifiable' ? outcome.reason : 'page navigated away after activation';
        tabsWithSkip = unavailable(reason);
        assistedReached = { status: 'inconclusive', reason };
      } else {
        tabsWithSkip = unavailable(`skip link did not lead into main content: ${outcome.kind.replaceAll('_', ' ')}`);
        assistedReached = { status: 'observed', value: false };
      }
      break;
    }
  }

  const totalWithSkip: Metric = tabsWithSkip.status === 'measured' ? measured(tabsWithSkip.value + 1) : tabsWithSkip;

  let comparable: Observation<boolean>;
  if (baseline?.endpoint && assistedEndpointSelector !== null) {
    comparable = { status: 'observed', value: baseline.endpoint.selector === assistedEndpointSelector };
  } else {
    comparable = { status: 'not_tested', reason: 'at least one path did not reach an endpoint in main content' };
  }

  let saved: Metric;
  let reduction: Metric;
  if (baselineTabs.status === 'unavailable') {
    saved = unavailable('the baseline path did not reach main content');
    reduction = saved;
  } else if (totalWithSkip.status === 'unavailable') {
    saved = unavailable('the skip-link path did not reach main content');
    reduction = saved;
  } else if (comparable.status === 'observed' && !comparable.value) {
    saved = unavailable('baseline and assisted paths ended on different elements');
    reduction = saved;
  } else {
    saved = measured(baselineTabs.value - totalWithSkip.value);
    reduction = effortReduction(baselineTabs.value, totalWithSkip.value);
  }

  return {
    baselineTabsToMain: baselineTabs,
    tabsToSkipLink,
    tabsToMainWithSkip: tabsWithSkip,
    totalKeystrokesWithSkip: totalWithSkip,
    keystrokesSaved: saved,
    effortReductionPercent: reduction,
    endpointsComparable: comparable,
    uniqueFocusedElements: visits.unique,
    repeatedFocusEvents: visits.repeated,
    mainContentReached: { baseline: baseline?.endpoint != null, assisted: assistedReached },
  };
}
