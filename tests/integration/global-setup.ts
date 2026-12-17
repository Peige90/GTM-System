// Throwaway Postgres for integration tests (tests/support/test-db.ts):
// embedded-postgres locally; in CI an external Postgres whose app and backup
// connections go through PgBouncer in transaction mode (plan M0.7), so
// session-only features fail here.
import type { TestProject } from "vitest/node";
import { startTestDatabase } from "../support/test-db";

declare module "vitest" {
  export interface ProvidedContext {
    ownerUrl: string;
    appUrl: string;
    backupUrl: string;
  }
}

export default async function setup(project: TestProject) {
  const db = await startTestDatabase({ viaPooler: true });
  project.provide("ownerUrl", db.ownerUrl);
  project.provide("appUrl", db.appUrl);
  project.provide("backupUrl", db.backupUrl);
  return db.stop;
}
