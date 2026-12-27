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
  aliasAccountId: string;
};

const csv = (t: string) => new TextEncoder().encode(t);

export async function seedExportDataset(owner: Pool, admin: ServiceCtx, opts: { seed?: number; today?: string } = {}): Promise<ExportFixture> {
  const wb = await readWorkbook(await syntheticWorkbookBuffer(generateDataset({ seed: opts.seed ?? EXPORT_SEED.seed, today: opts.today ?? EXPORT_SEED.today })));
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
  await updateFields(admin, "account", edit!.id, { city: "Synthetic City (edited)", industry: "=Synthetic formula-looking industry" });
  await setOutcome(admin, "prospect", low!.pid, "Won");
  const someAccounts = await q<{ id: string }>(`SELECT id FROM gtm.accounts ORDER BY seq LIMIT 25`);
  const someProspects = await q<{ id: string }>(`SELECT id FROM gtm.prospects ORDER BY seq LIMIT 15`);
  await bulkTag(admin, "account", someAccounts.map((x) => x.id), { name: "G5 Export Campaign" });
  await bulkTag(admin, "prospect", someProspects.map((x) => x.id), { name: "G5 Prospect List" });
  await createEntry(admin, { kind: "note", accountId: edit!.id, body: "Synthetic note\r\nwith a CRLF line break" });
  // Reviews answered Yes (B merged into A) until one leaves an alias — B's key differs from the kept
  // account's key after the merge ("Key phụ"); then one answered No. Deterministic order (keys, not ids).
  const pending = await q<{ id: string }>(`SELECT id FROM gtm.merge_reviews WHERE decision = 'pending' AND kind = 'account' AND a_account_id IS NOT NULL AND b_account_id IS NOT NULL ORDER BY a_key, b_key`);
  let aliasAccountId: string | null = null;
  let used = 0;
  for (const r of pending) {
    used++;
    const yes = await decide(admin, r.id, "yes");
    const [al] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM gtm.account_aliases WHERE account_id = $1`, [yes.keptId]);
    if (al!.n > 0) {
      aliasAccountId = yes.keptId;
      break;
    }
    if (used >= 5) break;
  }
  if (!aliasAccountId) throw new Error("fixture: no review merge left an account alias");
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
  return { lockedAccountId: edit!.id, lowOwnStatusAccountId: low!.id, prospectId: low!.pid, d18AccountId: d18!.id, d19ProspectId: d19!.id, aliasAccountId };
}
