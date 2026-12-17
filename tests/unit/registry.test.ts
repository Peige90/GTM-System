import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { GRANTS_MARKER, GRANTS_MARKER_PREFIX, GRANTS_SQL } from "../../scripts/db/grants";
import { createAuth } from "@/server/auth/config";
import {
  ACTIONS,
  DISABLED_AUTH_PATHS,
  ENABLED_AUTH_PATHS,
  PAGES,
  PARAMETERISED_AUTH_PATHS,
  PLANNED,
  ROUTES,
  type Access,
} from "@/server/auth/registry";
import * as schema from "@/server/db/schema";

const root = path.resolve(import.meta.dirname, "../..");
const appDir = path.join(root, "src/app");

function files(dir: string, name: RegExp): string[] {
  return (readdirSync(dir, { recursive: true }) as string[]).filter((f) => name.test(path.basename(f)));
}

function routeOf(file: string): string {
  const segments = path
    .dirname(file)
    .split(path.sep)
    .filter((s) => s !== "." && !/^\(.*\)$/.test(s));
  return "/" + segments.join("/");
}

/** `<module>#<export>` of every export in src/server/actions (wrap.ts excluded). */
function actionExports(): { id: string; rest: string }[] {
  const dir = path.join(root, "src/server/actions");
  const found: { id: string; rest: string }[] = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts") && f !== "wrap.ts")) {
    const src = readFileSync(path.join(dir, file), "utf8");
    const mod = file.replace(/\.ts$/, "");
    for (const m of src.matchAll(/^export\s+(?:const|async function|function)\s+(\w+)(.*)$/gm)) found.push({ id: `${mod}#${m[1]}`, rest: m[2]! });
  }
  return found;
}

describe("entry-point registry (P-4)", () => {
  it("lists every page in src/app", () => {
    const pages = files(appDir, /^page\.tsx$/).map(routeOf).sort();
    expect(pages).toEqual(Object.keys(PAGES).sort());
  });

  it("PLANNED entries are not in the main maps, and move there as soon as their file or export exists", () => {
    const pages = new Set(files(appDir, /^page\.tsx$/).map(routeOf));
    const routes = new Set(files(path.join(appDir, "api"), /^route\.ts$/).map((f) => "/api" + routeOf(f)));
    const actions = new Set(actionExports().map((a) => a.id));
    const both = [
      ...Object.keys(PLANNED.pages).filter((k) => k in PAGES),
      ...Object.keys(PLANNED.routes).filter((k) => k in ROUTES),
      ...Object.keys(PLANNED.actions).filter((k) => k in ACTIONS),
    ];
    expect(both, "in PLANNED and in a main map").toEqual([]);
    const landed = [
      ...Object.keys(PLANNED.pages).filter((k) => pages.has(k)),
      ...Object.keys(PLANNED.routes).filter((k) => routes.has(k)),
      ...Object.keys(PLANNED.actions).filter((k) => actions.has(k)),
    ];
    expect(landed, "exists now: move from PLANNED to PAGES/ROUTES/ACTIONS").toEqual([]);
  });

  it("every non-public page calls a guard", () => {
    for (const file of files(appDir, /^page\.tsx$/)) {
      const access = PAGES[routeOf(file) as keyof typeof PAGES] as Access;
      const src = readFileSync(path.join(appDir, file), "utf8");
      if (access === "public") {
        expect(src, file).not.toMatch(/requireUser|requireAdmin/);
        continue;
      }
      const guard = access === "admin" ? /await requireAdmin\(\)/ : /await requireUser\(/;
      expect(src, file).toMatch(guard);
    }
  });

  it("lists every route handler", () => {
    const routes = files(path.join(appDir, "api"), /^route\.ts$/).map((f) => "/api" + routeOf(f)).sort();
    expect(routes).toEqual(Object.keys(ROUTES).sort());
  });

  it("every route handler checks access on its first line of work", () => {
    for (const file of files(path.join(appDir, "api"), /^route\.ts$/)) {
      const route = "/api" + routeOf(file);
      const access = ROUTES[route as keyof typeof ROUTES] as Access;
      const src = readFileSync(path.join(appDir, "api", file), "utf8");
      if (access === "cron") expect(src, route).toMatch(/if \(!isCronAuthorized\(request\.headers\.get\("authorization"\), process\.env\.CRON_SECRET\)\)/);
      else if (access !== "public") expect(src, route).toMatch(/routeGuard\(/);
    }
  });

  it("every Server Action is listed and wrapped by userAction()/adminAction()", () => {
    const dir = path.join(root, "src/server/actions");
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts") && f !== "wrap.ts")) {
      const src = readFileSync(path.join(dir, file), "utf8");
      expect(src.startsWith('"use server";'), file).toBe(true);
    }
    const found = actionExports();
    for (const a of found) expect(a.rest, a.id).toMatch(/=\s*(userAction|adminAction)\(/);
    expect(found.map((a) => a.id).sort()).toEqual(Object.keys(ACTIONS).sort());
  });

  it("every Better Auth path is either enabled, disabled or parameterised (rejected by hook)", () => {
    const auth = createAuth(drizzle(new Pool({ connectionString: "postgres://nobody@localhost:1/none" }), { schema }), {
      baseURL: "http://localhost:3000",
      secret: "unit-test-secret-unit-test-secret-0123456789",
    });
    const paths = Object.values(auth.api as Record<string, { path?: string }>)
      .map((e) => e.path)
      .filter((p): p is string => !!p);
    const known = new Set<string>([...ENABLED_AUTH_PATHS, ...DISABLED_AUTH_PATHS, ...PARAMETERISED_AUTH_PATHS]);
    expect(paths.filter((p) => !known.has(p))).toEqual([]);
    expect(ENABLED_AUTH_PATHS.filter((p) => (DISABLED_AUTH_PATHS as readonly string[]).includes(p))).toEqual([]);
    expect(DISABLED_AUTH_PATHS.filter((p) => p.startsWith("/admin/")).length).toBeGreaterThan(10);
  });
});

describe("migrations", () => {
  it("every migration ends with one grants block, and the newest with the current version", () => {
    const dir = path.join(root, "drizzle");
    const sqlFiles = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
    expect(sqlFiles.length).toBeGreaterThan(0);
    for (const f of sqlFiles) {
      const sql = readFileSync(path.join(dir, f), "utf8");
      // Applied migrations keep the version they were generated with (never edit them).
      expect(sql.split(GRANTS_MARKER_PREFIX).length, f).toBe(2);
      expect(sql.trimEnd().endsWith("$gtm_grants$;"), f).toBe(true);
    }
    // The block re-grants every table, so the newest migration's version is what production ends up with.
    const newest = readFileSync(path.join(dir, sqlFiles.at(-1)!), "utf8");
    expect(newest.trimEnd().endsWith(GRANTS_SQL.trimEnd())).toBe(true);
    expect(newest.split(GRANTS_MARKER).length).toBe(2);
  });

  it("the first migration creates the gtm schema and revokes PUBLIC", () => {
    const sql = readFileSync(path.join(root, "drizzle/0000_init.sql"), "utf8");
    expect(sql).toMatch(/CREATE SCHEMA "gtm"/);
    expect(sql).toMatch(/REVOKE ALL ON SCHEMA "gtm" FROM PUBLIC/);
    expect(sql).toMatch(/ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC/);
    expect(sql).not.toMatch(/environment\s*=\s*'/);
  });
});
