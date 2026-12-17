// E2E (PLAN §7 E2E): Playwright against a local production build
// (`next build && next start`) on a throwaway Postgres. Run with `pnpm test:e2e`
// (scripts/e2e/run.ts starts the database and the server, then this runner).
// Chromium only: the version pinned in package.json matches the cached browser.
import { defineConfig, devices } from "@playwright/test";

const baseURL = process.env.E2E_BASE_URL;
if (!baseURL) throw new Error("Run e2e through `pnpm test:e2e` (scripts/e2e/run.ts sets E2E_BASE_URL).");

export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: false,
  workers: 1,
  forbidOnly: true,
  retries: 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL,
    trace: "retain-on-failure",
    // Better Auth's IP rate limit needs a client IP (PLAN §7 E2E).
    extraHTTPHeaders: { "x-forwarded-for": "10.200.0.1" },
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
