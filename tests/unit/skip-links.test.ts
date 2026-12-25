import { describe, expect, it } from 'vitest';
import { chooseCandidateToTest, matchesSkipText, rankSkipLinks, scoreSkipLink } from '../../src/detection/skip-links.js';
import { rawLink } from './helpers.js';

describe('matchesSkipText', () => {
  it.each([
    'Skip to main content',
    'Skip to content',
    'Jump to content',
    'Skip navigation',
    'Bypass navigation',
    'Go to main content',
    'Saltar al contenido principal',
    'Aller au contenu',
    'Zum Inhalt springen',
    '本文へスキップ',
  ])('recognises "%s"', (text) => expect(matchesSkipText(text)).toBe(true));

  it.each(['Back to top', 'Section two', 'Contact us'])('does not match "%s"', (text) => expect(matchesSkipText(text)).toBe(false));
});

describe('scoreSkipLink', () => {
  it('gives a classic skip link high confidence', () => {
    const c = scoreSkipLink(rawLink());
    expect(c.confidence).toBe('high');
    expect(c.activatable).toBe(true);
  });

  it('still detects a skip link with a missing target (so it can be reported as broken)', () => {
    const c = scoreSkipLink(rawLink({ targetExists: false, targetRelation: 'missing', targetSelector: null }));
    expect(c.confidence).toBe('high');
  });

  it('detects an unrecognised-language skip link through structure alone', () => {
    const c = scoreSkipLink(rawLink({ text: 'Lewati ke konten' }));
    expect(c.confidence).toBe('high');
  });

  it('rejects table-of-contents links inside main', () => {
    const c = scoreSkipLink(rawLink({ text: 'Section one', fragment: 'section-1', targetRelation: 'inside_main', linkInsideMain: true, tabOrderIndex: 5 }));
    expect(c.confidence).toBe('low');
  });

  it('rejects back-to-top links', () => {
    const c = scoreSkipLink(rawLink({ text: 'Back to top', fragment: 'top', targetRelation: 'contains_main', targetPrecedesLink: true, tabOrderIndex: 20 }));
    expect(c.confidence).toBe('low');
  });

  it('lists every scoring signal', () => {
    expect(scoreSkipLink(rawLink()).signals.length).toBeGreaterThanOrEqual(3);
  });
});

describe('chooseCandidateToTest', () => {
  it('chooses the highest-ranked activatable candidate', () => {
    const ranked = rankSkipLinks([rawLink({ selector: 'a.toc', text: 'Intro', linkInsideMain: true, targetRelation: 'inside_main', tabOrderIndex: 9 }), rawLink()]);
    expect(chooseCandidateToTest(ranked)?.selector).toBe('a.skip');
  });

  it('never chooses a low-confidence or non-fragment candidate', () => {
    const lowOnly = rankSkipLinks([rawLink({ text: 'x', targetRelation: 'outside_main', tabOrderIndex: 30 })]);
    expect(chooseCandidateToTest(lowOnly)).toBeNull();
    const userButton = rankSkipLinks([rawLink({ userProvided: true, fragment: null, href: null })]);
    expect(chooseCandidateToTest(userButton)).toBeNull();
  });
});
