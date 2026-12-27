// Import perf (build plan G3, PLAN §7 "Commit 5.000 dòng < 50% maxDuration"):
// a 5,000-row file on the real-size synthetic snapshot, with ≥ 300 auto-merges
// forced in finalize (a name-only account gets a subdomain of another account's
// website: its key becomes that domain and the two merge). Budget: the engine
// (and the whole commit) under half of the import maxDuration (Vercel Hobby
// 300 s → 150 s). Numbers are printed for the gate report (synthetic data).
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import type { SyntheticDataset } from "../../scripts/lib/synthetic/dataset";
import { invariantReport } from "../../scripts/lib/invariants";
import { mapHeaders } from "@/domain/aliases";
import { runEngine } from "@/domain/engine/index";
import { rootDomain } from "@/domain/keys";
import { countryCode } from "@/domain/rules";
import { createDb } from "@/server/db/safe-db";
import { IMPORT_ENGINE_BUDGET_MS } from "@/server/import-limits";
import { commit, preview, stageUpload } from "@/server/services/ingest";
import { loadSnapshot } from "@/server/services/snapshot";
import { serviceCtx } from "../support/business-fixture";
import { emptyBusinessTables, seedSynthetic } from "../support/read-fixture";

const owner = new Pool({ connectionString: inject("ownerUrl"), max: 2 });
const app = new Pool({ connectionString: inject("appUrl"), max: 3 });
let d: SyntheticDataset;

beforeAll(async () => {
  d = await seedSynthetic(owner);
}, 180_000);
afterAll(async () => {
  await emptyBusinessTables(owner);
  await app.end();
  await owner.end();
});

const q = (v: string | null | undefined) => `"${(v ?? "").replace(/"/g, '""')}"`;

function buildFile(): { csv: string; forced: number } {
  const withSite = d.accounts.filter((a) => a.website && rootDomain(a.website));
  const nameOnly = d.accounts.filter((a) => !a.website && countryCode(a.country));
  const rows: string[] = ["Company,Website,Country,Full name,Email,Title,Status,Why now"];
  let forced = 0;
  // ≥ 300 forced auto-merges: name-only account X takes sub.<Y's domain> → key(X) = key(Y).
  const pairs = Math.min(nameOnly.length, withSite.length, 320);
  for (let i = 0; i < pairs; i++) {
    const x = nameOnly[i]!;
    const y = withSite[withSite.length - 1 - i]!;
    rows.push([q(x.company), q(`https://sub${i}.${rootDomain(y.website)}`), q(x.country), "", "", "", "", ""].join(","));
    forced++;
  }
  // Existing accounts again (matched), half with a person and a research signal.
  for (let i = 0; rows.length < 2_600; i++) {
    const a = withSite[i % withSite.length]!;
    rows.push([q(a.company), q(a.website), q(a.country), i % 2 ? q(`Person ${i}`) : "", i % 2 ? q(`p${i}@${rootDomain(a.website)}`) : "", "Manager", i % 5 ? "" : "Outreach", i % 3 ? "" : q(`Signal ${i}`)].join(","));
  }
  // New accounts with a person.
  for (let i = 0; rows.length < 5_001; i++) rows.push([q(`Perf New Co ${i}`), q(`perf-new-${i}.example`), "Singapore", q(`New Person ${i}`), q(`np${i}@perf-new-${i}.example`), "Director", "", q(`New signal ${i}`)].join(","));
  return { csv: rows.join("\n"), forced };
}

describe("import perf: 5,000 rows on the real-size synthetic snapshot", () => {
  it("engine and commit stay under half of maxDuration; ≥ 300 auto-merges; invariants hold afterwards", async () => {
    const { csv, forced } = buildFile();
    expect(forced).toBeGreaterThanOrEqual(300);
    const db = createDb(app);
    let t = performance.now();
    const snapshot = await loadSnapshot(db);
    const snapshotMs = performance.now() - t;
    const lines = csv.split("\n").map((l) => l.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((c) => c.replace(/^"|"$/g, "").replace(/""/g, '"')));
    const headers = lines[0]!;
    t = performance.now();
    const run = runEngine({ snapshot, sourceLabel: "Import: perf.csv", tables: [{ sheet: "", headers, mapping: mapHeaders(headers), body: lines.slice(1) }] });
    const engineMs = performance.now() - t;
    const cs = run.changeSet;
    expect(cs.summary.rows).toBe(5_000);
    expect(cs.merges.filter((m) => m.reason === "auto_key").length).toBeGreaterThanOrEqual(300);

    const admin = serviceCtx(app, "admin");
    t = performance.now();
    const staged = await stageUpload(admin, { name: "perf.csv", bytes: new TextEncoder().encode(csv) });
    const stageMs = performance.now() - t;
    t = performance.now();
    const summary = await preview(admin, staged.batchId);
    const previewMs = performance.now() - t;
    t = performance.now();
    const done = await commit(admin, staged.batchId, summary.previewId);
    const commitMs = performance.now() - t;
    expect(done.kind).toBe("committed");
    expect(summary.mergedAccounts).toBeGreaterThanOrEqual(300);
    console.info(
      JSON.stringify({ event: "perf_import", rows: 5_000, autoMerges: summary.mergedAccounts, snapshotMs: Math.round(snapshotMs), engineMs: Math.round(engineMs), finalizeMs: Math.round(run.finalizeMs), stageMs: Math.round(stageMs), previewMs: Math.round(previewMs), commitMs: Math.round(commitMs), budgetMs: IMPORT_ENGINE_BUDGET_MS }),
    );
    expect(engineMs).toBeLessThan(IMPORT_ENGINE_BUDGET_MS);
    expect(commitMs).toBeLessThan(IMPORT_ENGINE_BUDGET_MS);
    const inv = await invariantReport(createDb(owner));
    expect(inv.ok).toBe(true);
  }, 600_000);
});
