import { defineConfig } from "@playwright/test";

// Another checkout may already hold 3118. The fixture server reads the same variable.
const origin = `http://127.0.0.1:${process.env.RANKINGS_EDITION_FIXTURE_PORT ?? 3118}`;

export default defineConfig({
  outputDir: "../test-results/rankings-edition",
  testDir: ".", testMatch: /rankings-(edition|filters)\.spec\.ts/, timeout: 60_000, workers: 1, retries: 0,
  expect: { timeout: 15_000 }, reporter: "list",
  use: { baseURL: origin, screenshot: "only-on-failure", trace: "retain-on-failure" },
  webServer: { command: "node fixtures/rankings-edition/server.mjs", url: origin, reuseExistingServer: false, timeout: 60_000 },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
});
