// One resolver for pg_dump / pg_restore / psql (G6): GTM_<TOOL>, Homebrew libpq and postgresql@17, then
// Postgres.app in /Applications and ~/Applications (no sudo needed). Backup, restore, the P-11 drill,
// migrate-excel's backup step and setup:doctor all use it; the install hint names both options.
import { describe, expect, it } from "vitest";
import { checkPgDump } from "../../scripts/setup/checks";
import { PG_TOOLS_HINT, findPgTool, pgToolCandidates } from "../../tools/backup/lib";

const APP = "/Applications/Postgres.app/Contents/Versions/latest/bin";

describe("pgToolCandidates / findPgTool", () => {
  it("lists the override first, then Homebrew, then Postgres.app (system and user Applications)", () => {
    expect(pgToolCandidates("pg_dump", { GTM_PG_DUMP: "/ci/pg_dump" }, "/Users/u")).toEqual([
      "/ci/pg_dump",
      "/opt/homebrew/opt/libpq/bin/pg_dump",
      "/usr/local/opt/libpq/bin/pg_dump",
      "/opt/homebrew/opt/postgresql@17/bin/pg_dump",
      "/usr/local/opt/postgresql@17/bin/pg_dump",
      `${APP}/pg_dump`,
      "/Users/u/Applications/Postgres.app/Contents/Versions/latest/bin/pg_dump",
    ]);
    expect(pgToolCandidates("psql", {}, "")).not.toContain(undefined);
    expect(pgToolCandidates("pg_restore", {}, "/Users/u").every((p) => p.endsWith("/pg_restore"))).toBe(true);
  });

  it("finds Postgres.app when Homebrew has nothing, and ~/Applications when /Applications has nothing", () => {
    expect(findPgTool("pg_restore", { env: { HOME: "/Users/u" }, runs: (b) => b === `${APP}/pg_restore` })).toBe(`${APP}/pg_restore`);
    const user = "/Users/u/Applications/Postgres.app/Contents/Versions/latest/bin/pg_dump";
    expect(findPgTool("pg_dump", { env: { HOME: "/Users/u" }, runs: (b) => b === user })).toBe(user);
    expect(findPgTool("pg_dump", { env: { HOME: "/Users/u" }, runs: (b) => b.includes("homebrew") || b.includes("Postgres.app") })).toBe("/opt/homebrew/opt/libpq/bin/pg_dump");
    expect(findPgTool("pg_dump", { env: {}, runs: () => false })).toBeNull();
  });

  it("the install hints (tools and doctor) name Homebrew and Postgres.app", () => {
    expect(PG_TOOLS_HINT).toMatch(/brew install libpq postgresql@17/);
    expect(PG_TOOLS_HINT).toMatch(/Postgres\.app/);
    const todo = checkPgDump(null, 17);
    expect(todo.status).toBe("TODO");
    expect(todo.fix).toMatch(/brew install libpq postgresql@17/);
    expect(todo.fix).toMatch(/Postgres\.app/);
    expect(checkPgDump("pg_dump (PostgreSQL) 18.1", 17).status).toBe("PASS");
  });
});
