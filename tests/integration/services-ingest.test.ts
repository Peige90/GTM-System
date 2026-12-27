// services/ingest (G3): stage → preview → commit as gtm_app. P-3 (stale preview),
// P-8 (preferences between preview and commit), AC-2 (re-import), AC-3 (alias
// headers), AC-6, AC-9 (Data health = SQL), AC-12 / D9 (app export round trip),
// AC-16 / D15 (research entries and sources), D14 (skipped rows), import tag, limits.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import ExcelJS from "exceljs";
import { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, inject, it } from "vitest";
import { isDomainError } from "@/domain/errors";
import { dataHealth } from "@/server/queries/dashboard";
import { commit, discard, MAX_IMPORT_ROWS, MAX_UPLOAD_BYTES, preview, stageUpload } from "@/server/services/ingest";
import { saveColumns } from "@/server/services/preferences";
import { setOutcome } from "@/server/services/records";
import { loadSnapshot } from "@/server/services/snapshot";
import { createDb } from "@/server/db/safe-db";
import { exportTables } from "../support/app-export";
import { account, all, dataVersion, one, prospect, serviceCtx, tag } from "../support/business-fixture";
import { ctxOf, dbOf, emptyBusinessTables } from "../support/read-fixture";

const owner = new Pool({ connectionString: inject("ownerUrl"), max: 2 });
const app = new Pool({ connectionString: inject("appUrl"), max: 3 });
const adminId = randomUUID();
const admin = serviceCtx(app, "admin", { userId: adminId });
const csv = (text: string) => new TextEncoder().encode(text);

beforeEach(async () => {
  await emptyBusinessTables(owner);
  await owner.query("INSERT INTO gtm.auth_user (id, name, email, role, status, banned) VALUES ($1, 'Admin', $2, 'admin', 'approved', false) ON CONFLICT DO NOTHING", [adminId, `admin-${adminId.slice(0, 8)}@ingest.test`]);
});
afterAll(async () => {
  await emptyBusinessTables(owner);
  await owner.query("DELETE FROM gtm.auth_user WHERE id = $1", [adminId]);
  await app.end();
  await owner.end();
});

/** The id of the batch's latest preview (what the wizard sends back with the commit). */
async function latestPreview(batchId: string): Promise<string> {
  const r = await one<{ id: string | null }>(owner, "SELECT preview_summary->>'previewId' AS id FROM gtm.import_batches WHERE id = $1", [batchId]);
  return r?.id ?? randomUUID();
}

async function importFile(name: string, bytes: Uint8Array, opts: Record<string, unknown> = {}) {
  const staged = await stageUpload(admin, { name, bytes });
  const summary = await preview(admin, staged.batchId, opts);
  const done = await commit(admin, staged.batchId, summary.previewId);
  return { staged, summary, done };
}

const RESEARCH = "Company,Website,Country,Full name,Email,Why now,Notes\nAcme,acme.com,Vietnam,Lan,lan@acme.com,Raised a round,Hiring CTO\nNewco,newco.io,Singapore,,,Expanding,\n,,,,,,orphan\n";

