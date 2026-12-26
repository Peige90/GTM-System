// P-2 engine parity (PLAN §5, M3a; build plan G2):
//   pnpm parity:synthetic   synthetic 6-sheet workbook + synthetic inbox files (CI)
//   pnpm parity:real        ~/gtm-oracle-real/GTM_Prospect_Database.xlsx (Mac only; fails, never skips)
// For each run (review answers + finalize only; each inbox file) the vendored PY
// engine runs in state mode (run_engine.py --mode=state) and in B′ mode
// (--mode=changeset, same Snapshot and rows as the TS engine); the TS engine runs
// on the Snapshot equivalent to PY's loaded DB. Compared: the state after
// finalize (compare-state.ts) and the two ChangeSets (compare-changeset.ts), both
// Deviation-Register-aware; both ChangeSets are validated with Zod and against
// changeset.schema.json (Python checker). D12 is proved by a second TS run with
// the app's alias table. Output: counts, classes, character-class signatures,
// lengths and row ordinals only (scripts/lib/diagnostics.ts). Real-data dumps
// live in ~/gtm-oracle-real/tmp/<run> (mode 700) and are deleted at the end.
// Options: --accept-new-source (real: workbook SHA differs from PLAN §1),
// --show-row <n> (real: writes that row's mismatching values to
// ~/GTM-evidence/show-row-<n>.txt, mode 600, for the user to open),
// --dump <file> (synthetic only: raw mismatch values, mode 600).
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { charClasses, count, createDiagnostics, firstDiff, label, row } from "../../scripts/lib/diagnostics";
import { defaultEvidenceDir } from "../../scripts/lib/evidence";
import { generateDataset } from "../../scripts/lib/synthetic/dataset";
import { syntheticWorkbookBuffer } from "../../scripts/lib/synthetic/workbook";
import { PY_ALIASES, aliasIndex, mapHeaders } from "../../src/domain/aliases";
import { ChangeSet } from "../../src/domain/changeset";
import { ACCOUNT_FIELD_OF, type MergeDb, PROSPECT_FIELD_OF } from "../../src/domain/engine/db";
import { type EngineTable, pyInboxLabel, runEngine } from "../../src/domain/engine/index";
import { todate } from "../../src/domain/normalize";
import { type ReaderCell, readTableRows } from "../../src/domain/reader";
import { TEXT_MAX } from "../../src/domain/timeline";
import { compareChangeSets } from "./engine/compare-changeset";
import { type Mismatch, compareState } from "./engine/compare-state";
import { type FinalRun, type InitialDump, snapshotFromDump } from "./engine/dump";
import { type InboxFile, derivedRows, emailOnlyFile, mainFile, reimportFile, twoSheetFile } from "./engine/inbox";
import { type OracleMeta, assertOracleVersion, runOracle as runOracleRaw } from "./python";

const PINNED_WORKBOOK_SHA = "5c05d226a100875ab27b10a5d508c919384ab2c134cf7884949b8aaa9651e598";
const PINNED_PY_SHA = "c77d8675a11a1e00f68bb31ef41b99e08d8694c0b325fe7bef5434447e388cde";
const TODAY = "2026-12-24";
const MDATE = "2026-12-23";
const SCHEMA = path.join(import.meta.dirname, "../../src/domain/changeset.schema.json");
const PY_IDX = aliasIndex(PY_ALIASES);

type Args = { real: boolean; acceptNew: boolean; showRow: number | null; dump: string | null };
function parseArgs(argv: string[]): Args {
  const at = (f: string) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : undefined);
  const real = argv.includes("--real");
  if (!real && !argv.includes("--synthetic")) throw new Error("pass --synthetic or --real");
  const showRow = at("--show-row") ? Number(at("--show-row")) : null;
  if (showRow !== null && (!real || !Number.isInteger(showRow) || showRow < 2)) throw new Error("--show-row needs --real and a row number >= 2");
  const dump = at("--dump") ?? null;
  if (dump && real) throw new Error("--dump is for synthetic data only");
  return { real, acceptNew: argv.includes("--accept-new-source"), showRow, dump };
}

