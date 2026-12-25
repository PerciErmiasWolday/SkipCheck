import type { Page } from 'playwright';
import { detectRepetition } from '../analysis/focus-sequence.js';
import type {
  ActivationOutcome,
  AssistedPath,
  BaselinePath,
  ElementInfo,
  FocusSnapshot,
  FocusState,
  KeyName,
  SkipLinkCandidate,
  StopReason,
} from '../core/types.js';
import { errorMessage } from '../utils/errors.js';
import { type Deadline, hashOf, pageAgent, stripHash } from './session.js';

/**
 * Keyboard navigation over a real page.
 *
 * Every step is: real key press (Playwright dispatches native input events,
 * not synthetic DOM events) -> wait two animation frames so focus handlers
 * can update the DOM -> observe document.activeElement through the agent.
 * Focus is never moved programmatically.
 *
 * Cost per step: one key press + two page round trips; observation is O(d)
 * for the element's depth plus one O(n) unique-id lookup per ancestor.
 */

export interface NavContext {
  page: Page;
  deadline: Deadline;
  /** performance.now() at scan start, for elapsedMs. */
  startedAt: number;
  /** Document URL without fragment; any other URL means cross-document navigation. */
  documentUrl: string;
}

type StepResult = { kind: 'snapshot'; snapshot: FocusSnapshot } | { kind: 'navigated'; url: string };

async function pressAndObserve(ctx: NavContext, key: KeyName, step: number): Promise<StepResult> {
  await ctx.page.keyboard.press(key);
  try {
    await pageAgent.nextFrames(ctx.page);
    if (stripHash(ctx.page.url()) !== ctx.documentUrl) return { kind: 'navigated', url: ctx.page.url() };
    const [focus, scroll] = await Promise.all([pageAgent.inspectFocus(ctx.page), pageAgent.scroll(ctx.page)]);
    return {
      kind: 'snapshot',
      snapshot: {
        step,
        key,
        focus,
        scrollX: scroll.x,
        scrollY: scroll.y,
        urlHash: hashOf(ctx.page.url()),
        elapsedMs: Math.round(performance.now() - ctx.startedAt),
      },
    };
  } catch (error) {
    // A destroyed execution context almost always means the page navigated.
    if (stripHash(ctx.page.url()) !== ctx.documentUrl) return { kind: 'navigated', url: ctx.page.url() };
    throw error;
  }
}

const focusId = (s: FocusSnapshot): number | null => (s.focus.kind === 'element' ? s.focus.element.sessionId : null);

function selectorsFor(trace: readonly FocusSnapshot[], ids: readonly number[]): string[] {
  const byId = new Map<number, string>();
  for (const s of trace) if (s.focus.kind === 'element') byId.set(s.focus.element.sessionId, s.focus.element.selector);
  return ids.map((id) => byId.get(id) ?? `#${id}`);
}

export interface TabLoopResult {
  stop: StopReason;
  trace: FocusSnapshot[];
  tabsPressed: number;
}

/**
 * Presses Tab until `isGoal` holds or a stopping condition occurs.
 * Bounded by maxTabs and the deadline. The goal is checked before the
 * repetition test so that a wrap landing exactly on the goal still counts.
 */
export async function tabUntil(
  ctx: NavContext,
  options: { maxTabs: number; firstStep: number; isGoal: (focus: FocusState) => boolean | Promise<boolean> },
): Promise<TabLoopResult> {
  const trace: FocusSnapshot[] = [];
  const ids: (number | null)[] = [];
  for (let tabs = 1; tabs <= options.maxTabs; tabs++) {
    if (ctx.deadline.expired()) return { stop: { kind: 'timeout' }, trace, tabsPressed: tabs - 1 };
    const result = await pressAndObserve(ctx, 'Tab', options.firstStep + tabs - 1);
    if (result.kind === 'navigated') return { stop: { kind: 'unexpected_navigation', url: result.url }, trace, tabsPressed: tabs };
    trace.push(result.snapshot);
    ids.push(focusId(result.snapshot));

    if (await options.isGoal(result.snapshot.focus)) return { stop: { kind: 'reached_goal' }, trace, tabsPressed: tabs };

    const repetition = detectRepetition(ids);
    switch (repetition.kind) {
      case 'none':
        break;
      case 'document_wrap':
        return { stop: { kind: 'document_wrap' }, trace, tabsPressed: tabs };
      case 'focus_stuck':
        return { stop: { kind: 'focus_stuck', selector: selectorsFor(trace, [repetition.id])[0]! }, trace, tabsPressed: tabs };
      case 'possible_cycle':
        return {
          stop: { kind: 'possible_cycle', period: repetition.period, repeatedSelectors: selectorsFor(trace, repetition.cycleIds) },
          trace,
          tabsPressed: tabs,
        };
    }
  }
  return { stop: { kind: 'tab_limit' }, trace, tabsPressed: options.maxTabs };
}

/** The focused element if it lies inside (not on) main content, else null. */
const mainContentElement = (focus: FocusState): ElementInfo | null =>
  focus.kind === 'element' && focus.element.inMain && !focus.element.isMain ? focus.element : null;

/** Baseline: plain Tab navigation from a fresh page until the first element inside main. */
export async function runBaseline(ctx: NavContext, maxTabs: number): Promise<BaselinePath> {
  const loop = await tabUntil(ctx, { maxTabs, firstStep: 1, isGoal: (focus) => mainContentElement(focus) !== null });
  const last = loop.trace.at(-1);
  const endpoint = loop.stop.kind === 'reached_goal' && last?.focus.kind === 'element' ? last.focus.element : null;
  return { stop: loop.stop, trace: loop.trace, endpoint, tabsPressed: loop.tabsPressed };
}