describe("stage → preview → commit", () => {
  it("G4 security S2: the commit names its preview — after a second preview with another mapping, committing the first is stale and writes nothing", async () => {
    const staged = await stageUpload(admin, { name: "two-previews.csv", bytes: csv("Company,Website,Extra info\nAcme,acme.com,met at expo\n") });
    const first = await preview(admin, staged.batchId, { mapping: [[[0, "company"], [1, "website"]]] });
    const second = await preview(admin, staged.batchId, { mapping: [[[0, "company"], [1, "website"], [2, "ignore"]]] });
    expect(second.previewId).not.toBe(first.previewId);
    const v0 = await dataVersion(owner);
    const stale = await commit(admin, staged.batchId, first.previewId);
    expect(stale).toMatchObject({ kind: "stale", summary: { previewId: second.previewId } });
    expect(await dataVersion(owner)).toBe(v0);
    expect(await one(owner, "SELECT count(*)::int AS n FROM gtm.accounts")).toEqual({ n: 0 });
    expect(await one(owner, "SELECT status FROM gtm.import_batches WHERE id = $1", [staged.batchId])).toEqual({ status: "staged" });
    // The latest preview commits, with its own mapping (the column ignored, not in Notes).
    expect((await commit(admin, staged.batchId, second.previewId)).kind).toBe("committed");
    expect((await one<{ notes: string | null }>(owner, "SELECT notes FROM gtm.accounts"))!.notes ?? "").not.toContain("met at expo");
  });

  it("G4 wizard mapping: Ignore drops a column entirely; a column left unmapped goes to Notes (PY 905); a column mapped twice is refused", async () => {
    const staged = await stageUpload(admin, { name: "map.csv", bytes: csv("Company,Website,Internal ID,Extra info\nAcme,acme.com,RX-1,met at expo\n") });
    const m = staged.tables[0]!.mapping;
    expect(m).toEqual([[0, "company"], [1, "website"]]);
    expect(isDomainError(await preview(admin, staged.batchId, { mapping: [[[0, "company"], [0, "website"]]] }).catch((e: unknown) => e), "VALIDATION")).toBe(true);
    await preview(admin, staged.batchId, { mapping: [[...m, [2, "ignore"]]] });
    expect((await commit(admin, staged.batchId, await latestPreview(staged.batchId))).kind).toBe("committed");
    const notes = (await one<{ notes: string | null }>(owner, "SELECT notes FROM gtm.accounts WHERE account_key = 'acme.com'"))!.notes ?? "";
    expect(notes).toContain("Extra info: met at expo");
    expect(notes).not.toContain("RX-1");
  });

  it("writes the batch log, drops the staged rows, records skipped rows (D14) without a review, tags rows with the campaign tag", async () => {
    const t = await tag(owner, "Spring", { start: "2027-03-01" });
    const { staged, summary, done } = await importFile("leads.csv", csv(RESEARCH), { tagId: t });
    expect(staged).toMatchObject({ mode: "standard", rows: 3 });
    expect(summary).toMatchObject({ rows: 3, accountsNew: 2, prospectsNew: 1, skipped: 1, researchNew: 2, skippedRows: [{ row: 2, reason: "missing_company" }] });
    expect(done.kind).toBe("committed");
    const b = await one(owner, "SELECT status, staged_rows, rows_read, accounts_new, prospects_new, rows_skipped, skipped_rows, source_label FROM gtm.import_batches WHERE id = $1", [staged.batchId]);
    expect(b).toEqual({ status: "committed", staged_rows: null, rows_read: 3, accounts_new: 2, prospects_new: 1, rows_skipped: 1, skipped_rows: [{ row: 2, reason: "missing_company" }], source_label: "Import: leads.csv" });
    expect(await one(owner, "SELECT count(*)::int AS n FROM gtm.merge_reviews")).toEqual({ n: 0 });
    expect(await one(owner, "SELECT count(*)::int AS a FROM gtm.account_tags WHERE tag_id = $1", [t])).toEqual({ a: 2 });
    expect(await one(owner, "SELECT count(*)::int AS p FROM gtm.prospect_tags WHERE tag_id = $1", [t])).toEqual({ p: 1 });
    expect(await one(owner, "SELECT count(*)::int AS n FROM gtm.timeline_events WHERE type = 'tag_added' AND import_batch_id = $1", [staged.batchId])).toEqual({ n: 3 });
    // AC-6: no event without a source label.
    expect(await one(owner, "SELECT count(*)::int AS n FROM gtm.timeline_events WHERE coalesce(source_label, '') = ''")).toEqual({ n: 0 });
  });

  it("P-3: a write between preview and commit makes the commit return the new summary and write nothing else; the next commit goes through. P-8: saving columns does not", async () => {
    const a = await account(owner, { company: "Acme", website: "acme.com", account_key: "acme.com", country: "Vietnam" });
    const staged = await stageUpload(admin, { name: "x.csv", bytes: csv("Company,Website,City\nAcme,acme.com,Hue\nBeta,beta.io,\n") });
    const first = await preview(admin, staged.batchId);
    await saveColumns(admin, "accounts", ["company"]);
    await setOutcome(admin, "account", a, "Won");
    const v = await dataVersion(owner);
    const stale = await commit(admin, staged.batchId, await latestPreview(staged.batchId));
    expect(stale.kind).toBe("stale");
    expect(stale.summary.dataVersion).toBe(v);
    expect(first.dataVersion).toBe(v - 1);
    expect(await dataVersion(owner)).toBe(v);
    expect(await one(owner, "SELECT count(*)::int AS n FROM gtm.accounts")).toEqual({ n: 1 });
    expect(await one(owner, "SELECT status, preview_data_version::int AS pv FROM gtm.import_batches WHERE id = $1", [staged.batchId])).toEqual({ status: "staged", pv: v });
    const ok = await commit(admin, staged.batchId, await latestPreview(staged.batchId));
    expect(ok.kind).toBe("committed");
    expect(await dataVersion(owner)).toBe(v + 1);
    // P-8 alone: preview, save columns, commit → not stale.
    const s2 = await stageUpload(admin, { name: "y.csv", bytes: csv("Company\nGamma\n") });
    await preview(admin, s2.batchId);
    await saveColumns(admin, "prospects", ["fullName"]);
    expect((await commit(admin, s2.batchId, await latestPreview(s2.batchId))).kind).toBe("committed");
  });

  it("AC-2: importing the same file twice creates no record and no review the second time", async () => {
    await importFile("a.csv", csv(RESEARCH));
    const again = await importFile("a.csv", csv(RESEARCH));
    expect(again.summary).toMatchObject({ accountsNew: 0, prospectsNew: 0, reviewsNew: 0 });
    expect(await one(owner, "SELECT count(*)::int AS n FROM gtm.merge_reviews")).toEqual({ n: 0 });
  });

  it("AC-3: a research template whose headers are all alias variants maps every column", async () => {
    const header = readFileSync(path.join(import.meta.dirname, "../oracle/synthetic/Mau_research_aliases.csv"), "utf8").trim();
    const staged = await stageUpload(admin, { name: "Mau_research_aliases.csv", bytes: csv(`${header}\nAcme,acme.com,Vietnam,Hanoi,Banking,250,Lan,CTO,lan@acme.com,https://linkedin.com/in/lan,+84 1,Meeting,Raised,Pitch,Call,Note,Claude\n`) });
    expect(staged.tables[0]!.mapping.length).toBe(header.split(",").length);
    await preview(admin, staged.batchId);
    expect((await commit(admin, staged.batchId, await latestPreview(staged.batchId))).kind).toBe("committed");
    expect(await one(owner, "SELECT p.title, p.status, p.phone, a.city, a.employees_raw, a.why_now_signal FROM gtm.prospects p JOIN gtm.accounts a ON a.id = p.account_id")).toEqual({ title: "CTO", status: "Meeting", phone: "+84 1", city: "Hanoi", employees_raw: "250", why_now_signal: "Raised" });
  });

  it("AC-16 / D15: the cell keeps its value, one research entry per row (with prospect_id when the row has a person); re-import adds 0 entries; a new source adds one research_sources row", async () => {
    const a = await account(owner, { company: "Acme", website: "acme.com", account_key: "acme.com", country: "Vietnam", why_now_signal: "Old signal" });
    await prospect(owner, a, { full_name: "Lan", email: "lan@acme.com", prospect_key: "lan@acme.com" });
    const file = csv("Company,Website,Full name,Email,Why now\nAcme,acme.com,Lan,lan@acme.com,New signal\n");
    const r1 = await importFile("r.csv", file, { sourceLabel: "Claude" });
    expect(r1.done.kind === "committed" && r1.done.researchCreated).toBe(1);
    expect((await one(owner, "SELECT why_now_signal FROM gtm.accounts WHERE id = $1", [a]))!.why_now_signal).toBe("Old signal");
    const ev = await one(owner, "SELECT account_id, prospect_id IS NOT NULL AS has_p, payload->>'origin' AS origin FROM gtm.timeline_events WHERE type = 'research'");
    expect(ev).toEqual({ account_id: a, has_p: true, origin: "import" });
    const r2 = await importFile("renamed.csv", file, { sourceLabel: "Claude" });
    expect(r2.summary.researchNew).toBe(0);
    expect(await one(owner, "SELECT count(*)::int AS n FROM gtm.research_sources")).toEqual({ n: 1 });
    const r3 = await importFile("other.csv", file, { sourceLabel: "Gemini" });
    expect(r3.done.kind === "committed" && r3.done.researchSourcesAdded).toBe(1);
    expect(await one(owner, "SELECT count(*)::int AS e FROM gtm.timeline_events WHERE type = 'research'")).toEqual({ e: 1 });
    expect((await all(owner, "SELECT source_label FROM gtm.research_sources ORDER BY source_label")).map((r) => r.source_label)).toEqual(["Claude", "Gemini"]);
  });

  it("AC-9: Data health numbers equal direct SQL after an import", async () => {
    await importFile("h.csv", csv("Company,Country,Employees,Industry\nA1,Vietnam,,\nA2,Vietnam,30,Banking\nA3,Singapore,,\n"));
    const h = await dataHealth({ ...ctxOf(dbOf(app), "admin") });
    const sql = async (q: string) => (await one<{ n: number }>(owner, q))!.n;
    expect(h.noProspects.count).toBe(await sql("SELECT count(*)::int AS n FROM gtm.accounts a WHERE NOT EXISTS (SELECT 1 FROM gtm.prospects p WHERE p.account_id = a.id)"));
    expect(h.missingSizeBand.count).toBe(await sql("SELECT count(*)::int AS n FROM gtm.accounts WHERE coalesce(btrim(size_band), '') = ''"));
    expect(h.missingIndustry.count).toBe(await sql("SELECT count(*)::int AS n FROM gtm.accounts WHERE coalesce(btrim(industry), '') = ''"));
    expect(h.pendingReviews).toBe(await sql("SELECT count(*)::int AS n FROM gtm.merge_reviews WHERE decision = 'pending'"));
  });
});

