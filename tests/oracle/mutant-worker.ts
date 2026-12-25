// Started by mutations.ts inside a temp copy of the port: re-evaluates the
// stored cases and PY results against that copy and prints the first mismatch.
// Usage: tsx tests/oracle/mutant-worker.ts <oracle run dir> <mutated file or "">
// The py_* probes only reach normalize.ts, so other files skip them (they cost the most).
import { readFileSync } from "node:fs";
import path from "node:path";
import { evaluate } from "./compare";
import type { Case, Typed } from "./typed";

async function main() {
  const dir = process.argv[2]!;
  const probes = !process.argv[3] || process.argv[3] === "normalize.ts";
  const cases = JSON.parse(readFileSync(path.join(dir, "cases.json"), "utf8")) as Case[];
  const { results } = JSON.parse(readFileSync(path.join(dir, "py-out.json"), "utf8")) as { results: Typed[] };
  for (let i = 0; i < cases.length; i++) {
    if (!probes && cases[i]!.fn.startsWith("py_")) continue;
    if ((await evaluate(cases[i]!, results[i]!)).status === "mismatch") {
      process.stdout.write(`killed ${cases[i]!.fn}\n`);
      return;
    }
  }
  process.stdout.write("survived\n");
}

void main();
