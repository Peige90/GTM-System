// Appends the grants block (scripts/db/grants.ts) to every migration in
// drizzle/ that does not end with it yet. Run by `pnpm db:generate` right
// after `drizzle-kit generate`; safe to run again. The block re-applies every
// privilege on every table, so the newest migration's version governs. Never edit an applied
// migration: drizzle records a hash of each file when it is applied.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { GRANTS_MARKER_PREFIX, GRANTS_SQL } from "./grants";

const dir = path.resolve(import.meta.dirname, "../../drizzle");
let changed = 0;
for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
  const full = path.join(dir, file);
  const sql = readFileSync(full, "utf8");
  // Any version: an applied migration keeps the block it was generated with.
  if (sql.includes(GRANTS_MARKER_PREFIX)) continue;
  writeFileSync(full, `${sql.trimEnd()}\n--> statement-breakpoint\n${GRANTS_SQL}`);
  changed++;
  console.log(`grants appended: ${file}`);
}
console.log(changed ? `${changed} migration(s) updated.` : "All migrations already end with the grants block.");
