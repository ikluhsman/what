import { defineConfig } from 'vitest/config'

// Unit, API and speech tests. Browser tests are in tests/e2e and run with Playwright.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/{unit,api,speech}/**/*.test.ts'],
    testTimeout: 20_000,
    hookTimeout: 40_000
  }
})
