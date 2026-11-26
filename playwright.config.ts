import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  outputDir: "data/processed/stage04-playwright",
  workers: 1,
  reporter: "list",
  globalSetup: "./tests/e2e/server.mjs",
  use: {
    channel: process.env.PLAYWRIGHT_CHANNEL || "chrome",
    viewport: { width: 1440, height: 900 },
    trace: "off",
  },
});