const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const typedCell = (c: ReaderCell | undefined) =>
  c === null || c === undefined ? { t: "none" } : typeof c === "string" ? { t: "str", v: c } : typeof c === "boolean" ? { t: "bool", v: c } : typeof c === "number" ? (Number.isInteger(c) ? { t: "int", v: c } : { t: "float", v: c }) : { t: "datetime", v: c.toISOString().slice(0, 19) };

/** Local noon of `date`: Python's date.fromtimestamp(mtime) gives that date in any zone within ±11 h. */
function setMtime(file: string, date: string) {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const t = new Date(y, m - 1, d, 12, 0, 0);
  utimesSync(file, t, t);
}

/** A synthetic string with the same Unicode-category runs (minimal repro seed; never real text). */
export function synthFromClasses(sig: string): string {
  const sample: Record<string, string> = { Lu: "A", Ll: "a", Lt: "ǅ", Lm: "ʰ", Lo: "あ", Mn: "\u0301", Mc: "\u0903", Me: "\u20dd", Nd: "1", Nl: "Ⅰ", No: "½", Pc: "_", Pd: "-", Ps: "(", Pe: ")", Pi: "«", Pf: "»", Po: ".", Sm: "+", Sc: "$", Sk: "^", So: "©", Zs: " ", Zl: "\u2028", Zp: "\u2029", Cc: "\t", Cf: "\u200b", Co: "\ue000", Cn: "?" };
  if (sig === "empty") return "";
  return sig
    .split(" ")
    .map((run) => {
      const m = /^([A-Z][a-z])(\d+)$/.exec(run);
      return m ? (sample[m[1]!] ?? "?").repeat(Math.min(Number(m[2]), 40)) : "";
    })
    .join("")
    .normalize("NFC");
}

