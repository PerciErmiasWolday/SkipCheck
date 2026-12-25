import type { ScanResult } from '../core/types.js';

/**
 * The JSON report is the ScanResult itself, versioned by `schemaVersion`.
 * Every unavailable metric carries a reason instead of a fabricated number.
 */
export function formatJsonReport(result: ScanResult): string {
  return `${JSON.stringify(result, null, 2)}\n`;
}
