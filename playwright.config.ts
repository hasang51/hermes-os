import { defineConfig, devices } from "@playwright/test";

const BRIDGE_PORT = 8788;
const APP_PORT = 3100;
const TOKEN = "e2e-token";

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 90_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: `http://127.0.0.1:${APP_PORT}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    viewport: { width: 1440, height: 900 },
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        // The sandbox pins a prebuilt Chromium; do not download another.
        launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM || "/opt/pw-browsers/chromium" },
      },
    },
  ],
  webServer: [
    {
      command: "npx tsx bridge/reference/server.ts",
      port: BRIDGE_PORT,
      reuseExistingServer: false,
      stdout: "pipe",
      env: {
        HERMES_BRIDGE_PORT: String(BRIDGE_PORT),
        HERMES_BRIDGE_TOKEN: TOKEN,
        HERMES_BRIDGE_DRIVER: "conformance",
        HERMES_ARTIFACT_DIR: "./data/e2e-artifacts",
      },
    },
    {
      command: `npx next start -p ${APP_PORT}`,
      port: APP_PORT,
      reuseExistingServer: false,
      stdout: "pipe",
      env: {
        HERMES_BRIDGE_URL: `http://127.0.0.1:${BRIDGE_PORT}`,
        HERMES_BRIDGE_TOKEN: TOKEN,
        HERMES_OS_DB: "./data/e2e.db",
      },
    },
  ],
});
