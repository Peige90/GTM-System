// Discovery of Server Actions and "use server" directives (P-4 registry test,
// G4 security review S1): actions are found by importing every module under an
// actions directory (every export counts, default included), and every source
// file is parsed with the TypeScript compiler: any string-literal statement
// whose DECODED text is `use server` counts (escapes such as `use \u0073erver`
// or `use\x20server` become a directive for Next.js too), wherever it is.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

/** Every JavaScript / TypeScript source under `dir` (.js .jsx .ts .tsx and their .c / .m forms). */
export const SOURCE_FILE = /\.[cm]?[jt]sx?$/;

export function sourceFiles(dir: string): string[] {
  return (readdirSync(dir, { recursive: true }) as string[]).filter((f) => SOURCE_FILE.test(f)).map((f) => path.join(dir, f));
}

/** `<module path without extension>#<export>` of every export of every module under `dir` (`skip`: helper modules). */
export async function discoverActions(dir: string, skip: readonly string[] = []): Promise<string[]> {
  const out: string[] = [];
  for (const file of sourceFiles(dir)) {
    const rel = path.relative(dir, file).replace(SOURCE_FILE, "").split(path.sep).join("/");
    if (skip.includes(rel)) continue;
    const mod = (await import(file)) as Record<string, unknown>;
    for (const key of Object.keys(mod)) out.push(`${rel}#${key}`);
  }
  return out.sort();
}

export type UseServerHit = { offset: number; /** In the file's directive prologue (module level, before any other statement). */ head: boolean };

function scriptKind(file: string): ts.ScriptKind {
  if (/\.[cm]?tsx$/.test(file)) return ts.ScriptKind.TSX;
  if (/\.[cm]?ts$/.test(file)) return ts.ScriptKind.TS;
  if (/\.[cm]?jsx$/.test(file)) return ts.ScriptKind.JSX;
  return ts.ScriptKind.JS;
}

/** Every expression statement that is a string literal decoding to `use server`, anywhere in the file. */
export function findUseServer(src: string, file = "x.tsx"): UseServerHit[] {
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, scriptKind(file));
  const prologue = new Set<ts.Node>();
  for (const st of sf.statements) {
    if (ts.isExpressionStatement(st) && ts.isStringLiteral(st.expression)) prologue.add(st);
    else break;
  }
  const hits: UseServerHit[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isExpressionStatement(n) && (ts.isStringLiteral(n.expression) || ts.isNoSubstitutionTemplateLiteral(n.expression)) && n.expression.text === "use server") {
      hits.push({ offset: n.getStart(sf), head: prologue.has(n) });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return hits;
}

export const findUseServerIn = (file: string) => findUseServer(readFileSync(file, "utf8"), file);