let showStderr = false;
const runOracle = (a: string[]) => runOracleRaw(a, { showStderr });

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  showStderr = !args.real;
  const d = createDiagnostics({ evidenceName: args.real ? "parity-real" : undefined });
  assertOracleVersion(JSON.parse(runOracle(["--mode=meta"])) as OracleMeta);
  const pySha = sha256(readFileSync(path.join(import.meta.dirname, "vendor/gtm_merge.py")));
  if (pySha !== PINNED_PY_SHA) throw Object.assign(new Error("vendored PY differs from the PLAN §1 pin"), { code: "SOURCE_MISMATCH" });

  // GTM_ORACLE_REAL_DIR: only the PII canary (tests/oracle/canary-parity-real.ts) points it at a marker fixture.
  const realRoot = process.env.GTM_ORACLE_REAL_DIR || path.join(homedir(), "gtm-oracle-real");
  let tmp: string;
  if (args.real) {
    const base = path.join(realRoot, "tmp");
    mkdirSync(base, { recursive: true, mode: 0o700 });
    chmodSync(base, 0o700);
    tmp = mkdtempSync(path.join(base, "run-"));
    chmodSync(tmp, 0o700);
  } else tmp = mkdtempSync(path.join(tmpdir(), "gtm-parity-engine-"));
  const started = Date.now();
  let failed = 0;
  try {
    // ---- workbook
    let workbook: string;
    if (args.real) {
      workbook = path.join(realRoot, "GTM_Prospect_Database.xlsx");
      if (!existsSync(workbook)) throw Object.assign(new Error("real workbook missing"), { code: "SOURCE_MISSING" });
      const sha = sha256(readFileSync(workbook));
      if (sha !== PINNED_WORKBOOK_SHA && !args.acceptNew) throw Object.assign(new Error("workbook differs from the PLAN §1 pin"), { code: "SOURCE_MISMATCH" });
      d.line("source_sha", { workbook: label(sha === PINNED_WORKBOOK_SHA ? "match" : "accepted_new"), py: label("match") });
    } else {
      const expected = JSON.parse(readFileSync(path.join(import.meta.dirname, "synthetic/expected-counts.json"), "utf8")) as { seed: number; today: string };
      workbook = path.join(tmp, "synthetic.xlsx");
      writeFileSync(workbook, await syntheticWorkbookBuffer(generateDataset({ seed: expected.seed, today: expected.today })));
    }

    // ---- PY load → Snapshot
    const initialFile = path.join(tmp, "initial.json");
    runOracle(["--mode=load-state", `--workbook=${workbook}`, `--today=${TODAY}`, `--out=${initialFile}`]);
    const initial = (JSON.parse(readFileSync(initialFile, "utf8")) as { initial: InitialDump }).initial;
    const built = snapshotFromDump(initial);
    d.line("snapshot", {
      accounts: count(built.snapshot.accounts.length),
      prospects: count(built.snapshot.prospects.length),
      reviews: count(built.snapshot.reviews.length),
      conflicts: count(built.snapshot.conflicts.length),
      aliases: count(built.snapshot.accountAliases.length),
      reviewYes: count(built.merges.length),
      extraAccountCols: count(initial.extraAccountCols.length),
      extraProspectCols: count(initial.extraProspectCols.length),
    });
    d.line("snapshot_flags", Object.fromEntries(Object.entries(built.counts).map(([k, v]) => [k, count(v)])));
    let overText = 0;
    for (const a of built.snapshot.accounts) for (const v of Object.values(a.fields)) if (typeof v === "string" && v.length > TEXT_MAX) overText++;
    for (const p of built.snapshot.prospects) for (const v of Object.values(p.fields)) if (typeof v === "string" && v.length > TEXT_MAX) overText++;

    // ---- inbox files
    const inboxDir = path.join(tmp, "inbox");
    mkdirSync(inboxDir, { mode: 0o700 });
    const files: InboxFile[] = [];
    const fixtures = path.join(import.meta.dirname, "synthetic/inbox");
    for (const f of readdirSync(fixtures).sort()) files.push({ name: f, bytes: readFileSync(path.join(fixtures, f)) });
    const rows = derivedRows(initial, 20261224, "a");
    files.push(mainFile("derived_main.tsv", rows));
    files.push(mainFile("derived_second_claude.tsv", derivedRows(initial, 7, "b")));
    files.push(emailOnlyFile("derived_email_only.tsv", rows));
    files.push(await twoSheetFile("derived_two_sheets.xlsx", rows.slice(0, 40)));
    if (args.real && existsSync(path.join(realRoot, "Inbox"))) {
      const real = readdirSync(path.join(realRoot, "Inbox")).filter((f) => !f.startsWith(".") && /\.(xlsx|xlsm|csv|tsv)$/i.test(f)).sort();
      real.forEach((f, i) => files.push({ name: `real_inbox_${i + 1}${path.extname(f).toLowerCase()}`, bytes: readFileSync(path.join(realRoot, "Inbox", f)) }));
      d.line("real_inbox", { files: count(real.length) });
    }
    files.push(reimportFile("reimport_all.tsv", initial));
    const runs: { name: string; file?: string; fileName?: string; similarAll?: boolean }[] = [{ name: "review_answers_finalize" }, { name: "similar_all", similarAll: true }];
    for (const f of files) {
      const p = path.join(inboxDir, f.name);
      writeFileSync(p, f.bytes, { mode: 0o600 });
      setMtime(p, MDATE);
      runs.push({ name: f.name, file: p, fileName: f.name });
    }
    const runsFile = path.join(tmp, "runs.json");
    writeFileSync(runsFile, JSON.stringify(runs), { mode: 0o600 });
    const finalFile = path.join(tmp, "final.json");
    runOracle(["--mode=state", `--workbook=${workbook}`, `--runs=${runsFile}`, `--today=${TODAY}`, `--out=${finalFile}`]);
    const finals = (JSON.parse(readFileSync(finalFile, "utf8")) as { runs: FinalRun[] }).runs;

    const fieldMap = { account: [...ACCOUNT_FIELD_OF], prospect: [...PROSPECT_FIELD_OF] };
    const all: { run: string; m: Mismatch }[] = [];
    const devTotal = { D1: 0, D5: 0, D8: 0, D16: 0, D12: 0, D18: 0, D19: 0, D1_changeset: 0, D5D8_changeset: 0, D16_changeset: 0 };
    const compared = { runs: 0, accounts: 0, prospects: 0, reviews: 0, rows: 0, candidateCalls: 0, merges: 0 };
    let finalizeMs = 0;
    const csFiles: string[] = [];
    for (let i = 0; i < runs.length; i++) {
      const run = runs[i]!;
      const py = finals[i]!;
      let tables: EngineTable[] | undefined;
      let appTables: EngineTable[] | undefined;
      let sourceLabel = "Inbox";
      if (run.file) {
        const read = await readTableRows(readFileSync(run.file), run.fileName!);
        tables = read.map((t) => ({ sheet: t.sheet, headers: t.headers, mapping: mapHeaders(t.headers, PY_IDX), body: t.body }));
        appTables = read.map((t) => ({ sheet: t.sheet, headers: t.headers, mapping: t.mapping, body: t.body }));
        sourceLabel = pyInboxLabel(run.fileName!, tables, MDATE);
      }
      // pyCompat: the comparison with PY runs without D18 / D19; the app run below proves them.
      const ts = runEngine({ snapshot: built.snapshot, sourceLabel, tables, merges: built.merges, keepCandidates: true, similarAll: run.similarAll, pyCompat: true });
      finalizeMs = Math.max(finalizeMs, ts.finalizeMs);
      // Canary only: force value mismatches so the printer's paths run over marker data (B-4).
      if (process.env.GTM_PARITY_CANARY_PERTURB === "1") {
        for (const a of [...ts.db.accounts.values()].slice(0, 5)) a.f.Company = `${a.f.Company ?? ""}~`;
        for (const p of ts.db.prospects.slice(0, 5)) p.f.Email = `${p.f.Email ?? ""}~`;
      }
      const zod = ChangeSet.safeParse(ts.changeSet);
      if (!zod.success) all.push({ run: run.name, m: { cls: "changeset.ts_zod_invalid", ordinal: null, isNew: false, py: "", ts: zod.error.issues[0]?.path.join(".") ?? "" } });
      const st = compareState(built, initial, py, ts.db, ts.changeSet);
      for (const m of st.mismatches) all.push({ run: run.name, m });
      devTotal.D1 += st.deviations.D1;
      devTotal.D5 += st.deviations.D5;
      devTotal.D8 += st.deviations.D8;
      devTotal.D16 += st.deviations.D16;
      compared.runs++;
      for (const k of Object.keys(st.compared) as (keyof typeof st.compared)[]) compared[k] += st.compared[k];
      // B′: the vendored PY engine on the same Snapshot and rows → ChangeSet
      const inFile = path.join(tmp, `cs-in-${i}.json`);
      const outFile = path.join(tmp, `cs-py-${i}.json`);
      const tsFile = path.join(tmp, `cs-ts-${i}.json`);
      writeFileSync(
        inFile,
        JSON.stringify({
          snapshot: built.snapshot,
          fieldMap,
          merges: built.merges,
          today: TODAY,
          mdate: MDATE,
          fileName: run.fileName ?? null,
          tables: tables ? tables.map((t) => ({ sheet: t.sheet, headers: t.headers, mapping: [...t.mapping], body: t.body.map((r) => r.map(typedCell)) })) : null,
        }),
        { mode: 0o600 },
      );
      runOracle(["--mode=changeset", `--in=${inFile}`, `--out=${outFile}`]);
      writeFileSync(tsFile, JSON.stringify(ts.changeSet), { mode: 0o600 });
      csFiles.push(outFile, tsFile);
      const pyCs = JSON.parse(readFileSync(outFile, "utf8")) as ChangeSet;
      const pyZod = ChangeSet.safeParse(pyCs);
      if (!pyZod.success) all.push({ run: run.name, m: { cls: "changeset.py_zod_invalid", ordinal: null, isNew: false, py: pyZod.error.issues[0]?.path.join(".") ?? "", ts: "" } });
      const cc = compareChangeSets(ts.changeSet, pyCs, ts.db, st.reviewDeviationKeys);
      for (const m of cc.mismatches) all.push({ run: run.name, m });
      devTotal.D1_changeset += cc.deviations.D1;
      devTotal.D5D8_changeset += cc.deviations.D5D8;
      devTotal.D16_changeset += cc.deviations.D16;
      // D12: the app maps Last touch; the run differs from the PY-mapped one only in Notes and Last touch
      if (appTables && tables && appTables.some((t, k) => [...t.mapping.values()].length !== [...tables![k]!.mapping.values()].length)) {
        const app = runEngine({ snapshot: built.snapshot, sourceLabel, tables: appTables, merges: built.merges, pyCompat: true });
        const fileDates = new Set<string>();
        for (const tb of appTables) for (const [ci, f] of tb.mapping) if (f === "last_touch") for (const r of tb.body) { const d = todate(r[ci] ?? null); if (d) fileDates.add(d); }
        const r = checkD12(ts.db, app.db, fileDates);
        devTotal.D12 += r.records;
        for (const m of r.mismatches) all.push({ run: run.name, m });
      }
      // D18 / D19: the same run with the app's rules differs only by the kept notes (D18) and vice-president seniority (D19).
      {
        const appRun = runEngine({ snapshot: built.snapshot, sourceLabel, tables, merges: built.merges, similarAll: run.similarAll });
        const r = checkD18D19(ts.db, appRun.db);
        devTotal.D18 += r.d18;
        devTotal.D19 += r.d19;
        for (const m of r.mismatches) all.push({ run: run.name, m });
      }
      for (const a of ts.db.accounts.values()) for (const v of Object.values(a.f)) if (typeof v === "string" && v.length > TEXT_MAX) overText++;
      for (const p of ts.db.prospects) for (const v of Object.values(p.f)) if (typeof v === "string" && v.length > TEXT_MAX) overText++;
      const csTs = ts.changeSet;
      d.line("run", {
        run: label(`r${i}`),
        name: label(/^[a-z][a-z0-9_.:-]{0,63}$/.test(run.name) ? run.name : `run${i}`),
        rows: count(py.report.rows ?? 0),
        accountsNew: count(py.report.acc_new ?? 0),
        accountsMatched: count(py.report.acc_match ?? 0),
        prospectsNew: count(py.report.pro_new ?? 0),
        prospectsMatched: count(py.report.pro_match ?? 0),
        skipped: count(py.report.skipped ?? 0),
        reviews: count(py.reviews.length),
        merges: count(py.merges.length),
        similarCalls: count(py.candidates.length),
        similarPairs: count(py.candidates.reduce((s, c) => s + c.list.length, 0)),
        accountUpdates: count(csTs.accounts.update.filter((u) => Object.keys(u.set).length).length),
        prospectUpdates: count(csTs.prospects.update.filter((u) => Object.keys(u.set).length).length),
        keyUpdates: count(csTs.accounts.update.filter((u) => u.key).length + csTs.prospects.update.filter((u) => u.key).length),
        conflicts: count(csTs.events.filter((e) => e.type === "field_conflict").length),
        mismatches: count(st.mismatches.length + cc.mismatches.length),
      });
    }
    // schema check of every ChangeSet (both engines) with the Python validator
    const schema = runOracleAllowFail(["--mode=schema-check", `--schema=${SCHEMA}`, `--in=${csFiles.join(",")}`]);
    const schemaBad = schema.filter((x) => x.errors.length).length;
    if (schemaBad) all.push({ run: "schema", m: { cls: "changeset.schema_invalid", ordinal: null, isNew: false, py: String(schemaBad), ts: "" } });
    d.line("schema_check", { changesets: count(schema.length), invalid: count(schemaBad) });

    // ---- report
    const byClass = new Map<string, Mismatch[]>();
    for (const { m } of all) byClass.set(m.cls, [...(byClass.get(m.cls) ?? []), m]);
    const repros: { cls: string; signature: string; length: number; synthetic: string }[] = [];
    for (const [cls, list] of [...byClass].sort()) {
      d.line("mismatch_class", { cls: label(cls.slice(0, 64)), n: count(list.length) });
      for (const m of list.slice(0, 3)) {
        d.line("mismatch", {
          cls: label(cls.slice(0, 64)),
          at: m.ordinal !== null && m.ordinal >= 1 ? row(m.ordinal) : label("n_a"),
          recordNew: label(m.isNew ? "yes" : "no"),
          py: charClasses(m.py),
          ts: charClasses(m.ts),
          pyLen: count([...m.py].length),
          tsLen: count([...m.ts].length),
          pos: firstDiff(m.py, m.ts),
        });
      }
      const sig = charClasses(list[0]!.py).text;
      repros.push({ cls, signature: sig, length: [...list[0]!.py].length, synthetic: synthFromClasses(sig) });
    }
    failed = all.length;
    d.line("deviations", Object.fromEntries(Object.entries(devTotal).map(([k, v]) => [k, count(v)])));
    d.line("compared", Object.fromEntries(Object.entries(compared).map(([k, v]) => [k, count(v)])));
    d.line("text_max", { cellsOverTextMax: count(overText) });
    d.line("finalize", { maxMs: count(Math.round(finalizeMs)) });
    d.line("parity_engine", { mode: label(args.real ? "real" : "synthetic"), runs: count(runs.length), mismatches: count(all.length), classes: count(byClass.size), seconds: count(Math.round((Date.now() - started) / 1000)) });

    if (args.real && repros.length) {
      const file = path.join(defaultEvidenceDir(), `G2-repro-${Date.now()}.json`);
      mkdirSync(defaultEvidenceDir(), { recursive: true, mode: 0o700 });
      writeFileSync(file, JSON.stringify(repros.map(({ cls, signature, length, synthetic }) => ({ cls, signature, length, synthetic })), null, 2), { mode: 0o600 });
      d.line("repro_written", { classes: count(repros.length) });
    }
    if (args.showRow !== null) {
      const hits = all.filter(({ m }) => m.ordinal === args.showRow);
      const file = path.join(defaultEvidenceDir(), `show-row-${args.showRow}.txt`);
      mkdirSync(defaultEvidenceDir(), { recursive: true, mode: 0o700 });
      writeFileSync(file, hits.map(({ run, m }) => `[${run}] ${m.cls}\n  PY: ${m.py}\n  TS: ${m.ts}`).join("\n") + "\n", { mode: 0o600 });
      d.line("show_row_written", { entries: count(hits.length) });
    }
    if (args.dump) writeFileSync(args.dump, JSON.stringify(all, null, 1), { mode: 0o600 });
  } finally {
    const n = countFiles(tmp);
    rmSync(tmp, { recursive: true, force: true });
    d.line("tmp_deleted", { files: count(n), gone: label(existsSync(tmp) ? "no" : "yes") });
    if (args.real) d.saveEvidence();
  }
  return failed === 0 ? 0 : 1;
}

