import { defineConfig } from '@playwright/test'

// Browser tests. Each test starts its own copy of the built app with an empty
// database and a stand-in speech service (see tests/e2e/fixtures.ts), so no
// GPU, model or real microphone is needed.
export default defineConfig({
  testDir: 'tests/e2e',
  outputDir: 'test-results',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  reporter: [['list']],
  use: {
    browserName: 'chromium',
    // Chromium's built-in fake microphone: a real audio stream, no hardware, no permission prompt.
    launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
    trace: 'retain-on-failure'
  }
})
