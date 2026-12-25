/** Exercises the compiled CLI (npm test builds first) as a user would run it. */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ScanResult } from '../../src/core/types.js';
import { startFixtureServer } from './fixture-server.js';

const CLI = fileURLToPath(new URL('../../dist/cli/index.js', import.meta.url));

function runCli(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile('node', [CLI, ...args], { timeout: 60_000 }, (error, stdout, stderr) => {
      const code = error && typeof error.code === 'number' ? error.code : error ? -1 : 0;
      resolve({ code, stdout, stderr });
    });
  });
}

let server: Awaited<ReturnType<typeof startFixtureServer>>;
let tmp: string;
beforeAll(async () => {
  if (!existsSync(CLI)) throw new Error('dist/ is missing: run "npm run build" (npm test does this automatically)');
  server = await startFixtureServer();
  tmp = await mkdtemp(join(tmpdir(), 'skipcheck-'));
});
afterAll(async () => {
  await server.close();
  await rm(tmp, { recursive: true, force: true });
});

describe('skipcheck CLI', () => {
  it('prints help with exit code 0', async () => {
    const r = await runCli(['--help']);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/Usage:\s+skipcheck scan <url>/);
  });

  it('exits 2 for invalid input', async () => {
    expect((await runCli(['scan', 'ftp://example.com'])).code).toBe(2);
    expect((await runCli(['scan', 'https://example.com', '--max-tabs', 'lots'])).code).toBe(2);
    expect((await runCli(['scan', 'https://example.com', '--fail-on', 'sometimes'])).code).toBe(2);
    expect((await runCli(['frobnicate'])).code).toBe(2);
  });

  it('prints a readable terminal report and exits 0 for a working skip link under --fail-on error', async () => {
    const r = await runCli(['scan', `${server.baseUrl}/01-working-skip-link.html`, '--fail-on', 'error']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('PASS    SKIP_LINK_NAVIGATION_SUCCESS');
    expect(r.stdout).toMatch(/Keystrokes saved\s+7/);
    expect(r.stdout).toContain('does not determine WCAG conformance');
  });

  it('exits 1 when a configured failure is observed, and writes valid JSON to --output', async () => {
    const out = join(tmp, 'nested', 'report.json');
    const r = await runCli(['scan', `${server.baseUrl}/02-missing-target.html`, '--format', 'json', '--output', out, '--fail-on', 'error']);
    expect(r.code).toBe(1);
    const report = JSON.parse(await readFile(out, 'utf8')) as ScanResult;
    expect(report.schemaVersion).toBe('1.0');
    expect(report.findings.map((f) => f.code)).toContain('SKIP_LINK_TARGET_MISSING');
  });

  it('exits 4 for an incomplete scan only when requested', async () => {
    const url = `${server.baseUrl}/06-long-navigation.html`;
    expect((await runCli(['scan', url, '--max-tabs', '5', '--fail-on', 'incomplete'])).code).toBe(4);
    expect((await runCli(['scan', url, '--max-tabs', '5'])).code).toBe(0);
  });
});
