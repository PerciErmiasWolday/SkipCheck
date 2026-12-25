import { chromium, type Browser } from 'playwright';
import { createServer } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { scan } from '../../src/core/scanner.js';
import { ConfigError } from '../../src/utils/errors.js';
import { resolveConfig } from '../../src/utils/validation.js';
import { startFixtureServer } from './fixture-server.js';

let server: Awaited<ReturnType<typeof startFixtureServer>>;
beforeAll(async () => {
  server = await startFixtureServer();
});
afterAll(() => server.close());

/** Launch dependency that remembers the browser so tests can check it was closed. */
function trackingLauncher() {
  const launched: Browser[] = [];
  return {
    launched,
    launch: async () => {
      const browser = await chromium.launch();
      launched.push(browser);
      return browser;
    },
  };
}

async function unusedPort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const port = (s.address() as { port: number }).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

describe('scanner engine', () => {
  it('keeps baseline and assisted paths in isolated browser contexts', async () => {
    const r = await scan(resolveConfig({ url: `${server.baseUrl}/isolation-check.html` }));
    expect(r.assisted.status).toBe('activated');
    expect(r.findings.map((f) => f.code)).toContain('SKIP_LINK_NAVIGATION_SUCCESS');
  });

  it('closes the browser after a successful scan', async () => {
    const t = trackingLauncher();
    await scan(resolveConfig({ url: `${server.baseUrl}/01-working-skip-link.html` }), { launch: t.launch });
    expect(t.launched).toHaveLength(1);
    expect(t.launched[0]!.isConnected()).toBe(false);
  });

  it('returns a failed result (not a throw) when the page cannot load, and still closes the browser', async () => {
    const t = trackingLauncher();
    const r = await scan(resolveConfig({ url: `http://127.0.0.1:${await unusedPort()}/` }), { launch: t.launch });
    expect(r.status).toBe('failed');
    expect(r.errors[0]?.stage).toBe('load');
    expect(r.findings).toEqual([]);
    expect(r.metrics).toBeNull();
    expect(t.launched[0]!.isConnected()).toBe(false);
  });

  it('rejects syntactically invalid selectors with a ConfigError and closes the browser', async () => {
    const t = trackingLauncher();
    const config = resolveConfig({ url: `${server.baseUrl}/01-working-skip-link.html`, mainSelector: 'main[' });
    await expect(scan(config, { launch: t.launch })).rejects.toBeInstanceOf(ConfigError);
    expect(t.launched[0]!.isConnected()).toBe(false);
  });

  it('honours a user-provided main selector', async () => {
    const r = await scan(resolveConfig({ url: `${server.baseUrl}/01-working-skip-link.html`, mainSelector: '#first-content-link' }));
    expect(r.mainContent).toMatchObject({ status: 'detected', strategy: 'user_selector' });
  });

  it('produces JSON-serialisable output that round-trips', async () => {
    const r = await scan(resolveConfig({ url: `${server.baseUrl}/04-visible-on-focus.html` }));
    expect(JSON.parse(JSON.stringify(r))).toEqual(r);
    expect(r.schemaVersion).toBe('1.0');
  });
});
