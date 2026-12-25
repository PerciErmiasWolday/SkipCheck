import { describe, expect, it } from 'vitest';
import { countFocusVisits, detectRepetition } from '../../src/analysis/focus-sequence.js';

/** Runs detection the way the navigator does: after every step, stopping at the first non-none result. */
function firstDetection(ids: (number | null)[]) {
  for (let i = 1; i <= ids.length; i++) {
    const r = detectRepetition(ids.slice(0, i));
    if (r.kind !== 'none') return r;
  }
  return { kind: 'none' as const };
}

describe('detectRepetition', () => {
  it('finds nothing in a strictly new sequence', () => {
    expect(firstDetection([1, 2, 3, 4, 5])).toEqual({ kind: 'none' });
  });

  it('classifies returning to the first element as a document wrap', () => {
    expect(firstDetection([1, 2, 3, null, 1])).toEqual({ kind: 'document_wrap', index: 4 });
  });

  it('treats a wrap without a focus gap as a wrap too', () => {
    expect(firstDetection([1, 2, 3, 1])).toMatchObject({ kind: 'document_wrap' });
  });

  it('detects A -> A -> A as focus stuck, but not A -> A', () => {
    expect(detectRepetition([1, 2, 2])).toEqual({ kind: 'none' });
    expect(firstDetection([1, 2, 2, 2])).toEqual({ kind: 'focus_stuck', index: 3, id: 2 });
  });

  it('classifies A -> A -> A on the first element as stuck, not as a wrap', () => {
    expect(firstDetection([1, 1, 1])).toMatchObject({ kind: 'focus_stuck', id: 1 });
  });

  it('detects a repeating sub-sequence that excludes the start as a possible cycle', () => {
    const r = firstDetection([1, 2, 3, 4, 2, 3, 4]);
    expect(r).toMatchObject({ kind: 'possible_cycle', index: 5, period: 3 });
    if (r.kind === 'possible_cycle') expect([...r.cycleIds].sort()).toEqual([2, 3, 4]);
  });

  it('does not report a cycle after a single revisit', () => {
    // 3 is revisited once, but the element before it differs: no evidence of periodicity yet.
    expect(firstDetection([1, 2, 3, 4, 3])).toEqual({ kind: 'none' });
  });

  it('ignores null entries when the current step has no focus', () => {
    expect(detectRepetition([1, 2, null])).toEqual({ kind: 'none' });
  });
});

describe('countFocusVisits', () => {
  it('counts unique and repeated visits, ignoring nulls', () => {
    expect(countFocusVisits([1, 2, null, 1, 3, 2])).toEqual({ unique: 3, repeated: 2 });
  });
});