function countFiles(dir: string): number {
  if (!existsSync(dir)) return 0;
  let n = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) n += e.isDirectory() ? countFiles(path.join(dir, e.name)) : 1;
  return n;
}

function runOracleAllowFail(args: string[]): { file: string; errors: string[] }[] {
  try {
    return runOracle(args).trim().split("\n").filter((x) => x).map((l) => JSON.parse(l) as { file: string; errors: string[] });
  } catch {
    return [{ file: "schema", errors: ["schema-check failed"] }];
  }
}

/** D12 proof: the app-mapped run equals the PY-mapped run except Notes (no "Last touch: …" text) and Last touch, which only moves up to a date of the file (max rule, never an overwrite). */
/** D18 / D19 (user decisions 26/12): `py` ran with pyCompat, `app` with the app's rules, on the same input. */
export function checkD18D19(py: MergeDb, app: MergeDb): { d18: number; d19: number; mismatches: Mismatch[] } {
  const mismatches: Mismatch[] = [];
  const add = (cls: string, a: string, b: string) => mismatches.push({ cls, ordinal: null, isNew: false, py: a, ts: b });
  const pyAcc = new Map([...py.accounts.values()].map((a) => [a.ref, a]));
  const kept = new Map<number, string[]>();
  for (const n of app.d18Notes) kept.set(n.acc, [...(kept.get(n.acc) ?? []), n.line]);
  let d18 = 0;
  if (pyAcc.size !== app.accounts.size) add("d18d19.account_count", String(pyAcc.size), String(app.accounts.size));
  for (const a of app.accounts.values()) {
    const p = pyAcc.get(a.ref);
    if (!p) {
      add("d18d19.account_missing", "", a.ref);
      continue;
    }
    for (const col of Object.keys(a.f)) {
      const x = p.f[col] ?? null;
      const y = a.f[col] ?? null;
      if (x === y) continue;
      const lines = kept.get(a.id) ?? [];
      const expected = lines.reduce((acc, l) => (acc.includes(l) ? acc : `${acc}\n${l}`.trim()), x ?? "");
      if (col === "Notes" && lines.length && y === expected) d18 += lines.length;
      else add(`d18d19.account_${col === "Notes" ? "notes" : "other"}`, x ?? "", y ?? "");
    }
  }
  const pyPro = new Map(py.prospects.map((p) => [p.ref, p]));
  let d19 = 0;
  if (pyPro.size !== app.prospects.length) add("d18d19.prospect_count", String(pyPro.size), String(app.prospects.length));
  for (const p of app.prospects) {
    const q = pyPro.get(p.ref);
    if (!q) {
      add("d18d19.prospect_missing", "", p.ref);
      continue;
    }
    for (const col of Object.keys(p.f)) {
      if ((q.f[col] ?? null) === (p.f[col] ?? null)) continue;
      if (col === "Seniority" && q.f[col] === "C-level / Founder" && p.f[col] === "VP / Director / Head" && /vice[\s-]*president/iu.test(p.f.Title ?? "")) d19++;
      else add(`d18d19.prospect_${col === "Seniority" ? "seniority" : "other"}`, q.f[col] ?? "", p.f[col] ?? "");
    }
  }
  return { d18, d19, mismatches };
}

