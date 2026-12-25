import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    // Browser scans are real and sequential; give them room without relying on timing.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
