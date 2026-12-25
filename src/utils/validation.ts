import type { BrowserName, ScanConfig } from '../core/types.js';
import { ConfigError } from './errors.js';

export const DEFAULTS = {
  maxTabs: 100,
  timeoutMs: 60_000,
  browser: 'chromium' as BrowserName,
  headless: true,
  viewport: { width: 1280, height: 800 },
  postActivationTabLimit: 10,
} as const;

export const LIMITS = {
  maxTabs: { min: 1, max: 1000 },
  timeoutMs: { min: 1_000, max: 600_000 },
  viewportWidth: { min: 200, max: 7680 },
  viewportHeight: { min: 200, max: 4320 },
  postActivationTabLimit: { min: 1, max: 100 },
  selectorLength: 500,
} as const;

/** Browsers whose keyboard behaviour SkipCheck has been verified against. */
export const SUPPORTED_BROWSERS: readonly BrowserName[] = ['chromium'];

export type UrlCheck = { ok: true; url: string } | { ok: false; issue: string };

/** Accepts absolute http(s) URLs, including localhost. Rejects embedded credentials. */
export function validateUrl(input: string): UrlCheck {
  let parsed: URL;
  try {
    parsed = new URL(input.trim());
  } catch {
    return { ok: false, issue: `"${input}" is not a valid absolute URL (include http:// or https://)` };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, issue: `Unsupported protocol "${parsed.protocol}"; only http: and https: are supported` };
  }
  if (!parsed.hostname) return { ok: false, issue: 'URL has no hostname' };
  if (parsed.username || parsed.password) {
    return { ok: false, issue: 'URLs containing credentials are not accepted (they would be written into reports)' };
  }
  return { ok: true, url: parsed.href };
}

function checkInteger(name: string, value: number, range: { min: number; max: number }, issues: string[]): void {
  if (!Number.isInteger(value) || value < range.min || value > range.max) {
    issues.push(`${name} must be an integer between ${range.min} and ${range.max} (received ${value})`);
  }
}

function checkSelector(name: string, value: string | undefined, issues: string[]): void {
  if (value === undefined) return;
  if (value.trim() === '') issues.push(`${name} must not be empty`);
  else if (value.length > LIMITS.selectorLength) issues.push(`${name} is longer than ${LIMITS.selectorLength} characters`);
  // Syntax is checked against a real DOM by the scanner, which is the only authoritative parser.
}

export type ScanConfigInput = Partial<Omit<ScanConfig, 'url'>> & { url: string };

/** Fills defaults and validates every field. Throws ConfigError listing all problems at once. */
export function resolveConfig(input: ScanConfigInput): ScanConfig {
  const issues: string[] = [];
  const urlCheck = validateUrl(input.url);
  if (!urlCheck.ok) issues.push(urlCheck.issue);

  const config: ScanConfig = {
    url: urlCheck.ok ? urlCheck.url : input.url,
    maxTabs: input.maxTabs ?? DEFAULTS.maxTabs,
    timeoutMs: input.timeoutMs ?? DEFAULTS.timeoutMs,
    browser: input.browser ?? DEFAULTS.browser,
    headless: input.headless ?? DEFAULTS.headless,
    viewport: input.viewport ?? { ...DEFAULTS.viewport },
    postActivationTabLimit: input.postActivationTabLimit ?? DEFAULTS.postActivationTabLimit,
  };
  if (input.mainSelector !== undefined) config.mainSelector = input.mainSelector;
  if (input.skipLinkSelector !== undefined) config.skipLinkSelector = input.skipLinkSelector;

  checkInteger('maxTabs', config.maxTabs, LIMITS.maxTabs, issues);
  checkInteger('timeoutMs', config.timeoutMs, LIMITS.timeoutMs, issues);
  checkInteger('viewport width', config.viewport.width, LIMITS.viewportWidth, issues);
  checkInteger('viewport height', config.viewport.height, LIMITS.viewportHeight, issues);
  checkInteger('postActivationTabLimit', config.postActivationTabLimit, LIMITS.postActivationTabLimit, issues);
  checkSelector('mainSelector', config.mainSelector, issues);
  checkSelector('skipLinkSelector', config.skipLinkSelector, issues);
  if (!SUPPORTED_BROWSERS.includes(config.browser)) {
    issues.push(`Browser "${config.browser}" is not supported yet; supported: ${SUPPORTED_BROWSERS.join(', ')}`);
  }

  if (issues.length > 0) throw new ConfigError(issues);
  return config;
}

/** Parses "1280x800". Returns null for malformed input. */
export function parseViewport(input: string): { width: number; height: number } | null {
  const match = /^(\d+)x(\d+)$/i.exec(input.trim());
  if (!match) return null;
  return { width: Number(match[1]), height: Number(match[2]) };
}
