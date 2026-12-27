// Every import entry point runs with the explicit Vercel maxDuration of
// src/server/import-limits.ts (Hobby: 300 s, docs updated 2026-12-16).
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { EXPORT_MAX_DURATION_S, IMPORT_ENGINE_BUDGET_MS, IMPORT_MAX_DURATION_S } from "@/server/import-limits";

const root = path.resolve(import.meta.dirname, "../..");
const literal = (file: string) => /export const maxDuration = (\d+);/.exec(readFileSync(file, "utf8"))?.[1];

function pages(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? pages(path.join(dir, e.name)) : /^(page|route)\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : []));
}

describe("import function duration", () => {
  it("the upload route and every import page export maxDuration = IMPORT_MAX_DURATION_S", () => {
    expect(IMPORT_MAX_DURATION_S).toBe(300);
    expect(IMPORT_ENGINE_BUDGET_MS).toBe(150_000);
    const files = [path.join(root, "src/app/api/import/upload/route.ts"), ...pages(path.join(root, "src/app/(app)/import"))];
    for (const f of files) expect(literal(f), path.relative(root, f)).toBe(String(IMPORT_MAX_DURATION_S));
  });

  it("the export route and page export maxDuration = EXPORT_MAX_DURATION_S (G5)", () => {
    expect(EXPORT_MAX_DURATION_S).toBe(300);
    for (const f of [path.join(root, "src/app/api/export/route.ts"), ...pages(path.join(root, "src/app/(app)/export"))]) expect(literal(f), path.relative(root, f)).toBe(String(EXPORT_MAX_DURATION_S));
  });
});
