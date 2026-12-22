import { defineConfig } from '@playwright/test';

// Another checkout may already hold 3112. The fixture server reads the same variable.
const origin = `http://127.0.0.1:${process.env.GAME_GRID_FIXTURE_PORT ?? 3112}`;

export default defineConfig({
  outputDir: '../test-results/game-grid-previews',
  testDir: '.', testMatch: 'game-grid-previews.spec.ts', timeout: 60_000, workers: 1,
  expect: { timeout: 15_000 }, reporter: 'list',
  use: { baseURL: origin, screenshot: 'only-on-failure', trace: 'retain-on-failure' },
  webServer: { command: 'node fixtures/game-grid-previews/server.mjs', url: origin, reuseExistingServer: false, timeout: 60_000 },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
});
