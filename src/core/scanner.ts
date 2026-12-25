import { randomUUID } from 'node:crypto';
import type { Browser } from 'playwright';
import { deriveFindings } from '../analysis/findings.js';
import { computeMetrics } from '../analysis/metrics.js';
import { runAssisted, runBaseline, type NavContext } from '../browser/navigator.js';
import { Deadline, launchBrowser, loadPage, openScanPage, pageAgent, stripHash, type ScanPage } from '../browser/session.js';
import { COMMON_MAIN_IDS, selectMainContent } from '../detection/main-content.js';
import { chooseCandidateToTest, rankSkipLinks } from '../detection/skip-links.js';
import { ConfigError, errorMessage } from '../utils/errors.js';
import { SCHEMA_VERSION, TOOL_NAME, TOOL_VERSION } from '../version.js';
import type { AssistedPath, BaselinePath, MainContentDetection, ScanConfig, ScanError, ScanResult, SkipLinkCandidate } from './types.js';

export interface ScanDependencies {
  launch?: (config: ScanConfig) => Promise<Browser>;
  log?: (message: string) => void;
  now?: () => Date;
}

/**
 * Runs one scan. Pipeline:
 *   launch -> [baseline context: load, detect main, detect skip links, Tab]
 *          -> [assisted context: load, Tab to skip link, Enter, Tab]
 *          -> pure analysis (metrics, findings) -> ScanResult
 *
 * Throws only ConfigError (bad selector syntax) and BrowserLaunchError.
 * Every other failure is captured in the result, so callers always get a
 * report describing what was and was not measured. The browser is closed
 * in `finally`, on every path.
 */
export async function scan(config: ScanConfig, deps: ScanDependencies = {}): Promise<ScanResult> {
  const log = deps.log ?? (() => undefined);
  const startedAt = performance.now();
  const deadline = new Deadline(config.timeoutMs);
  const errors: ScanError[] = [];
  const limitations: string[] = [];

  const result: ScanResult = {
    schemaVersion: SCHEMA_VERSION,
    tool: { name: TOOL_NAME, version: TOOL_VERSION },
    scanId: randomUUID(),
    url: config.url,
    finalUrl: null,
    redirectChain: [],
    httpStatus: null,
    timestamp: (deps.now ?? (() => new Date()))().toISOString(),
    durationMs: 0,
    environment: { browser: config.browser, browserVersion: null, headless: config.headless, viewport: config.viewport },
    config: {
      maxTabs: config.maxTabs,
      timeoutMs: config.timeoutMs,
      mainSelector: config.mainSelector ?? null,
      skipLinkSelector: config.skipLinkSelector ?? null,
      postActivationTabLimit: config.postActivationTabLimit,
    },
    status: 'failed',
    mainContent: null,
    metrics: null,
    skipLinks: { candidates: [], testedSelector: null },
    baseline: null,
    assisted: { status: 'not_run', reason: 'scan did not reach the assisted stage' },
    findings: [],
    limitations,
    errors,
  };

  log(`Launching ${config.browser}${config.headless ? ' (headless)' : ''}`);
  const browser = await (deps.launch ?? launchBrowser)(config);
  try {
    result.environment.browserVersion = browser.version();

    // ---- Baseline context -------------------------------------------------
    const first = await openScanPage(browser, config);
    let main: MainContentDetection;
    let candidates: SkipLinkCandidate[];
    let baseline: BaselinePath | null = null;
    try {
      await validateSelectors(first, config);
      log(`Loading ${config.url}`);
      try {
        const load = await loadPage(first.page, config.url, deadline);
        result.finalUrl = load.finalUrl;
        result.httpStatus = load.httpStatus;
        result.redirectChain = load.redirectChain;
        limitations.push(...load.limitations);
      } catch (error) {
        errors.push({ stage: 'load', message: errorMessage(error) });
        return result;
      }
      const documentUrl = stripHash(first.page.url());

      const raw = await pageAgent.detectMainCandidates(first.page, config.mainSelector ?? null, COMMON_MAIN_IDS);
      main = selectMainContent(raw);
      result.mainContent = main;
      await pageAgent.setMain(first.page, main.status === 'detected' ? main.selector : null);
      log(`Main content: ${main.status === 'detected' ? `${main.selector} (${main.strategy})` : main.status}`);

      candidates = rankSkipLinks(await pageAgent.detectSkipLinks(first.page, config.skipLinkSelector ?? null));
      result.skipLinks.candidates = candidates;

      log('Running baseline keyboard navigation');
      try {
        baseline = await runBaseline(navContext(first, deadline, startedAt, documentUrl), config.maxTabs);
        result.baseline = baseline;
      } catch (error) {
        errors.push({ stage: 'baseline', message: errorMessage(error) });
      }
      noteDialogs(first, 'baseline', limitations);
    } finally {
      await first.close();
    }

    // ---- Assisted context -------------------------------------------------
    const tested = chooseCandidateToTest(candidates);
    result.skipLinks.testedSelector = tested?.selector ?? null;
    let assisted: AssistedPath;
    if (!tested) {
      assisted = { status: 'not_run', reason: 'no skip-link candidate with sufficient confidence' };
    } else if (main.status !== 'detected') {
      assisted = { status: 'not_run', reason: 'main content was not identified, so the skip-link destination cannot be verified' };
    } else if (deadline.expired()) {
      assisted = { status: 'not_run', reason: 'scan time budget exhausted before the assisted path' };
    } else {
      log(`Testing skip link ${tested.selector}`);
      assisted = await runAssistedInFreshContext(browser, config, deadline, startedAt, main, tested, baseline, errors, limitations);
    }
    result.assisted = assisted;

    // ---- Pure analysis ------------------------------------------------------
    const metrics = computeMetrics(baseline, assisted);
    result.metrics = metrics;
    result.findings = deriveFindings({ main, baseline, candidates, tested, assisted, metrics, maxTabs: config.maxTabs });
    result.status = scanStatus(baseline, assisted, errors);
    return result;
  } catch (error) {
    if (error instanceof ConfigError) throw error;
    errors.push({ stage: 'internal', message: errorMessage(error) });
    result.status = 'failed';
    return result;
  } finally {
    result.durationMs = Math.round(performance.now() - startedAt);
    await browser.close().catch((error: unknown) => log(`Warning: browser did not close cleanly: ${errorMessage(error)}`));
  }
}