export interface AssistedOptions {
  candidate: SkipLinkCandidate;
  mainFocusableCount: number;
  baselineTrace: readonly FocusSnapshot[];
  maxTabs: number;
  postActivationTabLimit: number;
}

/**
 * Assisted path on a separate fresh page:
 *  1. Tab (never programmatic focus) until the candidate is focused.
 *  2. Measure its visibility while focused, after focus transitions settle.
 *  3. Press Enter and observe URL fragment, scroll and focus.
 *  4. Press Tab (bounded) to see where sequential navigation continues.
 *     Browsers may move the sequential focus navigation starting point to a
 *     fragment target without focusing it, so step 4 is the deciding evidence.
 */
export async function runAssisted(ctx: NavContext, options: AssistedOptions): Promise<AssistedPath> {
  const { candidate } = options;
  const trace: FocusSnapshot[] = [];
  try {
    const search = await tabUntil(ctx, {
      maxTabs: options.maxTabs,
      firstStep: 1,
      isGoal: () => pageAgent.isFocused(ctx.page, candidate.selector),
    });
    trace.push(...search.trace);
    if (search.stop.kind !== 'reached_goal') {
      return { status: 'skip_link_not_reached', candidateSelector: candidate.selector, stop: search.stop, tabsPressed: search.tabsPressed, trace };
    }
    const tabsToSkipLink = search.tabsPressed;

    await pageAgent.settleAnimations(ctx.page, candidate.selector, 1_000);
    const visibilityOnFocus = (await pageAgent.visibilityOf(ctx.page, candidate.selector)) ?? {
      verdict: 'uncertain' as const,
      reasons: ['not_connected' as const],
      rect: { x: 0, y: 0, width: 0, height: 0 },
    };
    const scrollBefore = await pageAgent.scroll(ctx.page);
    const hashBefore = hashOf(ctx.page.url());

    const entered = await pressAndObserve(ctx, 'Enter', tabsToSkipLink + 1);
    const base = { status: 'activated' as const, candidateSelector: candidate.selector, tabsToSkipLink, visibilityOnFocus, scrollBefore, hashBefore };
    if (entered.kind === 'navigated') {
      return { ...base, scrollAfter: scrollBefore, hashAfter: hashBefore, focusAfterEnter: { kind: 'none' }, outcome: { kind: 'unexpected_navigation', url: entered.url }, trace };
    }
    // Smooth scrolling and focus scripts may take a moment; wait boundedly for the DOM to settle.
    await pageAgent.waitForDomQuiet(ctx.page, 100, 500);
    const scrollAfter = await pageAgent.scroll(ctx.page);
    const hashAfter = hashOf(ctx.page.url());
    trace.push({ ...entered.snapshot, scrollX: scrollAfter.x, scrollY: scrollAfter.y, urlHash: hashAfter });
    const focusAfterEnter = entered.snapshot.focus;
    const activated = { ...base, scrollAfter, hashAfter, focusAfterEnter };
    const scrollChanged = scrollAfter.x !== scrollBefore.x || scrollAfter.y !== scrollBefore.y;
    const hashChanged = hashAfter !== hashBefore;

    // Enter itself placed focus on a Tab-reachable element in main (e.g. href="#first-article-link").
    const enteredElement = mainContentElement(focusAfterEnter);
    if (enteredElement?.sequentiallyFocusable) {
      return { ...activated, outcome: { kind: 'bypassed', postActivationTabs: 0, endpoint: enteredElement, focusMovedToTarget: true }, trace };
    }

    if (options.mainFocusableCount === 0) {
      return {
        ...activated,
        outcome: { kind: 'not_verifiable', reason: 'main content has no focusable elements to continue navigation into', hashChanged, scrollChanged },
        trace,
      };
    }

    const focusMovedToTarget = focusAfterEnter.kind === 'element' && focusAfterEnter.element.inMain;
    const skipStep = options.baselineTrace.find((s) => s.focus.kind === 'element' && s.focus.element.selector === candidate.selector);
    const naturalNext = skipStep ? options.baselineTrace.find((s) => s.step === skipStep.step + 1)?.focus ?? null : null;

    const budget = Math.min(options.postActivationTabLimit, options.maxTabs - tabsToSkipLink);
    // Holder object: the goal callback records the classified outcome as soon as it is known.
    const state: { outcome: ActivationOutcome | null; postTabs: number } = { outcome: null, postTabs: 0 };
    const post = await tabUntil(ctx, {
      maxTabs: Math.max(1, budget),
      firstStep: tabsToSkipLink + 2,
      isGoal: (focus) => {
        state.postTabs++;
        const reached = mainContentElement(focus);
        if (reached) {
          state.outcome = { kind: 'bypassed', postActivationTabs: state.postTabs, endpoint: reached, focusMovedToTarget };
          return true;
        }
        if (state.postTabs === 1) {
          if (naturalNext && sameElement(focus, naturalNext)) {
            state.outcome = { kind: 'sequential_start_unchanged', scrollChanged, hashChanged, nextFocus: focus };
            return true;
          }
          if (focus.kind === 'element' && (focus.element.inNavigation || focus.element.inBanner)) {
            state.outcome = { kind: 'focus_returned_to_repeated_content', nextFocus: focus };
            return true;
          }
        }
        return false;
      },
    });
    trace.push(...post.trace);
    const finalOutcome: ActivationOutcome = state.outcome ?? { kind: 'main_not_reached', stop: post.stop, postActivationTabs: post.tabsPressed };
    return { ...activated, outcome: finalOutcome, trace };
  } catch (error) {
    return { status: 'error', message: errorMessage(error), trace };
  }
}

function sameElement(a: FocusState, b: FocusState): boolean {
  if (a.kind === 'none' || b.kind === 'none') return a.kind === b.kind;
  return a.element.selector === b.element.selector;
}
