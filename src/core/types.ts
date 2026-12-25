/**
 * Core data model for SkipCheck.
 *
 * Design rule: never collapse "measured false", "unknown", "not tested"
 * and "technical failure" into the same value. Discriminated unions with a
 * `status` or `kind` tag make each case explicit and force consumers
 * (findings, reporters, CI scripts) to handle it.
 */

export type BrowserName = 'chromium' | 'firefox' | 'webkit';

export interface Viewport {
  width: number;
  height: number;
}

/** Validated scan configuration. Output location and format are reporter concerns, not engine concerns. */
export interface ScanConfig {
  url: string;
  /** Upper bound on Tab presses for any single navigation path. */
  maxTabs: number;
  /** Total time budget for the whole scan, in milliseconds. */
  timeoutMs: number;
  browser: BrowserName;
  headless: boolean;
  viewport: Viewport;
  mainSelector?: string;
  skipLinkSelector?: string;
  /** Tab presses allowed after activating a skip link before concluding it did not reach main. */
  postActivationTabLimit: number;
}

// ---------------------------------------------------------------------------
// Generic result wrappers
// ---------------------------------------------------------------------------

/** A boolean-ish observation that may be unknown or untested. */
export type Observation<T> =
  | { status: 'observed'; value: T }
  | { status: 'not_tested'; reason: string }
  | { status: 'inconclusive'; reason: string };

/** A numeric measurement that may be unavailable. Never substitute 0 for "unknown". */
export type Metric = { status: 'measured'; value: number } | { status: 'unavailable'; reason: string };

// ---------------------------------------------------------------------------
// Page observations (produced by the in-page agent)
// ---------------------------------------------------------------------------

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type VisibilityReason =
  | 'not_connected'
  | 'not_rendered'
  | 'css_hidden'
  | 'transparent'
  | 'too_small'
  | 'clipped'
  | 'clipped_by_ancestor'
  | 'outside_viewport'
  | 'possibly_obscured'
  | 'clip_path_unrecognized';

/**
 * `visible`   - no evidence that a sighted user could not perceive it.
 * `hidden`    - at least one strong signal that it cannot be perceived.
 * `uncertain` - only weak or unrecognised signals; needs manual review.
 * Colour contrast is NOT evaluated.
 */
export interface VisibilityReport {
  verdict: 'visible' | 'hidden' | 'uncertain';
  reasons: VisibilityReason[];
  rect: Rect;
}

export interface ElementInfo {
  /** Identity assigned by a WeakMap inside the page; only meaningful within one document. */
  sessionId: number;
  tagName: string;
  idAttr: string | null;
  role: string | null;
  /** Approximation of the accessible name (truncated). Not a full accname computation. */
  name: string | null;
  href: string | null;
  /** Structural CSS path; used to compare elements across separate page loads. */
  selector: string;
  tabIndex: number;
  sequentiallyFocusable: boolean;
  isFrame: boolean;
  isMain: boolean;
  inMain: boolean;
  inNavigation: boolean;
  inBanner: boolean;
  visibility: VisibilityReport;
}

export type FocusState = { kind: 'none' } | { kind: 'element'; element: ElementInfo };

export type KeyName = 'Tab' | 'Enter';

export interface FocusSnapshot {
  step: number;
  key: KeyName;
  focus: FocusState;
  scrollX: number;
  scrollY: number;
  urlHash: string;
  elapsedMs: number;
}

// ---------------------------------------------------------------------------
// Main content detection
// ---------------------------------------------------------------------------

export interface MainCandidate {
  selector: string;
  /** Approximate count of sequentially focusable descendants (DOM order, not real Tab order). */
  focusableCount: number;
}

/** Raw evidence gathered in the page; selection happens in a pure function. */
export interface MainCandidatesRaw {
  userSelector: { selector: string; matches: MainCandidate[] } | null;
  mainElements: MainCandidate[];
  roleMain: MainCandidate[];
  commonIds: MainCandidate[];
}

