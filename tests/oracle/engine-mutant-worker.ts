// Started by mutations.ts inside a temp copy of the port for an engine mutant:
// replays the TS engine on the cached PY runs (engine/oracle-prep.ts) and
// runs the engine unit tests and compares state and ChangeSet like
// parity:synthetic. Prints "killed parity|unit|parity+unit" or "survived".
// Usage: tsx tests/oracle/engine-mutant-worker.ts <oracle run dir>
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PY_ALIASES, aliasIndex, mapHeaders } from "../../src/domain/aliases";
import { ChangeSet } from "../../src/domain/changeset";
import { pyInboxLabel, runEngine } from "../../src/domain/engine/index";
import { readTableRows } from "../../src/domain/reader";
import { compareChangeSets } from "./engine/compare-changeset";
import { compareState } from "./engine/compare-state";
import { type FinalRun, type InitialDump, snapshotFromDump } from "./engine/dump";

const MDATE = "2026-12-23";

async function parity(dir: string): Promise<string | null> {
  const initial = (JSON.parse(readFileSync(path.join(dir, "initial.json"), "utf8")) as { initial: InitialDump }).initial;
  const finals = (JSON.parse(readFileSync(path.join(dir, "final.json"), "utf8")) as { runs: FinalRun[] }).runs;
  const runs = JSON.parse(readFileSync(path.join(dir, "runs.json"), "utf8")) as { name: string; file?: string; fileName?: string }[];
  const built = snapshotFromDump(initial);
  const idx = aliasIndex(PY_ALIASES);
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i]!;
    let tables;
    let label = "Inbox";
    if (run.file) {
      const read = await readTableRows(readFileSync(run.file), run.fileName!);
      tables = read.map((t) => ({ sheet: t.sheet, headers: t.headers, mapping: mapHeaders(t.headers, idx), body: t.body }));
      label = pyInboxLabel(run.fileName!, tables, MDATE);
    }
    let ts;
    try {
      ts = runEngine({ snapshot: built.snapshot, sourceLabel: label, tables, merges: built.merges, keepCandidates: true, pyCompat: true });
    } catch {
      return "throw";
    }
    if (!ChangeSet.safeParse(ts.changeSet).success) return "zod";
    const st = compareState(built, initial, finals[i]!, ts.db, ts.changeSet);
    if (st.mismatches.length) return `state:${st.mismatches[0]!.cls}`;
    const py = JSON.parse(readFileSync(path.join(dir, `cs-py-${i}.json`), "utf8")) as ChangeSet;
    const cc = compareChangeSets(ts.changeSet, py, ts.db, st.reviewDeviationKeys);
    if (cc.mismatches.length) return `changeset:${cc.mismatches[0]!.cls}`;
  }
  return null;
}

async function main() {
  const dir = process.argv[2]!;
  // Both checks run on every mutant, so the report can tell what parity alone and the unit tests alone see.
  const r = spawnSync(process.execPath, ["node_modules/vitest/vitest.mjs", "run", "--config", "vitest.mutant.mts", "--no-isolate", "tests/unit/domain/engine.test.ts", "tests/unit/domain/engine-deviations.test.ts"], {
    encoding: "utf8",
    stdio: ["ignore", "ignore", "ignore"],
  });
  const unit = r.status !== 0;
  const p = await parity(dir);
  process.stdout.write(unit || p ? `killed ${[p ? "parity" : "", unit ? "unit" : ""].filter((x) => x).join("+")}\n` : "survived\n");
}

void main();
