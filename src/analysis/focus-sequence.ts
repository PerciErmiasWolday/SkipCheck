/**
 * Pure detection of repetition in a sequence of focused-element identities.
 *
 * Input: one entry per Tab press. A number is the in-page WeakMap identity of
 * the focused element; null means nothing in the document had focus (e.g.
 * focus moved to browser UI after the last element).
 *
 * Classification:
 *  - document_wrap:  focus came back to the first element focused, i.e. the
 *                    entire tab order was traversed. Normal browser behaviour.
 *  - focus_stuck:    the same element stayed focused for several Tabs (A, A, A).
 *  - possible_cycle: a sub-sequence repeats without returning to the start
 *                    (A, B, C, A, B, ...). Could be a modal, a trap or DOM
 *                    replacement; reported as needing manual review, never as
 *                    a definitive keyboard trap.
 *
 * Time O(t) per call, space O(1) beyond the input, where t = sequence length.
 * The navigator calls it after each Tab, so a whole path costs O(t^2) in the
 * worst case; with t <= 1000 this is negligible next to one browser round trip.
 */

export type Repetition =
  | { kind: 'none' }
  | { kind: 'document_wrap'; index: number }
  | { kind: 'focus_stuck'; index: number; id: number }
  | { kind: 'possible_cycle'; index: number; period: number; cycleIds: number[] };

export interface RepetitionOptions {
  /** Consecutive identical focus events that count as "stuck". */
  stuckThreshold: number;
  /** Consecutive positions matching the previous period needed to report a cycle. */
  cycleConfirmations: number;
}

const DEFAULT_OPTIONS: RepetitionOptions = { stuckThreshold: 3, cycleConfirmations: 2 };

export function detectRepetition(ids: readonly (number | null)[], options: Partial<RepetitionOptions> = {}): Repetition {
  const { stuckThreshold, cycleConfirmations } = { ...DEFAULT_OPTIONS, ...options };
  const last = ids.length - 1;
  const current = ids[last];
  if (current === undefined || current === null) return { kind: 'none' };

  const firstIndex = ids.findIndex((id) => id !== null);

  // Find the previous occurrence of the element just focused.
  let previous = -1;
  for (let i = last - 1; i >= 0; i--) {
    if (ids[i] === current) {
      previous = i;
      break;
    }
  }
  if (previous === -1) return { kind: 'none' };

  const period = last - previous;

  // Count how many consecutive positions, ending at `last`, repeat with this period.
  let matches = 0;
  for (let k = last; k - period >= 0 && ids[k] === ids[k - period]; k--) matches++;

  // Checked before wrap: A, A, A on the very first element is stuck, not a wrap.
  if (period === 1) {
    return matches + 1 >= stuckThreshold ? { kind: 'focus_stuck', index: last, id: current } : { kind: 'none' };
  }
  if (previous === firstIndex) return { kind: 'document_wrap', index: last };
  if (matches >= Math.min(period, cycleConfirmations)) {
    const cycleIds = ids.slice(previous, last).filter((id): id is number => id !== null);
    return { kind: 'possible_cycle', index: last, period, cycleIds };
  }
  return { kind: 'none' };
}

/** Counts distinct elements and repeat visits in a focus sequence. O(t) time, O(u) space for u unique ids. */
export function countFocusVisits(ids: readonly (number | null)[]): { unique: number; repeated: number } {
  const seen = new Set<number>();
  let repeated = 0;
  for (const id of ids) {
    if (id === null) continue;
    if (seen.has(id)) repeated++;
    else seen.add(id);
  }
  return { unique: seen.size, repeated };
}