async function xlsx(tables: ReturnType<typeof exportTables>): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  for (const t of tables) {
    const ws = wb.addWorksheet(t.sheet);
    ws.addRow([...t.headers]);
    for (const r of t.body) ws.addRow([...r]);
  }
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

describe("discard (G6: wizard Discard, production perf probe)", () => {
  it("drops the staged rows and ends the batch expired; writes no record, keeps data_version; the batch can no longer commit", async () => {
    const staged = await stageUpload(admin, { name: "discard-me.csv", bytes: csv("Company,Website\nDiscard Synthetic Co,discard-synthetic.example\n") });
    const summary = await preview(admin, staged.batchId);
    const dv = await dataVersion(owner);
    const before = await one<{ n: number }>(owner, "SELECT count(*)::int AS n FROM gtm.accounts");
    await expect(discard(serviceCtx(app, "viewer"), staged.batchId)).rejects.toThrow(/admin/);
    expect(await discard(admin, staged.batchId)).toEqual({ discarded: true });
    expect(await one(owner, "SELECT actor_kind, actor_user_id, detail->>'batchId' AS batch FROM gtm.user_audit WHERE action = 'import_discarded' AND detail->>'batchId' = $1", [staged.batchId])).toEqual({ actor_kind: "user", actor_user_id: adminId, batch: staged.batchId });
    expect(await one(owner, "SELECT status, staged_rows IS NULL AS cleared, error_code FROM gtm.import_batches WHERE id = $1", [staged.batchId])).toEqual({ status: "expired", cleared: true, error_code: "DISCARDED" });
    expect(await dataVersion(owner)).toBe(dv);
    expect(await one(owner, "SELECT count(*)::int AS n FROM gtm.accounts")).toEqual(before);
    const err = await commit(admin, staged.batchId, summary.previewId).catch((e: unknown) => e);
    expect(isDomainError(err)).toBe(true);
    expect(await one<{ n: number }>(owner, "SELECT count(*)::int AS n FROM gtm.accounts WHERE account_key = 'discard-synthetic.example'")).toEqual({ n: 0 });
    // Already expired (or committed): nothing to discard.
    expect(await discard(admin, staged.batchId)).toEqual({ discarded: false });
  });
});

