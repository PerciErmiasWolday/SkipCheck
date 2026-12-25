/**
 * Error classes map one-to-one onto CLI exit codes, so a CI job can tell
 * "the site has a problem" apart from "the test environment is broken".
 */
export class ConfigError extends Error {
  override readonly name = 'ConfigError';
  constructor(readonly issues: string[]) {
    super(`Invalid configuration:\n  - ${issues.join('\n  - ')}`);
  }
}

export class BrowserLaunchError extends Error {
  override readonly name = 'BrowserLaunchError';
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
  }
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message.split('\n')[0] ?? error.message;
  return String(error);
}
