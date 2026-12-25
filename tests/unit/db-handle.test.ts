// H1 (review G-R): app and script code gets its Drizzle handle from
// src/server/db/safe-db.ts, never from drizzle() directly.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../..");
/** The migrator runs static SQL files (no values); the synthetic loader writes generated data only. */
const ALLOWED = ["src/server/db/safe-db.ts", "scripts/lib/migrate.ts", "scripts/lib/synthetic/load.ts"];

it("only safe-db.ts builds a Drizzle handle for app data", () => {
  const files = ["src", "scripts"].flatMap((d) =>
    (readdirSync(path.join(root, d), { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f)).map((f) => path.posix.join(d, f)),
  );
  const direct = files.filter((f) => /\bdrizzle\(/.test(readFileSync(path.join(root, f), "utf8")));
  expect(direct.sort()).toEqual([...ALLOWED].sort());
});
