import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'jsdom',
    globals: true,
    // Run only frontend unit tests with Vitest. Backend tests use Node's
    // built-in test runner, and browser E2E tests use Playwright.
    include: [
      'src/**/*.test.ts',
      'src/**/*.test.tsx',
      'src/**/*.spec.ts',
      'src/**/*.spec.tsx',
    ],
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      'backend/**',
      'e2e/**',
    ],
  },
});
