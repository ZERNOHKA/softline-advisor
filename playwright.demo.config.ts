import { defineConfig } from "@playwright/test";

const baseURL = "http://127.0.0.1:4317";
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;

export default defineConfig({
  testDir: "./tests/demo",
  outputDir: "data/processed/demo-playwright",
  workers: 1,
  reporter: "list",
  webServer: {
    command: "npm run demo:serve",
    env: { PORT: "4317" },
    url: baseURL + "/api/health",
    reuseExistingServer: false,
  },
  use: {
    baseURL,
    launchOptions: executablePath ? { executablePath } : {},
    screenshot: "only-on-failure",
  },
});