describe("D9 app export (AC-12)", () => {
  it("re-importing an unedited export: recognised, empty ChangeSet, no research, nothing but the batch row written", async () => {
    await importFile("seed.csv", csv("Company,Website,Country,Full name,Email,Status,Why now\nAcme,acme.com,Vietnam,Lan,lan@acme.com,Meeting,Signal\nBeta,beta.io,Singapore,,,,\n"));
    const t = await tag(owner, "Camp");
    await owner.query("INSERT INTO gtm.account_tags (account_id, tag_id) SELECT id, $1 FROM gtm.accounts", [t]);
    await owner.query("UPDATE gtm.accounts SET own_status = 'Target' WHERE company = 'Acme'");
    const snap = await loadSnapshot(createDb(app));
    const events = (await one<{ n: number }>(owner, "SELECT count(*)::int AS n FROM gtm.timeline_events"))!.n;
    const v = await dataVersion(owner);
    const { staged, summary, done } = await importFile("export.xlsx", await xlsx(exportTables(snap)));
    expect(staged.mode).toBe("app-export");
    expect(summary).toMatchObject({ mode: "app-export", accountsNew: 0, prospectsNew: 0, accountUpdates: 0, prospectUpdates: 0, researchNew: 0, conflicts: 0 });
    expect(done.kind).toBe("committed");
    expect(await one(owner, "SELECT count(*)::int AS n FROM gtm.timeline_events")).toEqual({ n: events });
    expect(await dataVersion(owner)).toBe(v + 1);
  });
});

