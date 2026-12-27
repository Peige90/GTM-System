// The real-size synthetic dataset for the M6 export tests (gate G5): the
// synthetic 6-sheet workbook loaded with migrate-excel (so the database is a
// fixed point of finalize, step e), then app activity through the real services
// as an admin: locked fields (an edited field, an own status set below its
// rollup, a prospect outcome), account and prospect tags, a note, a review
// answered Yes (an account alias, "Key phụ") and one answered No, and a standard
// import that writes research entries, a D18 row (company LinkedIn URL + Notes,
// kept on the account) and a D19 row ("Senior Vice President" → VP). Synthetic
// values only; used by tests/integration/export-roundtrip.test.ts and the P-9
// script tests/oracle/recovery-p9.ts.
import type { Pool } from "pg";
import { generateDataset } from "../../scripts/lib/synthetic/dataset";
import { syntheticWorkbookBuffer } from "../../scripts/lib/synthetic/workbook";
import { migrateWorkbook, readWorkbook } from "../../scripts/lib/migrate-excel-core";
import { s } from "@/domain/normalize";
import { commit, preview, stageUpload } from "@/server/services/ingest";
import { createEntry } from "@/server/services/notes";
import { setOutcome, setStatus, updateFields } from "@/server/services/records";
import { decide } from "@/server/services/review";
import { bulkTag } from "@/server/services/tags";
import type { ServiceCtx } from "@/server/services/context";

/** The committed synthetic workbook (tests/oracle/synthetic/expected-counts.json). */
export const EXPORT_SEED = { seed: 20261217, today: "2027-03-15" } as const;

export type ExportFixture = {
  lockedAccountId: string;
  lowOwnStatusAccountId: string;
  prospectId: string;
  d18AccountId: string;
  d19ProspectId: string;
  /** Accounts that received a "Key phụ" alias from a review answered Yes (≥ 3). */
  aliasAccountIds: string[];
  /** History text per Account key / Prospect key as the source workbook had it (line order matters, C3). */
  sourceHistory: Map<string, string>;
  /** "Ngày chạy" of the merge-log rows as PY writes them, in sheet order (C4). */
  logRunAt: string[];
};

/** PY writes "Ngày chạy" as local "YYYY-MM-DD HH:MM" (main 1191): two rows in the same minute keep their sheet order. */
export const LOG_RUN_AT = ["2026-11-03 14:25", "2026-11-03 14:25", "2026-11-04 08:05"];

const csv = (t: string) => new TextEncoder().encode(t);