export type MainStrategy = 'user_selector' | 'main_element' | 'role_main' | 'common_id';
export type Confidence = 'high' | 'medium' | 'low';

export type MainContentDetection =
  | {
      status: 'detected';
      selector: string;
      strategy: MainStrategy;
      confidence: Confidence;
      focusableCount: number;
    }
  | { status: 'ambiguous'; strategy: MainStrategy; candidates: string[] }
  | { status: 'not_found'; reason: string };

// ---------------------------------------------------------------------------
// Skip-link detection
// ---------------------------------------------------------------------------

export type TargetRelation = 'is_main' | 'contains_main' | 'inside_main' | 'outside_main' | 'no_main' | 'missing';

export interface RawSkipLink {
  selector: string;
  text: string;
  href: string | null;
  /** Decoded fragment without '#', or null when the element is not a same-document fragment link. */
  fragment: string | null;
  targetExists: boolean;
  targetSelector: string | null;
  targetRelation: TargetRelation;
  targetPrecedesLink: boolean;
  linkInsideMain: boolean;
  /** Position among sequentially focusable elements in DOM order (0-based); null if not focusable. */
  tabOrderIndex: number | null;
  userProvided: boolean;
  visibilityBeforeFocus: VisibilityReport;
}

export interface SkipLinkCandidate extends RawSkipLink {
  score: number;
  confidence: Confidence;
  /** Human-readable reasons that contributed to the score. */
  signals: string[];
  /** True when SkipCheck is willing to activate it (verified same-document fragment link). */
  activatable: boolean;
}

// ---------------------------------------------------------------------------
// Keyboard navigation paths
// ---------------------------------------------------------------------------

export type StopReason =
  | { kind: 'reached_goal' }
  | { kind: 'tab_limit' }
  | { kind: 'document_wrap' }
  | { kind: 'possible_cycle'; period: number; repeatedSelectors: string[] }
  | { kind: 'focus_stuck'; selector: string }
  | { kind: 'timeout' }
  | { kind: 'unexpected_navigation'; url: string }
  | { kind: 'error'; message: string };

export interface BaselinePath {
  stop: StopReason;
  trace: FocusSnapshot[];
  /** First element reached by Tab inside main content, if any. */
  endpoint: ElementInfo | null;
  tabsPressed: number;
}

export type ActivationOutcome =
  /** Keyboard navigation continued inside main content. */
  | { kind: 'bypassed'; postActivationTabs: number; endpoint: ElementInfo; focusMovedToTarget: boolean }
  /** Next Tab focused the same element it would have without activation. */
  | { kind: 'sequential_start_unchanged'; scrollChanged: boolean; hashChanged: boolean; nextFocus: FocusState }
  /** Next Tab moved focus into header/navigation instead of main. */
  | { kind: 'focus_returned_to_repeated_content'; nextFocus: FocusState }
  /** Post-activation tabbing never entered main within the bound. */
  | { kind: 'main_not_reached'; stop: StopReason; postActivationTabs: number }
  /** Main has no focusable descendants, so sequential continuation cannot be observed. */
  | { kind: 'not_verifiable'; reason: string; hashChanged: boolean; scrollChanged: boolean }
  | { kind: 'unexpected_navigation'; url: string };

export type AssistedPath =
  | { status: 'not_run'; reason: string }
  | { status: 'skip_link_not_reached'; candidateSelector: string; stop: StopReason; tabsPressed: number; trace: FocusSnapshot[] }
  | {
      status: 'activated';
      candidateSelector: string;
      tabsToSkipLink: number;
      visibilityOnFocus: VisibilityReport;
      scrollBefore: { x: number; y: number };
      scrollAfter: { x: number; y: number };
      hashBefore: string;
      hashAfter: string;
      focusAfterEnter: FocusState;
      outcome: ActivationOutcome;
      trace: FocusSnapshot[];
    }
  | { status: 'error'; message: string; trace: FocusSnapshot[] };

// ---------------------------------------------------------------------------
// Metrics, findings, result
// ---------------------------------------------------------------------------

