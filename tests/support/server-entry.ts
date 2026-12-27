// Discovery of Server Actions and "use server" directives (P-4 registry test,
// G4 security review S1): actions are found by importing every module under an
// actions directory (every export counts, default included), and the source of
// every file is scanned for the directive string.
import { readdirSync } from "node:fs";
import path from "node:path";

export function sourceFiles(dir: string): string[] {
  return (readdirSync(dir, { recursive: true }) as string[]).filter((f) => /\.(ts|tsx|mts|js|mjs)$/.test(f)).map((f) => path.join(dir, f));
}

/** `<module path without extension>#<export>` of every export of every module under `dir` (`skip`: helper modules). */
export async function discoverActions(dir: string, skip: readonly string[] = []): Promise<string[]> {
  const out: string[] = [];
  for (const file of sourceFiles(dir)) {
    const rel = path.relative(dir, file).replace(/\.(ts|tsx)$/, "").split(path.sep).join("/");
    if (skip.includes(rel)) continue;
    const mod = (await import(file)) as Record<string, unknown>;
    for (const key of Object.keys(mod)) out.push(`${rel}#${key}`);
  }
  return out.sort();
}

/** Offsets of every "use server" / 'use server' string in a source text. */
export function findUseServer(src: string): number[] {
  return [...src.matchAll(/(["'])use server\1/g)].map((m) => m.index!);
}
