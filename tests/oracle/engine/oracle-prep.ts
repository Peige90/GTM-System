// One PY pass for `pnpm parity:mutations` (engine mutants): builds a synthetic
// workbook, a few inbox files, the PY state dumps and the B′ ChangeSets of each
// run, all in `dir`, with the unmutated code. engine-mutant-worker.ts replays the
// TS engine (mutated copy) against them. Synthetic data only.
import { readFileSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { generateDataset } from "../../../scripts/lib/synthetic/dataset";
import { syntheticWorkbookBuffer } from "../../../scripts/lib/synthetic/workbook";
import { PY_ALIASES, aliasIndex, mapHeaders } from "../../../src/domain/aliases";
import { ACCOUNT_FIELD_OF, PROSPECT_FIELD_OF } from "../../../src/domain/engine/db";
import { type ReaderCell, readTableRows } from "../../../src/domain/reader";
import { runOracle } from "../python";
import { type InitialDump, snapshotFromDump } from "./dump";
import { derivedRows, emailOnlyFile, mainFile } from "./inbox";

export const PREP_TODAY = "2026-12-24";
export const PREP_MDATE = "2026-12-23";
export type PrepRun = { name: string; file?: string; fileName?: string };

const typedCell = (c: ReaderCell | undefined) =>
  c === null || c === undefined ? { t: "none" } : typeof c === "string" ? { t: "str", v: c } : typeof c === "number" ? { t: Number.isInteger(c) ? "int" : "float", v: c } : typeof c === "boolean" ? { t: "bool", v: c } : { t: "datetime", v: c.toISOString().slice(0, 19) };

export async function prepareEngineOracle(dir: string): Promise<void> {
  const expected = JSON.parse(readFileSync(path.join(import.meta.dirname, "../synthetic/expected-counts.json"), "utf8")) as { seed: number; today: string };
  const workbook = path.join(dir, "synthetic.xlsx");
  writeFileSync(workbook, await syntheticWorkbookBuffer(generateDataset({ seed: expected.seed, today: expected.today })));
  const initialFile = path.join(dir, "initial.json");
  runOracle(["--mode=load-state", `--workbook=${workbook}`, `--today=${PREP_TODAY}`, `--out=${initialFile}`]);
  const initial = (JSON.parse(readFileSync(initialFile, "utf8")) as { initial: InitialDump }).initial;
  const rows = derivedRows(initial, 20261224, "a");
  const files = [mainFile("derived_main.tsv", rows), emailOnlyFile("derived_email_only.tsv", rows)];
  const fixtures = path.join(import.meta.dirname, "../synthetic/inbox");
  for (const f of readdirSync(fixtures).sort()) files.push({ name: f, bytes: readFileSync(path.join(fixtures, f)) });
  const runs: PrepRun[] = [{ name: "finalize" }];
  for (const f of files) {
    const p = path.join(dir, f.name);
    writeFileSync(p, f.bytes);
    const t = new Date(2026, 11, 23, 12);
    utimesSync(p, t, t);
    runs.push({ name: f.name, file: p, fileName: f.name });
  }
  writeFileSync(path.join(dir, "runs.json"), JSON.stringify(runs));
  runOracle(["--mode=state", `--workbook=${workbook}`, `--runs=${path.join(dir, "runs.json")}`, `--today=${PREP_TODAY}`, `--out=${path.join(dir, "final.json")}`]);
  const built = snapshotFromDump(initial);
  const fieldMap = { account: [...ACCOUNT_FIELD_OF], prospect: [...PROSPECT_FIELD_OF] };
  const idx = aliasIndex(PY_ALIASES);
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i]!;
    let tables = null;
    if (run.file) {
      const read = await readTableRows(readFileSync(run.file), run.fileName!);
      tables = read.map((t) => ({ sheet: t.sheet, headers: t.headers, mapping: [...mapHeaders(t.headers, idx)], body: t.body.map((r) => r.map(typedCell)) }));
    }
    const inFile = path.join(dir, `cs-in-${i}.json`);
    writeFileSync(inFile, JSON.stringify({ snapshot: built.snapshot, fieldMap, merges: built.merges, today: PREP_TODAY, mdate: PREP_MDATE, fileName: run.fileName ?? null, tables }));
    runOracle(["--mode=changeset", `--in=${inFile}`, `--out=${path.join(dir, `cs-py-${i}.json`)}`]);
  }
}
