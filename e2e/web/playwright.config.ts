import { defineConfig, devices } from "@playwright/test";
import { checkoutId, checkoutPrefix } from "./checkout.mjs";

/**
 * Browser e2e: Mastodon's web UI against the built Worker in workerd
 * (`wrangler dev`, serve.mjs), with the built UI (`packages/worker/dist/client`).
 * Run with `pnpm e2e:web`, which migrates the database (database.mjs) and
 * builds with e2e/web.wrangler.jsonc first.
 */
export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.ts",
  // The scenarios share one server and database; run them one at a time.
  workers: 1,
  fullyParallel: false,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  retries: 0,
  reporter: [["list"]],
  outputDir: "../../.cache/e2e-web/results",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: "http://localhost:8793",
    // Stable UI strings for the selectors.
    locale: "en-US",
    viewport: { width: 1280, height: 900 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    launchOptions: { args: ["--no-proxy-server"] },
  },
  webServer: [
    {
      command: "node e2e/web/serve.mjs",
      cwd: "../..",
      // This checkout's servers only (checkout.mjs): with another checkout's
      // e2e on these ports, this run fails to start rather than use them.
      url: `http://localhost:8793${checkoutPrefix}/healthz`,
      // The built Worker answers in about 1 s (Void's dev server, which bundled
      // the Worker on start, took 14 to 86 s). The budget is for serve.mjs
      // migrating a database itself, about a minute, when `playwright test`
      // runs without database.mjs first.
      timeout: 120_000,
      reuseExistingServer: false,
      stdout: "ignore",
      stderr: "pipe",
    },
    {
      // The stand-in remote server the remote-account scenario looks up.
      command: "node e2e/web/remote-server.mjs",
      cwd: "../..",
      url: `http://127.0.0.1:8794/health?checkout=${checkoutId}`,
      reuseExistingServer: false,
    },
  ],
});
