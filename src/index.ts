/** Public programmatic API. The CLI is a thin layer over these exports. */
export { scan, type ScanDependencies } from './core/scanner.js';
export { resolveConfig, validateUrl, DEFAULTS, LIMITS } from './utils/validation.js';
export { ConfigError, BrowserLaunchError } from './utils/errors.js';
export { formatTerminalReport } from './reporters/terminal.js';
export { formatJsonReport } from './reporters/json.js';
export { exitCodeFor, EXIT } from './cli/exit-codes.js';
export { SCHEMA_VERSION, TOOL_VERSION } from './version.js';
export type * from './core/types.js';
