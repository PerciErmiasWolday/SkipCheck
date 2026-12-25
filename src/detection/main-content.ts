import type { MainCandidate, MainCandidatesRaw, MainContentDetection, MainStrategy } from '../core/types.js';

/** Ids checked (in this priority order) when no landmark exists. */
export const COMMON_MAIN_IDS = ['main', 'main-content', 'maincontent', 'mainContent', 'content'] as const;

/**
 * Ordered strategy: user selector > unique <main> > unique [role=main] > common id.
 * An ambiguous tier stops the search instead of silently falling through or
 * picking an arbitrary element, because a wrong "main" would corrupt every
 * downstream measurement.
 *
 * Time O(c) for c candidates. Pure; the page agent collects `raw`.
 */
export function selectMainContent(raw: MainCandidatesRaw): MainContentDetection {
  if (raw.userSelector) {
    const { selector, matches } = raw.userSelector;
    if (matches.length === 0) return { status: 'not_found', reason: `--main-selector "${selector}" matched no visible element` };
    if (matches.length > 1) return { status: 'ambiguous', strategy: 'user_selector', candidates: matches.map((m) => m.selector) };
    return detected(matches[0]!, 'user_selector', 'high');
  }

  const tiers: [MainStrategy, MainCandidate[]][] = [
    ['main_element', raw.mainElements],
    ['role_main', raw.roleMain],
  ];
  for (const [strategy, candidates] of tiers) {
    if (candidates.length === 1) return detected(candidates[0]!, strategy, 'high');
    if (candidates.length > 1) return { status: 'ambiguous', strategy, candidates: candidates.map((c) => c.selector) };
  }

  // Common ids are a heuristic: take the first in documented priority order, at low confidence.
  const byId = raw.commonIds[0];
  if (byId) return detected(byId, 'common_id', 'low');

  return { status: 'not_found', reason: 'No <main>, [role="main"] or common content id (e.g. #main, #content) was found' };
}

function detected(candidate: MainCandidate, strategy: MainStrategy, confidence: 'high' | 'low'): MainContentDetection {
  return { status: 'detected', selector: candidate.selector, strategy, confidence, focusableCount: candidate.focusableCount };
}