function checkD12(pyMapped: MergeDb, appMapped: MergeDb, fileDates: ReadonlySet<string>): { records: number; mismatches: Mismatch[] } {
  const mm: Mismatch[] = [];
  let records = 0;
  const strip = (t: string | null) =>
    (t ?? "")
      .split("\n")
      .map((line) => line.replace(/(\] |; )Last touch: [^;]*/g, (_m, p: string) => (p === "] " ? "] " : "")).replace(/\] ; /, "] "))
      .filter((line) => !/^\[[^\]]*\]\s*$/.test(line))
      .join("\n");
  const cmp = (kind: string, a: { f: Record<string, string | null> }, b: { f: Record<string, string | null> }) => {
    let touched = false;
    for (const col of Object.keys(a.f)) {
      const x = a.f[col] ?? "";
      const y = b.f[col] ?? "";
      if (x === y) continue;
      if (col === "Last touch") {
        const before = todate(x || null);
        const after = todate(y || null);
        if (after && fileDates.has(after) && (!before || after > before)) touched = true;
        else mm.push({ cls: `d12.${kind}_last_touch_not_max`, ordinal: null, isNew: false, py: x, ts: y });
      }
      else if (col === "Notes" && strip(x) === strip(y)) touched = true;
      else mm.push({ cls: `d12.${kind}_other_field`, ordinal: null, isNew: false, py: x, ts: y });
    }
    if (touched) records++;
  };
  const appAcc = [...appMapped.accounts.values()];
  [...pyMapped.accounts.values()].forEach((a, i) => (appAcc[i] ? cmp("account", a, appAcc[i]!) : mm.push({ cls: "d12.account_count", ordinal: null, isNew: false, py: "", ts: "" })));
  pyMapped.prospects.forEach((p, i) => (appMapped.prospects[i] ? cmp("prospect", p, appMapped.prospects[i]!) : mm.push({ cls: "d12.prospect_count", ordinal: null, isNew: false, py: "", ts: "" })));
  return { records, mismatches: mm };
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    createDiagnostics().error("parity_engine_failed", e);
    // Synthetic data only: the stack helps fixing the harness. Never for --real.
    if (process.argv.includes("--synthetic") && e instanceof Error) console.error(e.stack);
    process.exit(1);
  },
);
