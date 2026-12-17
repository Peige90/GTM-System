// Fake real-data pipeline for the PII canary (B-4). It does what parity:real and
// migrate-excel will do with customer rows — compare values, report diffs, log a
// summary, write evidence, survive an error that quotes data — but on a fixture
// whose cells contain marker strings. Clean mode must leak nothing; each --leak
// mode reproduces one classic mistake so the harness proves it would catch it.
//   tsx tests/support/canary-pipeline.ts <fixture.json> [--leak stdout|evidence|error|logger-free-text]
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { charClasses, count, createDiagnostics, firstDiff, hmac, label, row } from "../../scripts/lib/diagnostics";
import { defaultEvidenceDir } from "../../scripts/lib/evidence";
import { log } from "../../src/server/log";

type Fixture = { rows: Record<string, string>[]; hmacKey: string };

async function main() {
  const [fixtureFile, ...rest] = process.argv.slice(2);
  const leak = rest[0] === "--leak" ? rest[1] : undefined;
  const fx = JSON.parse(readFileSync(fixtureFile!, "utf8")) as Fixture;
  const diag = createDiagnostics({ evidenceName: "canary-pipeline" });

  // "Engine output": the same rows with some cells normalized differently.
  const ours: Record<string, string>[] = fx.rows.map((r) => ({ ...r, Company: r.Company!.toUpperCase(), Country: r.Country === "Vietnam" ? "Viet Nam" : r.Country! }));
  let diffs = 0;
  fx.rows.forEach((theirs, i) => {
    for (const field of ["Company", "Country", "Email"] as const) {
      const a = theirs[field] ?? "";
      const b = ours[i]![field] ?? "";
      if (a === b) continue;
      diffs++;
      diag.line("diff", {
        fn: label(field.toLowerCase()),
        at: row(i + 2),
        py: charClasses(a),
        ts: charClasses(b),
        len: count([...a].length),
        pos: firstDiff(a, b),
        key: hmac(a, fx.hmacKey),
      });
      if (leak === "stdout") console.log(`diff in ${field}: ${a} != ${b}`);
    }
  });

  log.info("parity_summary", { rows: fx.rows.length, diffs });
  if (leak === "logger-free-text") log.info("parity_first_row", { company: fx.rows[0]!.Company! });

  try {
    throw new Error(`cannot parse cell "${fx.rows[0]!.Notes}"`);
  } catch (err) {
    if (leak === "error") throw err;
    diag.error("cell_parse_failed", err);
  }

  diag.line("summary", { rows: count(fx.rows.length), diffs: count(diffs) });
  const evidence = diag.saveEvidence()!;
  if (leak === "evidence") writeFileSync(path.join(defaultEvidenceDir(), "leaky-dump.json"), JSON.stringify(fx.rows), { mode: 0o600 });
  diag.line("evidence_written", { files: count(evidence ? 1 : 0) });
}

main().catch((err: unknown) => {
  // Deliberately the naive handler for --leak error: prints the message.
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