export interface NavigationMetrics {
  baselineTabsToMain: Metric;
  tabsToSkipLink: Metric;
  tabsToMainWithSkip: Metric;
  /** Tabs plus the Enter activation. */
  totalKeystrokesWithSkip: Metric;
  keystrokesSaved: Metric;
  effortReductionPercent: Metric;
  /** Whether baseline and assisted paths ended on the same element. */
  endpointsComparable: Observation<boolean>;
  uniqueFocusedElements: number;
  repeatedFocusEvents: number;
  mainContentReached: { baseline: boolean; assisted: Observation<boolean> };
}

export type FindingCode =
  | 'MAIN_CONTENT_NOT_DETECTED'
  | 'MULTIPLE_MAIN_CANDIDATES'
  | 'MAIN_CONTENT_INFERRED'
  | 'MAIN_CONTENT_HAS_NO_FOCUSABLE_ELEMENTS'
  | 'MAIN_CONTENT_REACHED'
  | 'MAIN_CONTENT_NOT_REACHED'
  | 'SKIP_LINK_NOT_DETECTED'
  | 'SKIP_LINK_NOT_KEYBOARD_REACHABLE'
  | 'SKIP_LINK_TARGET_MISSING'
  | 'SKIP_LINK_NOT_VISIBLE_ON_FOCUS'
  | 'SKIP_LINK_ACTIVATION_FAILED'
  | 'SKIP_LINK_SCROLL_ONLY'
  | 'SKIP_LINK_NAVIGATION_SUCCESS'
  | 'SKIP_LINK_NOT_TESTED'
  | 'FOCUS_RETURNS_TO_HEADER'
  | 'POSSIBLE_FOCUS_CYCLE'
  | 'TAB_LIMIT_REACHED'
  | 'NAVIGATION_TIMEOUT'
  | 'UNEXPECTED_PAGE_NAVIGATION'
  | 'INCOMPARABLE_NAVIGATION_PATHS'
  | 'NO_EFFORT_REDUCTION';

/**
 * pass / fail        - behaviour was observed and matches / contradicts expectations.
 * manual_review      - evidence is ambiguous; a human must decide.
 * incomplete         - the test could not finish (limits, timeouts); not an accessibility result.
 * observation        - neutral measured fact.
 */
export type FindingStatus = 'pass' | 'fail' | 'manual_review' | 'incomplete' | 'observation';
export type Severity = 'info' | 'warning' | 'error';

export interface GuidanceRef {
  title: string;
  url: string;
}

export interface Finding {
  code: FindingCode;
  severity: Severity;
  status: FindingStatus;
  path?: 'baseline' | 'assisted';
  message: string;
  evidence: string[];
  recommendation: string;
  guidance: GuidanceRef[];
}

export interface ScanError {
  stage: 'config' | 'browser' | 'load' | 'detection' | 'baseline' | 'assisted' | 'internal';
  message: string;
}

export interface ScanResult {
  schemaVersion: string;
  tool: { name: string; version: string };
  scanId: string;
  url: string;
  finalUrl: string | null;
  redirectChain: string[];
  httpStatus: number | null;
  timestamp: string;
  durationMs: number;
  environment: { browser: BrowserName; browserVersion: string | null; headless: boolean; viewport: Viewport };
  config: { maxTabs: number; timeoutMs: number; mainSelector: string | null; skipLinkSelector: string | null; postActivationTabLimit: number };
  /** completed: every stage reached a conclusion. partial: a stage was cut short by limits or errors. failed: page could not be scanned. */
  status: 'completed' | 'partial' | 'failed';
  mainContent: MainContentDetection | null;
  metrics: NavigationMetrics | null;
  skipLinks: { candidates: SkipLinkCandidate[]; testedSelector: string | null };
  baseline: BaselinePath | null;
  assisted: AssistedPath;
  findings: Finding[];
  /** Conditions that limit how far results can be trusted (e.g. load event never fired). */
  limitations: string[];
  errors: ScanError[];
}