describe("G-PII in the app", () => {
  it("a production database refuses imports until migrate-excel has loaded it (PII_GATE); then they open", async () => {
    try {
      await owner.query("UPDATE gtm.app_meta SET environment = 'production'");
      expect(isDomainError(await stageUpload(admin, { name: "p.csv", bytes: csv("Company\nA\n") }).catch((e: unknown) => e), "PII_GATE")).toBe(true);
      await owner.query("INSERT INTO gtm.import_batches (status, llm_source, source_label) VALUES ('committed', 'migrate-excel', 'Migration')");
      const s = await stageUpload(admin, { name: "p.csv", bytes: csv("Company\nA\n") });
      await preview(admin, s.batchId);
      expect((await commit(admin, s.batchId, await latestPreview(s.batchId))).kind).toBe("committed");
    } finally {
      await owner.query("UPDATE gtm.app_meta SET environment = 'test'");
    }
  });
});

describe("staged imports per admin (G3 security review)", () => {
  it("an admin holding MAX_STAGED_PER_ADMIN staged or failed imports cannot stage another; committing one frees a slot", async () => {
    const { MAX_STAGED_PER_ADMIN } = await import("@/server/import-limits");
    const ids: string[] = [];
    for (let i = 0; i < MAX_STAGED_PER_ADMIN; i++) ids.push((await stageUpload(admin, { name: `s${i}.csv`, bytes: csv(`Company\nS${i}\n`) })).batchId);
    expect(isDomainError(await stageUpload(admin, { name: "x.csv", bytes: csv("Company\nX\n") }).catch((e: unknown) => e), "IMPORT_TOO_MANY_STAGED")).toBe(true);
    // A failed batch keeps its staged rows for a retry, so it still counts.
    await owner.query("UPDATE gtm.import_batches SET status = 'failed', error_code = 'COMMIT_FAILED' WHERE id = $1", [ids[1]]);
    expect(isDomainError(await stageUpload(admin, { name: "x.csv", bytes: csv("Company\nX\n") }).catch((e: unknown) => e), "IMPORT_TOO_MANY_STAGED")).toBe(true);
    await preview(admin, ids[0]!);
    await commit(admin, ids[0]!, await latestPreview(ids[0]!));
    expect((await stageUpload(admin, { name: "x.csv", bytes: csv("Company\nX\n") })).batchId).toBeTruthy();
    await owner.query("DELETE FROM gtm.import_batches WHERE status IN ('staged', 'failed')");
  });

  it("parallel uploads cannot pass the cap (count and insert under one lock)", async () => {
    const { MAX_STAGED_PER_ADMIN } = await import("@/server/import-limits");
    const tries = Array.from({ length: MAX_STAGED_PER_ADMIN + 4 }, (_, i) => stageUpload(admin, { name: `p${i}.csv`, bytes: csv(`Company\nP${i}\n`) }));
    const out = await Promise.allSettled(tries);
    expect(out.filter((x) => x.status === "fulfilled").length).toBe(MAX_STAGED_PER_ADMIN);
    expect(out.filter((x) => x.status === "rejected").every((x) => isDomainError((x as PromiseRejectedResult).reason, "IMPORT_TOO_MANY_STAGED"))).toBe(true);
    expect(await one(owner, "SELECT count(*)::int AS n FROM gtm.import_batches WHERE status = 'staged' AND created_by = $1", [adminId])).toEqual({ n: MAX_STAGED_PER_ADMIN });
    await owner.query("DELETE FROM gtm.import_batches WHERE status = 'staged'");
  });
});

