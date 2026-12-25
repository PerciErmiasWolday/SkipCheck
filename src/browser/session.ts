import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import type { ScanConfig } from '../core/types.js';
import { BrowserLaunchError, errorMessage } from '../utils/errors.js';
import { installAgent } from './agent.js';

/** Monotonic time budget shared by every stage of one scan. */
export class Deadline {
  private readonly end: number;
  constructor(budgetMs: number, private readonly now: () => number = () => performance.now()) {
    this.end = this.now() + budgetMs;
  }
  remaining(): number {
    return Math.max(0, this.end - this.now());
  }
  expired(): boolean {
    return this.remaining() === 0;
  }
}

export async function launchBrowser(config: ScanConfig): Promise<Browser> {
  try {
    return await chromium.launch({ headless: config.headless });
  } catch (error) {
    throw new BrowserLaunchError(
      `Could not launch ${config.browser}: ${errorMessage(error)}. If browsers are not installed, run: npx playwright install chromium`,
      { cause: error },
    );
  }
}

export interface ScanPage {
  context: BrowserContext;
  page: Page;
  /** Messages from dialogs that were auto-dismissed. */
  dialogs: string[];
  close(): Promise<void>;
}

/**
 * Each navigation path gets its own BrowserContext: separate cookies,
 * storage and focus state, so the baseline path cannot influence the
 * assisted one (e.g. a dismissed cookie banner or a visited-link style).
 */
export async function openScanPage(browser: Browser, config: ScanConfig): Promise<ScanPage> {
  const context = await browser.newContext({
    viewport: config.viewport,
    reducedMotion: 'no-preference',
    // Keep starting conditions reproducible across machines.
    locale: 'en-US',
    timezoneId: 'UTC',
  });
  context.setDefaultTimeout(10_000);
  await context.addInitScript(installAgent);
  const page = await context.newPage();
  // Never let a scan keep extra windows open. Registered after newPage(),
  // and excluding our own page, because 'page' also fires for newPage().
  context.on('page', (popup) => {
    if (popup !== page) void popup.close().catch(() => undefined);
  });
  const dialogs: string[] = [];
  page.on('dialog', (dialog) => {
    dialogs.push(`${dialog.type()}: ${dialog.message().slice(0, 120)}`);
    void dialog.dismiss().catch(() => undefined);
  });
  return {
    context,
    page,
    dialogs,
    close: () => context.close(),
  };
}

export interface LoadResult {
  finalUrl: string;
  httpStatus: number | null;
  redirectChain: string[];
  limitations: string[];
}

/**
 * Navigates and waits for readiness using bounded checks only:
 * DOMContentLoaded (required), then the load event (up to 5 s), then a
 * DOM-quiet period (300 ms without mutations, up to 2 s). Network-idle is
 * deliberately not used: analytics and long-polling can keep it from ever
 * firing.
 */
export async function loadPage(page: Page, url: string, deadline: Deadline): Promise<LoadResult> {
  const limitations: string[] = [];
  const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: Math.max(1, deadline.remaining()) });

  const redirectChain: string[] = [];
  for (let req = response?.request().redirectedFrom() ?? null; req; req = req.redirectedFrom()) redirectChain.unshift(req.url());

  const httpStatus = response?.status() ?? null;
  if (httpStatus !== null && httpStatus >= 400) limitations.push(`Server responded with HTTP ${httpStatus}; the scanned page may be an error page`);

  const loadBudget = Math.min(5_000, deadline.remaining());
  try {
    await page.waitForLoadState('load', { timeout: Math.max(1, loadBudget) });
  } catch {
    limitations.push(`The load event did not fire within ${loadBudget} ms; late resources may change the page`);
  }

  const quiet = await pageAgent.waitForDomQuiet(page, 300, Math.min(2_000, Math.max(1, deadline.remaining())));
  if (!quiet) limitations.push('The DOM was still changing 2 s after load; dynamic content may affect results');

  return { finalUrl: page.url(), httpStatus, redirectChain, limitations };
}

/**
 * Typed client for the in-page agent. Each wrapper passes a tiny function
 * to page.evaluate; it is serialized and run in the page, so it may only use
 * its own argument and `window`. (A generic eval-based bridge would be
 * shorter but breaks on pages whose CSP forbids eval.)
 */
export const pageAgent = {
  validateSelector: (page: Page, selector: string) => page.evaluate((s) => window.__skipcheckAgent!.validateSelector(s), selector),
  detectMainCandidates: (page: Page, userSelector: string | null, commonIds: readonly string[]) =>
    page.evaluate(([s, ids]) => window.__skipcheckAgent!.detectMainCandidates(s, ids), [userSelector, commonIds] as const),
  setMain: (page: Page, selector: string | null) => page.evaluate((s) => window.__skipcheckAgent!.setMain(s), selector),
  detectSkipLinks: (page: Page, userSelector: string | null) => page.evaluate((s) => window.__skipcheckAgent!.detectSkipLinks(s), userSelector),
  inspectFocus: (page: Page) => page.evaluate(() => window.__skipcheckAgent!.inspectFocus()),
  isFocused: (page: Page, selector: string) => page.evaluate((s) => window.__skipcheckAgent!.isFocused(s), selector),
  visibilityOf: (page: Page, selector: string) => page.evaluate((s) => window.__skipcheckAgent!.visibilityOf(s), selector),
  scroll: (page: Page) => page.evaluate(() => window.__skipcheckAgent!.scroll()),
  settleAnimations: (page: Page, selector: string, maxMs: number) =>
    page.evaluate(([s, ms]) => window.__skipcheckAgent!.settleAnimations(s, ms), [selector, maxMs] as const),
  waitForDomQuiet: (page: Page, quietMs: number, maxMs: number) =>
    page.evaluate(([q, m]) => window.__skipcheckAgent!.waitForDomQuiet(q, m), [quietMs, maxMs] as const),
  nextFrames: (page: Page) => page.evaluate(() => window.__skipcheckAgent!.nextFrames()),
};

export function stripHash(url: string): string {
  const i = url.indexOf('#');
  return i === -1 ? url : url.slice(0, i);
}

export function hashOf(url: string): string {
  const i = url.indexOf('#');
  return i === -1 ? '' : url.slice(i);
}
