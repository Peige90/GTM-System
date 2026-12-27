// The production backup that runs before a production write (PLAN M7.4
// "script tự backup trước", G6): tools/backup/backup.ts --target production as a
// child process, with prod.env handed over explicitly (no other variable leaks
// through). Used by db:migrate:prod and migrate-excel --target production.
import { spawn } from "node:child_process";
import path from "node:path";
import { tool } from "../../tools/backup/lib";
import { childEnvFor, type ProdEnv } from "./prod-env";

const REPO = path.resolve(import.meta.dirname, "../..");

export function productionBackup(env: ProdEnv): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", path.join(REPO, "tools/backup/backup.ts"), "--target", "production"], {
      cwd: REPO,
      env: childEnvFor(env),
      stdio: ["ignore", "inherit", "inherit"],
    });
    child.on("error", reject);
    child.on("close", (code) => resolve(code ?? 1));
  });
}

export type BackupDeps = {
  /** Finds pg_dump (tools/backup/lib.ts `tool`); throws with the install hint when missing. */
  findPgDump?: () => string;
  runBackup: () => Promise<number>;
};

/**
 * migrate-excel --target production: refuse before anything is written unless
 * the backup tooling exists and the backup itself exits 0.
 */
export async function backupBeforeLoad(deps: BackupDeps): Promise<void> {
  try {
    (deps.findPgDump ?? (() => tool("pg_dump")))();
  } catch (err) {
    throw new Error(`Refusing to load production without a backup first: ${err instanceof Error ? err.message : "pg_dump not found"} Nothing was loaded.`);
  }
  const code = await deps.runBackup();
  if (code !== 0) throw new Error(`Refusing to load production: the backup failed (exit ${code}). Nothing was loaded.`);
}
