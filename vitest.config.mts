import path from "node:path";
import { defineConfig } from "vitest/config";

const alias = {
  "@": path.resolve(import.meta.dirname, "src"),
  // `server-only` throws outside the react-server condition; tests are server code.
  "server-only": path.resolve(import.meta.dirname, "tests/support/server-only.ts"),
};

export default defineConfig({
  resolve: { alias },
  test: {
    projects: [
      {
        resolve: { alias },
        test: {
          name: "unit",
          include: ["tests/unit/**/*.test.ts"],
          environment: "node",
        },
      },
      {
        resolve: { alias },
        test: {
          name: "integration",
          include: ["tests/integration/**/*.test.ts"],
          environment: "node",
          globalSetup: ["tests/integration/global-setup.ts"],
          testTimeout: 30_000,
          hookTimeout: 120_000,
          // One embedded Postgres; files share it, so run them one at a time.
          fileParallelism: false,
        },
      },
      {
        // P-11 restore drill (scripts/lib/restore-drill.ts): real pg_dump / pg_restore against the
        // test Postgres. `pnpm test:drill`; fails with the install step when the tools are missing
        // (SETUP U6). CI runs it with the PGDG postgresql-client-17.
        resolve: { alias },
        test: {
          name: "drill",
          include: ["tests/drill/**/*.test.ts"],
          environment: "node",
          globalSetup: ["tests/integration/global-setup.ts"],
          testTimeout: 300_000,
          hookTimeout: 120_000,
          fileParallelism: false,
        },
      },
      {
        // macOS only (Keychain via /usr/bin/security, throwaway keychain files):
        // `pnpm test:macos` on the dev Mac; not run in CI (Linux).
        resolve: { alias },
        test: {
          name: "macos",
          include: ["tests/macos/**/*.test.ts"],
          environment: "node",
          globalSetup: ["tests/integration/global-setup.ts"],
          testTimeout: 60_000,
          hookTimeout: 120_000,
          fileParallelism: false,
        },
      },
    ],
  },
});