async function runAssistedInFreshContext(
  browser: Browser,
  config: ScanConfig,
  deadline: Deadline,
  startedAt: number,
  main: Extract<MainContentDetection, { status: 'detected' }>,
  tested: SkipLinkCandidate,
  baseline: BaselinePath | null,
  errors: ScanError[],
  limitations: string[],
): Promise<AssistedPath> {
  const second = await openScanPage(browser, config);
  try {
    await loadPage(second.page, config.url, deadline);
    const documentUrl = stripHash(second.page.url());
    const mainFound = await pageAgent.setMain(second.page, main.selector);
    if (!mainFound) {
      limitations.push('Main content selector did not resolve on the second page load; page structure may be non-deterministic');
      return { status: 'not_run', reason: 'main content not found on the fresh assisted-path page' };
    }
    const assisted = await runAssisted(navContext(second, deadline, startedAt, documentUrl), {
      candidate: tested,
      mainFocusableCount: main.focusableCount,
      baselineTrace: baseline?.trace ?? [],
      maxTabs: config.maxTabs,
      postActivationTabLimit: config.postActivationTabLimit,
    });
    if (assisted.status === 'error') errors.push({ stage: 'assisted', message: assisted.message });
    noteDialogs(second, 'assisted', limitations);
    return assisted;
  } catch (error) {
    const message = errorMessage(error);
    errors.push({ stage: 'assisted', message });
    return { status: 'error', message, trace: [] };
  } finally {
    await second.close();
  }
}

async function validateSelectors(scanPage: ScanPage, config: ScanConfig): Promise<void> {
  // about:blank has the agent installed too, giving us a real CSS parser before we touch the target.
  await scanPage.page.goto('about:blank');
  const issues: string[] = [];
  for (const [name, selector] of [
    ['mainSelector', config.mainSelector],
    ['skipLinkSelector', config.skipLinkSelector],
  ] as const) {
    if (selector !== undefined && !(await pageAgent.validateSelector(scanPage.page, selector))) {
      issues.push(`${name} "${selector}" is not a valid CSS selector`);
    }
  }
  if (issues.length > 0) throw new ConfigError(issues);
}

function navContext(scanPage: ScanPage, deadline: Deadline, startedAt: number, documentUrl: string): NavContext {
  return { page: scanPage.page, deadline, startedAt, documentUrl };
}

function noteDialogs(scanPage: ScanPage, path: string, limitations: string[]): void {
  for (const d of scanPage.dialogs) limitations.push(`A JavaScript dialog was auto-dismissed during the ${path} path (${d})`);
}

const INCOMPLETE_STOPS = new Set(['tab_limit', 'timeout', 'unexpected_navigation', 'error']);

export function scanStatus(baseline: BaselinePath | null, assisted: AssistedPath, errors: readonly ScanError[]): ScanResult['status'] {
  if (!baseline) return errors.length > 0 ? 'failed' : 'partial';
  if (errors.length > 0) return 'partial';
  if (INCOMPLETE_STOPS.has(baseline.stop.kind)) return 'partial';
  if (assisted.status === 'error') return 'partial';
  if (assisted.status === 'skip_link_not_reached' && INCOMPLETE_STOPS.has(assisted.stop.kind)) return 'partial';
  if (assisted.status === 'activated' && assisted.outcome.kind === 'main_not_reached' && INCOMPLETE_STOPS.has(assisted.outcome.stop.kind)) {
    return 'partial';
  }
  return 'completed';
}
