import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { GRANTS_MARKER, GRANTS_MARKER_PREFIX, GRANTS_SQL } from "../../scripts/db/grants";
import { ESLint } from "eslint";
import { createAuth } from "@/server/auth/config";
import {
  ACTIONS,
  DISABLED_AUTH_PATHS,
  ENABLED_AUTH_PATHS,
  GOOGLE_AUTH_PATHS,
  PAGES,
  PARAMETERISED_AUTH_PATHS,
  PLANNED,
  ROUTES,
  type Access,
} from "@/server/auth/registry";
import * as schema from "@/server/db/schema";
import { discoverActions, findUseServer, findUseServerIn, sourceFiles } from "../support/server-entry";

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

const actionsDir = path.join(root, "src/server/actions");
/** `<module>#<export>` of every export of every module under src/server/actions (wrap.ts excluded), found by importing it. */
const actionIds = () => discoverActions(actionsDir, ["wrap"]);

/** Every source file of an action module, with its export lines (to check the wrapper). */
function actionSources(): { file: string; src: string }[] {
  return sourceFiles(actionsDir)
    .filter((f) => path.basename(f) !== "wrap.ts")
    .map((file) => ({ file, src: readFileSync(file, "utf8") }));
}

describe("entry-point registry (P-4)", () => {
  it("lists every page in src/app", () => {
    const pages = files(appDir, /^page\.tsx$/).map(routeOf).sort();
    expect(pages).toEqual(Object.keys(PAGES).sort());
  });

  it("PLANNED entries are not in the main maps, and move there as soon as their file or export exists", async () => {
    const pages = new Set(files(appDir, /^page\.tsx$/).map(routeOf));
    const routes = new Set(files(path.join(appDir, "api"), /^route\.ts$/).map((f) => "/api" + routeOf(f)));
    const actions = new Set(await actionIds());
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
      else if (access === "backup-key") expect(src, route).toMatch(/^\s*return handleBackupAccess\(request, backupAccessDeps\(process\.env\.BACKUP_ACCESS_KEY\)\);$/m);
      else if (access !== "public") expect(src, route).toMatch(/routeGuard\(/);
    }
  });

  it("every Server Action is listed and wrapped by userAction()/adminAction()", async () => {
    for (const { file, src } of actionSources()) {
      expect(src.startsWith('"use server";'), file).toBe(true);
      // One directive, at the top: no inline Server Action inside an action module either.
      expect(findUseServer(src, file), file).toEqual([{ offset: 0, head: true }]);
      for (const m of src.matchAll(/^export\s+(?:const|async function|function)\s+(\w+)(.*)$/gm)) expect(m[2], `${file}#${m[1]}`).toMatch(/=\s*(userAction|adminAction)\(/);
      // Exports the line check above cannot see (default, re-exports, `export { x }`) are refused.
      expect(src, file).not.toMatch(/^export\s+(default|\{|\*|let|var|class)/m);
    }
    // Discovery imports every module (recursively), so every runtime export is listed, default included.
    expect(await actionIds()).toEqual(Object.keys(ACTIONS).sort());
  });

  it("no \"use server\" directive anywhere in src outside the head of an action module (decoded, every JS/TS file type)", () => {
    const stray: string[] = [];
    const actionsPrefix = path.join("src", "server", "actions") + path.sep;
    for (const file of sourceFiles(path.join(root, "src"))) {
      const rel = path.relative(root, file);
      const hits = findUseServerIn(file);
      const isAction = rel.startsWith(actionsPrefix) && path.basename(rel) !== "wrap.ts";
      const ok = isAction ? hits.length === 1 && hits[0]!.head : hits.length === 0;
      if (!ok) stray.push(`${rel}: ${JSON.stringify(hits)}`);
    }
    expect(stray).toEqual([]);
  });

  it("the checks above catch each bypass (fixtures under tests/fixtures/use-server, never in src)", async () => {
    const fixtures = path.join(root, "tests/fixtures/use-server");
    const fx = (f: string) => path.join(fixtures, f);
    // Discovery finds exports the old regex missed.
    expect(await discoverActions(path.join(fixtures, "actions-dir"))).toEqual(["sneaky#default", "sneaky#renamed"]);
    // Every file type is scanned.
    expect(sourceFiles(fixtures).map((f) => path.basename(f))).toContain("actions.jsx");
    // The scanner decodes the literal: quotes, unicode and hex escapes, module-level and inline.
    const expected: Record<string, boolean> = {
      "module-level.ts": true,
      "escaped-unicode.ts": true,
      "escaped-hex.ts": true,
      "actions.jsx": true,
      "inline-arrow.ts": false,
      "inline-function-expression.ts": false,
      "inline-method.ts": false,
      "escaped-inline.ts": false,
    };
    for (const [f, head] of Object.entries(expected)) expect(findUseServerIn(fx(f)), f).toEqual([{ offset: expect.any(Number), head }]);
    // Next.js 16's own compiler (SWC server-actions transform) turns each module-level fixture into a Server Action:
    // these are real bypasses, not look-alikes.
    const swc = await import("next/dist/build/swc/index.js");
    await swc.loadBindings();
    for (const f of ["module-level.ts", "escaped-unicode.ts", "escaped-hex.ts", "actions.jsx"]) {
      const out = await swc.transform(readFileSync(fx(f), "utf8"), {
        filename: fx(f),
        jsc: { parser: f.endsWith(".jsx") ? { syntax: "ecmascript", jsx: true } : { syntax: "typescript" }, experimental: { plugins: [] } },
        serverActions: { isReactServerLayer: true, isDevelopment: false, useCacheEnabled: false, hashSalt: "", cacheKinds: ["default"] },
      } as never);
      expect(out.code, f).toMatch(/registerServerReference/);
    }
    // ESLint refuses each fixture when it sits in src (outside or inside src/server/actions for the inline ones).
    const eslint = new ESLint({ cwd: root });
    const errors = async (fixture: string, as: string) => {
      const [r] = await eslint.lintText(readFileSync(fx(fixture), "utf8"), { filePath: path.join(root, as) });
      return r!.messages.filter((m) => m.ruleId === "no-restricted-syntax" || m.fatal).map((m) => m.message);
    };
    for (const f of ["module-level.ts", "escaped-unicode.ts", "escaped-hex.ts"]) {
      for (const as of ["src/server/services/zz-fixture.ts", "src/app/zz-fixture.mts", "src/app/zz-fixture.cts", "src/app/zz-fixture.mjs"]) {
        expect(await errors(f, as), `${f} as ${as}`).toEqual([expect.stringMatching(/src\/server\/actions/)]);
      }
      expect(await errors(f, "src/server/actions/zz-fixture.ts"), f).toEqual([]);
    }
    expect(await errors("actions.jsx", "src/app/zz-fixture.jsx")).toEqual([expect.stringMatching(/src\/server\/actions/)]);
    expect(await errors("actions.jsx", "src/app/zz-fixture.cjs")).toEqual([expect.stringMatching(/src\/server\/actions/)]);
    for (const f of ["inline-arrow.ts", "inline-function-expression.ts", "inline-method.ts", "escaped-inline.ts"]) {
      for (const as of ["src/server/services/zz-fixture.ts", "src/components/zz-fixture.tsx", "src/server/actions/zz-fixture.ts"]) {
        expect(await errors(f, as), `${f} as ${as}`).toEqual([expect.stringMatching(/Inline Server Actions/)]);
      }
    }
  }, 60_000);

  it("every Better Auth path is either enabled, disabled or parameterised (rejected by hook)", () => {
    const auth = createAuth(drizzle(new Pool({ connectionString: "postgres://nobody@localhost:1/none" }), { schema }), {
      baseURL: "http://localhost:3000",
      secret: "unit-test-secret-unit-test-secret-0123456789",
    });
    const paths = Object.values(auth.api as Record<string, { path?: string }>)
      .map((e) => e.path)
      .filter((p): p is string => !!p);
    const known = new Set<string>([...ENABLED_AUTH_PATHS, ...DISABLED_AUTH_PATHS, ...PARAMETERISED_AUTH_PATHS, ...GOOGLE_AUTH_PATHS]);
    expect(paths.filter((p) => !known.has(p))).toEqual([]);
    const lists = [ENABLED_AUTH_PATHS, DISABLED_AUTH_PATHS, PARAMETERISED_AUTH_PATHS, GOOGLE_AUTH_PATHS].map((l) => [...l] as string[]);
    expect(lists.flat().length, "a path is in two lists").toBe(new Set(lists.flat()).size);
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