describe("limits and failures", () => {
  it("too large, too many rows, no header, unknown mapping field; a commit that fails marks the batch failed with a code", async () => {
    const big = new Uint8Array(MAX_UPLOAD_BYTES + 1);
    expect(isDomainError(await stageUpload(admin, { name: "b.csv", bytes: big }).catch((e: unknown) => e), "IMPORT_TOO_LARGE")).toBe(true);
    const many = csv(`Company\n${Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => `C${i}`).join("\n")}\n`);
    expect(isDomainError(await stageUpload(admin, { name: "m.csv", bytes: many }).catch((e: unknown) => e), "IMPORT_TOO_MANY_ROWS")).toBe(true);
    expect(isDomainError(await stageUpload(admin, { name: "n.csv", bytes: csv("Foo,Bar\n1,2\n") }).catch((e: unknown) => e), "IMPORT_NO_HEADER")).toBe(true);
    const s = await stageUpload(admin, { name: "ok.csv", bytes: csv("Company\nA\n") });
    expect(isDomainError(await preview(admin, s.batchId, { mapping: [[[0, "bogus"]]] }).catch((e: unknown) => e), "VALIDATION")).toBe(true);
    expect(isDomainError(await commit(admin, s.batchId, await latestPreview(s.batchId)).catch((e: unknown) => e), "BATCH_STATE")).toBe(true);
    await preview(admin, s.batchId);
    await owner.query(`UPDATE gtm.import_batches SET staged_rows = '{"mode":"standard"}' WHERE id = $1`, [s.batchId]);
    await expect(commit(admin, s.batchId, await latestPreview(s.batchId))).rejects.toThrow();
    expect(await one(owner, "SELECT status, error_code FROM gtm.import_batches WHERE id = $1", [s.batchId])).toEqual({ status: "failed", error_code: "COMMIT_FAILED" });
  });
});
