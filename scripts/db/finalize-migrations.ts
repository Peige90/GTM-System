// Appends the grants block (scripts/db/grants.ts) to every migration in
// drizzle/ that does not end with it yet. Run by `pnpm db:generate` right
// after `drizzle-kit generate`; safe to run again. Never edit an applied
// migration: drizzle records a hash of each file when it is applied.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { GRANTS_MARKER, GRANTS_SQL } from "./grants";

const dir = path.resolve(import.meta.dirname, "../../drizzle");
let changed = 0;
for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
  const full = path.join(dir, file);
  const sql = readFileSync(full, "utf8");
  if (sql.includes(GRANTS_MARKER)) continue;
  writeFileSync(full, `${sql.trimEnd()}\n--> statement-breakpoint\n${GRANTS_SQL}`);
  changed++;
  console.log(`grants appended: ${file}`);
}
console.log(changed ? `${changed} migration(s) updated.` : "All migrations already end with the grants block.");
