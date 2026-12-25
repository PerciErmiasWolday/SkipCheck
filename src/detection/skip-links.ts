import type { Confidence, RawSkipLink, SkipLinkCandidate } from '../core/types.js';

/**
 * Text patterns are one signal among several, never the only one, so a
 * skip link in an unlisted language is still found through its structure
 * (early position + fragment target that is/contains main).
 */
const SKIP_TEXT_PATTERNS: readonly RegExp[] = [
  /\b(skip|jump|go|bypass)\b.*\b(content|main|navigation|nav|menu)\b/i, // English
  /\bsaltar\b|\bir al contenido\b/i, // Spanish
  /\baller au contenu\b|\bpasser\b.*\b(contenu|navigation)\b|\bcontenu principal\b/i, // French
  /\bzum (haupt)?inhalt\b|\binhalt springen\b|\bnavigation überspringen\b/i, // German
  /\bpular\b|\bir para o conteúdo\b/i, // Portuguese
  /\bvai al contenuto\b|\bsalta\b/i, // Italian
  /\bnaar (de )?(hoofd)?inhoud\b/i, // Dutch
  /本文へ|メインコンテンツへ|跳到主要内容|跳至内容|본문 바로가기/, // Japanese, Chinese, Korean
  /перейти к (основному )?содержанию/i, // Russian
];

const TOP_FRAGMENTS = new Set(['top', 'page-top', 'pagetop', 'header', 'site-header']);

export function matchesSkipText(text: string): boolean {
  return SKIP_TEXT_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * Scores one candidate. Positive weights favour typical skip-link traits;
 * negative weights capture table-of-contents and back-to-top links.
 * Weights are deliberately small integers so the reasoning stays explainable
 * (every point is listed in `signals`).
 */
export function scoreSkipLink(raw: RawSkipLink): SkipLinkCandidate {
  const signals: string[] = [];
  let score = 0;
  const add = (points: number, signal: string): void => {
    score += points;
    signals.push(`${points > 0 ? '+' : ''}${points} ${signal}`);
  };

  if (raw.userProvided) add(10, 'provided via --skip-link-selector');
  if (matchesSkipText(raw.text)) add(3, 'link text resembles a skip link');

  switch (raw.targetRelation) {
    case 'is_main':
    case 'contains_main':
      add(3, 'target is or contains the main content');
      break;
    case 'inside_main':
      add(2, 'target is inside the main content');
      break;
    case 'outside_main':
      add(-1, 'target is outside the main content');
      break;
    case 'missing':
      signals.push('0 target element does not exist');
      break;
    case 'no_main':
      break;
  }

  if (raw.tabOrderIndex !== null) {
    if (raw.tabOrderIndex < 3) add(2, `among the first 3 focusable elements (position ${raw.tabOrderIndex + 1})`);
    else if (raw.tabOrderIndex < 10) add(1, `among the first 10 focusable elements (position ${raw.tabOrderIndex + 1})`);
  }

  if (raw.linkInsideMain) add(-4, 'link is itself inside main content (likely in-page/table-of-contents link)');
  if (raw.targetPrecedesLink) add(-4, 'target precedes the link (likely a back-to-top link)');
  if (raw.fragment !== null && TOP_FRAGMENTS.has(raw.fragment.toLowerCase())) add(-4, `fragment "#${raw.fragment}" points to the top of the page`);

  return {
    ...raw,
    score,
    confidence: toConfidence(score),
    signals,
    activatable: raw.fragment !== null && raw.fragment !== '',
  };
}

export function toConfidence(score: number): Confidence {
  if (score >= 5) return 'high';
  if (score >= 3) return 'medium';
  return 'low';
}

/** Scores all candidates and sorts by score (ties: earlier tab position). O(s log s). */
export function rankSkipLinks(raws: readonly RawSkipLink[]): SkipLinkCandidate[] {
  return raws
    .map(scoreSkipLink)
    .sort((a, b) => b.score - a.score || (a.tabOrderIndex ?? Infinity) - (b.tabOrderIndex ?? Infinity));
}

/** The single candidate SkipCheck will exercise: highest ranked, at least medium confidence, activatable. */
export function chooseCandidateToTest(ranked: readonly SkipLinkCandidate[]): SkipLinkCandidate | null {
  return ranked.find((c) => c.confidence !== 'low' && c.activatable) ?? null;
}
