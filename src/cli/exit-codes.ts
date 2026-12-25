import type { ScanResult } from '../core/types.js';

export const EXIT = {
  ok: 0,
  findingsFailed: 1,
  invalidInput: 2,
  executionFailure: 3,
  incomplete: 4,
} as const;

export type FailOn = 'error' | 'warning' | 'incomplete';
export const FAIL_ON_VALUES: readonly FailOn[] = ['error', 'warning', 'incomplete'];

/**
 * 3 if the scan itself failed (environment problem), else
 * 1 if a configured finding severity occurred with status "fail" (site problem), else
 * 4 if "incomplete" was requested and the scan is partial, else 0.
 * A site problem outranks incompleteness because it is a real observation.
 */
export function exitCodeFor(result: ScanResult, failOn: readonly FailOn[]): number {
  if (result.status === 'failed') return EXIT.executionFailure;
  const failures = result.findings.filter((f) => f.status === 'fail');
  if (failOn.includes('error') && failures.some((f) => f.severity === 'error')) return EXIT.findingsFailed;
  if (failOn.includes('warning') && failures.some((f) => f.severity === 'error' || f.severity === 'warning')) return EXIT.findingsFailed;
  if (failOn.includes('incomplete') && result.status === 'partial') return EXIT.incomplete;
  return EXIT.ok;
}
