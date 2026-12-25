#!/usr/bin/env node
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { scan } from '../core/scanner.js';
import type { BrowserName } from '../core/types.js';
import { formatJsonReport } from '../reporters/json.js';
import { formatTerminalReport } from '../reporters/terminal.js';
import { BrowserLaunchError, ConfigError, errorMessage } from '../utils/errors.js';
import { DEFAULTS, parseViewport, resolveConfig, type ScanConfigInput } from '../utils/validation.js';
import { TOOL_VERSION } from '../version.js';
import { EXIT, FAIL_ON_VALUES, exitCodeFor, type FailOn } from './exit-codes.js';

const HELP = `SkipCheck ${TOOL_VERSION} - behavioural keyboard navigation testing

Usage:
  skipcheck scan <url> [options]

Options:
  --max-tabs <n>              Tab presses allowed per navigation path (default ${DEFAULTS.maxTabs})
  --timeout <ms>              Total time budget for the scan (default ${DEFAULTS.timeoutMs})
  --browser <name>            Browser engine (default ${DEFAULTS.browser}; only chromium in this release)
  --headed                    Show the browser window
  --viewport <WxH>            Viewport size (default ${DEFAULTS.viewport.width}x${DEFAULTS.viewport.height})
  --main-selector <css>       CSS selector of the primary content region
  --skip-link-selector <css>  CSS selector of the skip link, if not auto-detected
  --format <terminal|json>    Report format (default terminal)
  --output <file>             Write the report to a file instead of stdout
  --fail-on <list>            Comma list of: error, warning, incomplete (default: none)
  --verbose                   Progress on stderr, full evidence and focus traces
  -h, --help                  Show this help
  -v, --version               Show version

Exit codes:
  0  scan finished, no configured failure condition
  1  a finding matching --fail-on was observed (accessibility problem)
  2  invalid input or configuration
  3  browser or execution failure (environment problem)
  4  scan incomplete and --fail-on includes "incomplete"

Examples:
  skipcheck scan https://example.com
  skipcheck scan http://localhost:3000 --headed --main-selector "#content"
  skipcheck scan https://example.com --format json --output reports/example.json --fail-on error
`;

function parseInteger(name: string, value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value)) throw new ConfigError([`--${name} must be a whole number (received "${value}")`]);
  return Number(value);
}

export async function main(argv: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        'max-tabs': { type: 'string' },
        timeout: { type: 'string' },
        browser: { type: 'string' },
        headed: { type: 'boolean', default: false },
        viewport: { type: 'string' },
        'main-selector': { type: 'string' },
        'skip-link-selector': { type: 'string' },
        format: { type: 'string', default: 'terminal' },
        output: { type: 'string' },
        'fail-on': { type: 'string' },
        verbose: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
        version: { type: 'boolean', short: 'v', default: false },
      },
    });
  } catch (error) {
    process.stderr.write(`${errorMessage(error)}\n\nRun "skipcheck --help" for usage.\n`);
    return EXIT.invalidInput;
  }
  const { values, positionals } = parsed;

  if (values.help) {
    process.stdout.write(HELP);
    return EXIT.ok;
  }
  if (values.version) {
    process.stdout.write(`${TOOL_VERSION}\n`);
    return EXIT.ok;
  }

  const [command, url, ...extra] = positionals;
  if (command !== 'scan' || url === undefined || extra.length > 0) {
    process.stderr.write(command && command !== 'scan' ? `Unknown command "${command}".\n\n${HELP}` : HELP);
    return EXIT.invalidInput;
  }

  const verbose = values.verbose;
  const log = verbose ? (m: string) => process.stderr.write(`[skipcheck] ${m}\n`) : undefined;

  try {
    const format = values.format;
    if (format !== 'terminal' && format !== 'json') throw new ConfigError([`--format must be "terminal" or "json" (received "${format}")`]);
    const failOn = (values['fail-on'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const badFailOn = failOn.filter((v) => !FAIL_ON_VALUES.includes(v as FailOn));
    if (badFailOn.length > 0) throw new ConfigError([`--fail-on accepts ${FAIL_ON_VALUES.join(', ')} (received "${badFailOn.join(', ')}")`]);

    const input: ScanConfigInput = { url, headless: !values.headed };
    const maxTabs = parseInteger('max-tabs', values['max-tabs']);
    const timeoutMs = parseInteger('timeout', values.timeout);
    if (maxTabs !== undefined) input.maxTabs = maxTabs;
    if (timeoutMs !== undefined) input.timeoutMs = timeoutMs;
    if (values.browser !== undefined) input.browser = values.browser as BrowserName;
    if (values['main-selector'] !== undefined) input.mainSelector = values['main-selector'];
    if (values['skip-link-selector'] !== undefined) input.skipLinkSelector = values['skip-link-selector'];
    if (values.viewport !== undefined) {
      const viewport = parseViewport(values.viewport);
      if (!viewport) throw new ConfigError([`--viewport must look like 1280x800 (received "${values.viewport}")`]);
      input.viewport = viewport;
    }
    const config = resolveConfig(input);

    const result = await scan(config, log ? { log } : {});
    const report = format === 'json' ? formatJsonReport(result) : `${formatTerminalReport(result, { verbose })}\n`;

    if (values.output) {
      const path = resolve(values.output);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, report, 'utf8');
      process.stderr.write(`Report written to ${path}\n`);
    } else {
      process.stdout.write(report);
    }
    if (result.status === 'failed') {
      process.stderr.write(`Scan failed: ${result.errors.map((e) => `[${e.stage}] ${e.message}`).join('; ')}\n`);
    }
    return exitCodeFor(result, failOn as FailOn[]);
  } catch (error) {
    if (error instanceof ConfigError) {
      process.stderr.write(`${error.message}\n`);
      return EXIT.invalidInput;
    }
    if (error instanceof BrowserLaunchError) {
      process.stderr.write(`${error.message}\n`);
      return EXIT.executionFailure;
    }
    process.stderr.write(`Unexpected error: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
    return EXIT.executionFailure;
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(`Fatal: ${String(error)}\n`);
    process.exitCode = EXIT.executionFailure;
  },
);
