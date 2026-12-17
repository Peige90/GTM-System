// pnpm setup:doctor — read-only check of everything verifiable from the Mac
// (setup plan §1 A.2): prints PASS/FAIL/TODO with how to fix, saves the same
// lines to ~/GTM-evidence/. Never prints a secret and never writes anywhere else.
import path from "node:path";
import { writeEvidence } from "../lib/evidence";
import { keychainServices } from "../lib/keychain";
import { formatRows } from "./checks";
import { realProbes, runDoctor } from "./doctor-core";

function main() {
  if (process.platform !== "darwin") throw new Error("setup:doctor runs on the Mac only.");
  const repoDir = path.resolve(import.meta.dirname, "../..");
  const rows = runDoctor(realProbes({ repoDir }), keychainServices());
  const lines = formatRows(rows);
  const fails = rows.filter((r) => r.status === "FAIL").length;
  const todos = rows.filter((r) => r.status === "TODO").length;
  const warns = rows.filter((r) => r.status === "WARN").length;
  lines.push(`doctor: ${rows.length - fails - todos - warns} PASS, ${warns} WARN, ${fails} FAIL, ${todos} TODO`);
  for (const line of lines) console.log(line);
  console.log(`Saved to ${writeEvidence("doctor", lines)}`);
  process.exitCode = fails ? 1 : 0;
}

try {
  main();
} catch (e: unknown) {
  console.error(e instanceof Error ? e.message : "doctor failed");
  process.exitCode = 1;
}
