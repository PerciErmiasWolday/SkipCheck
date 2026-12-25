import { describe, expect, it } from 'vitest';
import { EXIT, exitCodeFor } from '../../src/cli/exit-codes.js';
import type { Finding, ScanResult } from '../../src/core/types.js';

function result(status: ScanResult['status'], findings: Partial<Finding>[] = []): ScanResult {
  return { status, findings: findings as Finding[] } as ScanResult;
}

describe('exitCodeFor', () => {
  it('returns 0 by default even with failures (fail-on not set)', () => {
    expect(exitCodeFor(result('completed', [{ status: 'fail', severity: 'error' }]), [])).toBe(EXIT.ok);
  });
  it('returns 1 for error failures with --fail-on error', () => {
    expect(exitCodeFor(result('completed', [{ status: 'fail', severity: 'error' }]), ['error'])).toBe(EXIT.findingsFailed);
  });
  it('ignores manual-review findings for --fail-on', () => {
    expect(exitCodeFor(result('completed', [{ status: 'manual_review', severity: 'warning' }]), ['warning'])).toBe(EXIT.ok);
  });
  it('returns 3 for a failed scan regardless of options', () => {
    expect(exitCodeFor(result('failed'), [])).toBe(EXIT.executionFailure);
  });
  it('returns 4 for partial scans only when requested', () => {
    expect(exitCodeFor(result('partial'), ['incomplete'])).toBe(EXIT.incomplete);
    expect(exitCodeFor(result('partial'), ['error'])).toBe(EXIT.ok);
  });
});
