import { describe, expect, it } from 'vitest';
import { ConfigError } from '../../src/utils/errors.js';
import { parseViewport, resolveConfig, validateUrl } from '../../src/utils/validation.js';

describe('validateUrl', () => {
  it.each(['https://example.com', 'http://localhost:3000/path?q=1', 'http://127.0.0.1:8080'])('accepts %s', (url) => {
    expect(validateUrl(url).ok).toBe(true);
  });

  it.each([
    ['ftp://example.com', /Unsupported protocol/],
    ['file:///etc/passwd', /Unsupported protocol/],
    ['javascript:alert(1)', /Unsupported protocol/],
    ['example.com', /not a valid absolute URL/],
    ['https://user:pass@example.com', /credentials/],
  ])('rejects %s', (url, message) => {
    const result = validateUrl(url);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issue).toMatch(message);
  });
});

describe('resolveConfig', () => {
  it('fills defaults', () => {
    const config = resolveConfig({ url: 'https://example.com' });
    expect(config).toMatchObject({ maxTabs: 100, browser: 'chromium', headless: true, viewport: { width: 1280, height: 800 } });
    expect(config.mainSelector).toBeUndefined();
  });

  it('reports every problem at once', () => {
    try {
      resolveConfig({ url: 'nope', maxTabs: 0, timeoutMs: 1.5, mainSelector: '  ', browser: 'webkit' });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as ConfigError).issues).toHaveLength(5);
    }
  });

  it('enforces bounds on maxTabs', () => {
    expect(() => resolveConfig({ url: 'https://a.test', maxTabs: 1001 })).toThrow(/maxTabs/);
    expect(resolveConfig({ url: 'https://a.test', maxTabs: 1000 }).maxTabs).toBe(1000);
  });
});

describe('parseViewport', () => {
  it('parses WxH', () => expect(parseViewport('1024x768')).toEqual({ width: 1024, height: 768 }));
  it('rejects garbage', () => expect(parseViewport('1024 by 768')).toBeNull());
});