export async function seedExportDataset(owner: Pool, admin: ServiceCtx, opts: { seed?: number; today?: string } = {}): Promise<ExportFixture> {
  const wb = await readWorkbook(await syntheticWorkbookBuffer(generateDataset({ seed: opts.seed ?? EXPORT_SEED.seed, today: opts.today ?? EXPORT_SEED.today })));
  const log = wb.sheets.get("Lịch sử gộp")!;
  const base = log.rows[0]!;
  log.rows = LOG_RUN_AT.map((at, i) => ({ ...base, "Ngày chạy": at, File: `g5-merge-run-${i + 1}.xlsx` }));
  const sourceHistory = new Map<string, string>();
  for (const [sheetName, keyCol] of [["Accounts", "Account key"], ["Prospects", "Prospect key"]] as const) {
    for (const r of wb.sheets.get(sheetName)!.rows) if (s(r["History (dữ liệu khác nhau)"])) sourceHistory.set(s(r[keyCol]), s(r["History (dữ liệu khác nhau)"]));
  }
  const c = await owner.connect();
  try {
    const r = await migrateWorkbook(c, wb, { dryRun: false, reset: true, at: new Date("2027-03-01T00:00:00Z") });
    if (!r.ok) throw new Error(`synthetic migration failed: ${Object.keys(r.checks).join(",")}`);
  } finally {
    c.release();
  }
  const q = async <T>(text: string, params: unknown[] = []) => (await owner.query(text, params)).rows as T[];
  // An account whose prospect is at Meeting: its own status goes below the rollup and is locked.
  const [low] = await q<{ id: string; pid: string }>(`SELECT a.id, p.id AS pid FROM gtm.accounts a JOIN gtm.prospects p ON p.account_id = a.id WHERE p.status = 'Meeting' ORDER BY a.seq LIMIT 1`);
  const [edit] = await q<{ id: string }>(`SELECT id FROM gtm.accounts WHERE id <> $1 AND NOT EXISTS (SELECT 1 FROM gtm.prospects p WHERE p.account_id = gtm.accounts.id) ORDER BY seq LIMIT 1`, [low!.id]);
  await setStatus(admin, "account", low!.id, "Outreach");
  // A CRLF inside the Notes FIELD (not only a timeline note): the export must write it back unchanged (C6).
  await updateFields(admin, "account", edit!.id, { city: "Synthetic City (edited)", industry: "=Synthetic formula-looking industry", notes: "Synthetic notes line one\r\nline two" });
  await setOutcome(admin, "prospect", low!.pid, "Won");
  const someAccounts = await q<{ id: string }>(`SELECT id FROM gtm.accounts ORDER BY seq LIMIT 25`);
  const someProspects = await q<{ id: string }>(`SELECT id FROM gtm.prospects ORDER BY seq LIMIT 15`);
  await bulkTag(admin, "account", someAccounts.map((x) => x.id), { name: "G5 Export Campaign" });
  await bulkTag(admin, "prospect", someProspects.map((x) => x.id), { name: "G5 Prospect List" });
  await createEntry(admin, { kind: "note", accountId: edit!.id, body: "Synthetic note\r\nwith a CRLF line break" });
  // Reviews answered Yes (B merged into A) until three left an alias — B's key differs from the kept
  // account's key after the merge ("Key phụ"); then one answered No. Deterministic order (keys, not ids).
  const pending = await q<{ id: string }>(`SELECT id FROM gtm.merge_reviews WHERE decision = 'pending' AND kind = 'account' AND a_account_id IS NOT NULL AND b_account_id IS NOT NULL ORDER BY a_key, b_key`);
  const aliasAccountIds: string[] = [];
  for (const r of pending.slice(0, 15)) {
    const open = await q<{ decision: string; a: string | null; b: string | null }>(`SELECT decision, a_account_id AS a, b_account_id AS b FROM gtm.merge_reviews WHERE id = $1`, [r.id]);
    if (open[0]?.decision !== "pending" || !open[0].a || !open[0].b) continue;
    const yes = await decide(admin, r.id, "yes");
    const [al] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM gtm.account_aliases WHERE account_id = $1`, [yes.keptId]);
    if (al!.n > 0 && !aliasAccountIds.includes(yes.keptId!)) aliasAccountIds.push(yes.keptId!);
    if (aliasAccountIds.length >= 3) break;
  }
  if (aliasAccountIds.length < 3) throw new Error("fixture: fewer than three review merges left an account alias");
  const [no] = await q<{ id: string }>(`SELECT id FROM gtm.merge_reviews WHERE decision = 'pending' AND kind = 'account' AND a_account_id IS NOT NULL AND b_account_id IS NOT NULL ORDER BY a_key, b_key LIMIT 1`);
  await decide(admin, no!.id, "no");
  // Standard import: research on an existing account, a D18 row and a D19 row.
  const [withSite] = await q<{ company: string; website: string; country: string }>(`SELECT company, website, country FROM gtm.accounts WHERE website IS NOT NULL AND country IS NOT NULL ORDER BY seq LIMIT 1`);
  const file = [
    "Company,Website,Country,Full name,Title,Email,LinkedIn,Why now,Notes",
    `"${withSite!.company}",${withSite!.website},${withSite!.country},,,,,Synthetic signal G5,`,
    `G5 D18 Company,g5-d18.example,Singapore,,,,https://www.linkedin.com/company/g5-d18,,Synthetic D18 note`,
    `G5 D19 Company,g5-d19.example,Vietnam,Test Person Vp,Senior Vice President,vp@g5-d19.example,,,`,
  ].join("\n");
  const staged = await stageUpload(admin, { name: "g5-research.csv", bytes: csv(file) });
  const summary = await preview(admin, staged.batchId);
  const done = await commit(admin, staged.batchId, summary.previewId);
  if (done.kind !== "committed") throw new Error("fixture import did not commit");
  const [d18] = await q<{ id: string }>(`SELECT id FROM gtm.accounts WHERE company = 'G5 D18 Company'`);
  const [d19] = await q<{ id: string }>(`SELECT p.id FROM gtm.prospects p JOIN gtm.accounts a ON a.id = p.account_id WHERE a.company = 'G5 D19 Company'`);
  return { lockedAccountId: edit!.id, lowOwnStatusAccountId: low!.id, prospectId: low!.pid, d18AccountId: d18!.id, d19ProspectId: d19!.id, aliasAccountIds, sourceHistory, logRunAt: LOG_RUN_AT };
}
