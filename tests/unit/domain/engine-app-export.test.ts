// D9 (PLAN §3.4): ingestAppExport, the import of a file the app exported.
import { describe, expect, it } from "vitest";
import type { Cell } from "@/domain/normalize";
import { isEmptyChangeSet } from "@/domain/changeset";
import { ingestAppExport, ingestTables, isAppExport } from "@/domain/engine/index";
import { AMBIGUOUS_KEY_WHY } from "@/domain/engine/app-export";
import { acc, pro, snap } from "../../support/engine-fixtures";
import { exportTables } from "../../support/app-export";

const a1 = acc({ company: "Acme", website: "acme.com", country: "Vietnam", segment: "Direct client", region: "SEA", outcome: "Open", employees_raw: "250", own_last_touch: "2027-01-10", first_touch: "2026-05-01" }, { key: "acme.com", ownStatus: "Target", status: "Meeting", tags: ["T1"], sources: ["S1"], dataFlags: ["Dữ liệu khác nhau giữa nguồn"], lastTouch: "2027-02-01" });
// a2: own status locked LOWER than its rollup (a prospect at Meeting) — the AC-12 case of PLAN §7.
const a2 = acc({ company: "Beta", country: "Singapore", segment: "Direct client", region: "SEA", outcome: "Open" }, { key: "beta|sg", ownStatus: "Outreach", status: "Meeting", lockedFields: ["own_status"] });
const p1 = pro(a1, { full_name: "Lan", email: "lan@acme.com", outcome: "Open", last_touch: "2027-02-01", seniority: "Individual contributor" }, { key: "lan@acme.com", status: "Meeting", tags: ["P1"] });
const p2 = pro(a2, { full_name: "Minh", email: "minh@beta.sg", outcome: "Open", seniority: "Individual contributor" }, { key: "minh@beta.sg", status: "Meeting" });
const s0 = () => snap({ accounts: [a1, a2], prospects: [p1, p2], accountAliases: [{ aliasKey: "acme|vn", accountId: a1.id }] });
const run = (tables = exportTables(s0())) => ingestAppExport(tables, { snapshot: s0(), sourceLabel: "Import: export.xlsx" });

describe("D9 app export import", () => {
  it("is recognised by its sheets and headers", () => {
    expect(isAppExport(exportTables(s0()))).toBe(true);
    expect(isAppExport(exportTables(s0()).slice(0, 1))).toBe(false);
  });

  it("an unedited export gives an empty ChangeSet (AC-12): rolled-up status above own, own locked, Deals ignored, D6 numbers", () => {
    const cs = run(exportTables(s0(), { numbersAsNumbers: true }));
    expect(isEmptyChangeSet(cs)).toBe(true);
    expect(cs.summary).toMatchObject({ rows: 4, accountsMatched: 2, prospectsMatched: 2, accountsNew: 0, prospectsNew: 0, skipped: 0 });
  });

  it("ingest_file on the same file would treat Deals as account rows (why D9 exists)", () => {
    const cs = ingestTables(exportTables(s0()), { snapshot: s0(), sourceLabel: "x", clock: { now: () => new Date() }, timeZone: "UTC", mode: "standard" });
    expect(isEmptyChangeSet(cs)).toBe(false);
  });

  it("an edited cell maps 1:1 onto its field; a raised prospect status changes only that prospect; nothing goes to Notes or Sources", () => {
    const t = exportTables(s0());
    const acH = t[0]!.headers;
    (t[0]!.body as Cell[][])[1]![acH.indexOf("City")] = "Singapore City";
    const prH = t[1]!.headers;
    (t[1]!.body as Cell[][])[0]![prH.indexOf("Status")] = "Qualified Lead";
    // An extra, unmapped column: PY ingest_file would append it to Notes; D9 ignores it.
    (t[1]!.headers as string[]).push("Some unmapped");
    (t[1]!.body as Cell[][])[0]!.push("x");
    expect(t[1]!.headers.indexOf("Some unmapped")).toBeGreaterThan(0);
    const cs = run(t);
    expect(cs.accounts.update).toEqual([{ id: a2.id, set: { city: "Singapore City" } }]);
    expect(cs.prospects.update).toEqual([expect.objectContaining({ id: p1.id, set: { status: "Qualified Lead" } })]);
    expect(cs.events.filter((e) => e.type === "research")).toEqual([]);
  });

  it("Status equal to the snapshot's rollup is ignored; a different one raises own_status (D4), a locked one is a conflict", () => {
    const t = exportTables(s0());
    const h = t[0]!.headers;
    (t[0]!.body as Cell[][])[0]![h.indexOf("Status")] = "Outreach"; // ≠ rollup Meeting → raises own Target → Outreach
    (t[0]!.body as Cell[][])[1]![h.indexOf("Status")] = "Qualified Lead"; // ≠ rollup Meeting, own locked
    const cs = run(t);
    expect(cs.accounts.update.find((u) => u.id === a1.id)?.set.own_status).toBe("Outreach");
    // The locked own status is kept; the conflict raises the D1 data flag only.
    expect(cs.accounts.update.find((u) => u.id === a2.id)?.set).toEqual({ data_flags: ["Dữ liệu khác nhau giữa nguồn"] });
    expect(cs.events).toContainEqual(expect.objectContaining({ type: "field_conflict", accountRef: a2.id, payload: expect.objectContaining({ field: "Status", incoming: "Qualified Lead" }) }));
  });

  it("Key phụ only adds aliases; Campaign / List only adds tags; Last touch follows the max rule; an empty cell never clears", () => {
    const t = exportTables(s0());
    const h = t[0]!.headers;
    (t[0]!.body as Cell[][])[0]![h.indexOf("Key phụ (đã gộp)")] = "acme|vn; acmeold|vn";
    (t[0]!.body as Cell[][])[0]![h.indexOf("Campaign / List")] = "T1; T2";
    (t[0]!.body as Cell[][])[0]![h.indexOf("Last touch")] = new Date("2026-01-01T00:00:00Z");
    (t[0]!.body as Cell[][])[0]![h.indexOf("City")] = null;
    (t[0]!.body as Cell[][])[1]![h.indexOf("Last touch")] = new Date("2027-03-01T00:00:00Z");
    const cs = run(t);
    expect(cs.aliases.account).toEqual([{ aliasKey: "acmeold|vn", accountRef: a1.id, reason: "import" }]);
    expect(cs.tags.add).toEqual([{ entity: "account", ref: a1.id, tagName: "T2" }]);
    expect(cs.accounts.update).toEqual([{ id: a2.id, set: { own_last_touch: "2027-03-01" } }]);
  });

  it("a prospect row whose account matches nothing is skipped (unknown_account); one placed under another account is reported (account_mismatch)", () => {
    const t = exportTables(s0());
    const ph = t[1]!.headers;
    const extra = [...t[1]!.body[0]!] as Cell[];
    extra[ph.indexOf("Prospect key")] = "minh@nowhere.io";
    extra[ph.indexOf("Account key")] = "nowhere.io";
    extra[ph.indexOf("Company")] = "Nowhere Ltd";
    extra[ph.indexOf("Email")] = "minh@nowhere.io";
    extra[ph.indexOf("Full name")] = "Minh N";
    (t[1]!.body as Cell[][]).push(extra);
    (t[1]!.body as Cell[][])[0]![ph.indexOf("Account key")] = "beta|sg";
    const cs = run(t);
    expect(cs.skippedRows).toEqual([
      { row: 2, reason: "account_mismatch" },
      { row: 4, reason: "unknown_account" },
    ]);
    expect(cs.prospects.create).toEqual([]);
    expect(cs.prospects.update).toEqual([]);
  });

  it("an edited key falls back to PY matching: an older export row (key acme.com) finds the account whose website is now acme.io — no duplicate (Critic G3)", () => {
    const old = exportTables(s0());
    const moved = acc({ ...a1.fields, website: "acme.io" }, { ...a1, key: "acme.io", lockedFields: ["website"] });
    const now = snap({ accounts: [moved, a2], prospects: [{ ...p1, accountId: moved.id }, p2] });
    const cs = ingestAppExport(old, { snapshot: now, sourceLabel: "Import: old-export.xlsx" });
    expect(cs.accounts.create).toEqual([]);
    expect(cs.rowRefs.find((r) => r.row === 0)!.accountRef).toBe(moved.id);
    expect(cs.events).toContainEqual(expect.objectContaining({ type: "field_conflict", accountRef: moved.id, payload: expect.objectContaining({ field: "Website", incoming: "acme.com" }) }));
  });

  it("edited key, website NOT locked: still matched, and Website / Company / Country of the row are conflicts — never written", () => {
    const old = exportTables(s0());
    (old[0]!.body as Cell[][])[0]![old[0]!.headers.indexOf("Company")] = "Acme Corp";
    const moved = acc({ ...a1.fields, website: "acme.io" }, { ...a1, key: "acme.io", lockedFields: [] });
    const cs = ingestAppExport(old, { snapshot: snap({ accounts: [moved, a2], prospects: [{ ...p1, accountId: moved.id }, p2] }), sourceLabel: "Import: old-export.xlsx" });
    expect(cs.accounts.create).toEqual([]);
    const upd = cs.accounts.update.find((u) => u.id === moved.id);
    expect(upd?.set.website).toBeUndefined();
    expect(upd?.set.company).toBeUndefined();
    expect(cs.events.filter((e) => e.type === "field_conflict" && e.accountRef === moved.id).map((e) => (e.payload as { field: string }).field).sort()).toEqual(["Company", "Website"]);
  });

  it("a row WITHOUT a key keeps PY's guard: same name, another domain is another company (Critic re-review A and B)", () => {
    // No Key phụ anywhere (neither in the snapshot nor in the file): PY's match_account would follow it (514).
    const noAlias = snap({ accounts: [a1, a2], prospects: [p1, p2] });
    const t = exportTables(noAlias);
    const h = t[0]!.headers;
    const row = (company: string, website: string, country: string | null, industry: string | null) => {
      const r = [...t[0]!.body[0]!] as Cell[];
      r[h.indexOf("Account key")] = null;
      r[h.indexOf("Company")] = company;
      r[h.indexOf("Website")] = website;
      r[h.indexOf("Country")] = country;
      r[h.indexOf("Industry")] = industry;
      r[h.indexOf("Key phụ (đã gộp)")] = null;
      return r;
    };
    (t[0]!.body as Cell[][]).push(row("Acme", "acme-tools.com", "Vietnam", "Tools"), row("ACME Pty", "acme.com.au", null, null));
    const cs = ingestAppExport(t, { snapshot: noAlias, sourceLabel: "Import: export.xlsx" });
    expect(cs.accounts.create.map((a) => [a.fields.company, a.fields.website])).toEqual([
      ["Acme", "acme-tools.com"],
      ["ACME Pty", "acme.com.au"],
    ]);
    // The existing Acme is untouched: no update, no conflict on it.
    expect(cs.accounts.update.find((u) => u.id === a1.id)).toBeUndefined();
    expect(cs.events.filter((e) => e.accountRef === a1.id)).toEqual([]);
    // And each new account gets PY's similar-account review against it.
    const pairs = cs.reviews.create.filter((r) => r.entity === "account").map((r) => [r.a, r.b]);
    expect(pairs).toContainEqual([a1.id, "tmp:acc:1"]);
    expect(pairs).toContainEqual([a1.id, "tmp:acc:2"]);
  });

  it("an unknown key with no Company is skipped (D14); an unmatched company is created with PY's similar-account review; an unknown prospect key matches by email", () => {
    const t = exportTables(s0());
    const ah = t[0]!.headers;
    const blank = [...t[0]!.body[0]!] as Cell[];
    blank[ah.indexOf("Account key")] = "ghost|vn";
    blank[ah.indexOf("Company")] = null;
    blank[ah.indexOf("Website")] = null;
    const fresh = [...t[0]!.body[0]!] as Cell[];
    fresh[ah.indexOf("Account key")] = "beta|vn";
    fresh[ah.indexOf("Company")] = "Beta";
    fresh[ah.indexOf("Website")] = null;
    (t[0]!.body as Cell[][]).push(blank, fresh);
    const ph = t[1]!.headers;
    (t[1]!.body as Cell[][])[0]![ph.indexOf("Prospect key")] = "lan-old-key";
    const cs = run(t);
    expect(cs.skippedRows).toEqual([{ row: 2, reason: "missing_company" }]);
    // Same name as Beta (Singapore) but in Vietnam: a new account, and PY's "same name, other country" review.
    expect(cs.accounts.create.map((a) => [a.fields.company, a.fields.country])).toEqual([["Beta", "Vietnam"]]);
    expect(cs.reviews.create).toContainEqual(expect.objectContaining({ entity: "account", a: a2.id, b: "tmp:acc:1" }));
    expect(cs.rowRefs.find((r) => r.row === 4)!.prospectRef).toBe(p1.id);
    expect(cs.prospects.create).toEqual([]);
  });
  it("G4: a row without a key matched through Key phụ keeps the record's Website / Company — conflicts, never overwritten; an empty cell is filled", () => {
    // a1 has the alias acme|vn. The row has no key, another company spelling and another website; Key phụ matches it.
    const noWebsite = acc({ company: "Beta", country: "Singapore", segment: "Direct client", region: "SEA", outcome: "Open" }, { ...a2, lockedFields: [] });
    const s1 = snap({ accounts: [a1, noWebsite], prospects: [p1, p2], accountAliases: [{ aliasKey: "acme|vn", accountId: a1.id }] });
    const t = exportTables(s1);
    const h = t[0]!.headers;
    const r = [...t[0]!.body[0]!] as Cell[];
    r[h.indexOf("Account key")] = null;
    r[h.indexOf("Key phụ (đã gộp)")] = null;
    r[h.indexOf("Company")] = "ACME";
    r[h.indexOf("Website")] = "acme-group.vn";
    r[h.indexOf("City")] = "Da Nang";
    (t[0]!.body as Cell[][]).push(r);
    // Beta (no website) matched by its stored key: a 1:1 write, the empty website is filled.
    (t[0]!.body as Cell[][])[1]![h.indexOf("Website")] = "beta.sg";
    const cs = ingestAppExport(t, { snapshot: s1, sourceLabel: "Import: export.xlsx" });
    expect(cs.accounts.create).toEqual([]);
    const upd = cs.accounts.update.find((u) => u.id === a1.id)!;
    expect(upd.set.website).toBeUndefined();
    expect(upd.set.company).toBeUndefined();
    expect(upd.set.city).toBe("Da Nang");
    const fields = cs.events.filter((e) => e.type === "field_conflict" && e.accountRef === a1.id).map((e) => (e.payload as { field: string }).field).sort();
    expect(fields).toEqual(["Company", "Website"]);
    expect(cs.accounts.update.find((u) => u.id === a2.id)?.set.website).toBe("beta.sg");
  });

  it("G4: a fallback match with an empty identity cell fills it (PY fills empty cells)", () => {
    const bare = acc({ company: "Gamma", country: "Vietnam", segment: "Direct client", region: "SEA" }, { key: "gamma|vn", ownStatus: "Target", status: "Target" });
    const s1 = snap({ accounts: [bare], prospects: [] });
    const t = exportTables(s1);
    const h = t[0]!.headers;
    (t[0]!.body as Cell[][])[0]![h.indexOf("Account key")] = null;
    (t[0]!.body as Cell[][])[0]![h.indexOf("Website")] = "gamma.vn";
    const cs = ingestAppExport(t, { snapshot: s1, sourceLabel: "Import: export.xlsx" });
    expect(cs.accounts.create).toEqual([]);
    expect(cs.accounts.update.find((u) => u.id === bare.id)?.set.website).toBe("gamma.vn");
    expect(cs.events.filter((e) => e.type === "field_conflict")).toEqual([]);
  });

  it("G4: a prospect matched by email (unknown prospect key) keeps its Full name / LinkedIn as conflicts; other columns map 1:1", () => {
    const t = exportTables(s0());
    const ph = t[1]!.headers;
    const row = (t[1]!.body as Cell[][])[0]!;
    row[ph.indexOf("Prospect key")] = "lan-old-key";
    row[ph.indexOf("Full name")] = "Lan Nguyen";
    row[ph.indexOf("Title")] = "CTO";
    const cs = run(t);
    const upd = cs.prospects.update.find((u) => u.id === p1.id)!;
    expect(upd.set.full_name).toBeUndefined();
    expect(upd.set.title).toBe("CTO");
    expect(cs.events).toContainEqual(expect.objectContaining({ type: "field_conflict", prospectRef: p1.id, payload: expect.objectContaining({ field: "Full name", incoming: "Lan Nguyen" }) }));
  });

  it("G4: an edited key whose name + country names several accounts is not guessed (PY keeps the last): a new account with a review against each", () => {
    // Two "Acme" accounts in Vietnam with other websites; an old export row (key acme.com) matches neither by key.
    const x = acc({ company: "Acme", website: "acme.io", country: "Vietnam", segment: "Direct client", region: "SEA", industry: "Banking" }, { key: "acme.io", ownStatus: "Target", status: "Target" });
    const y = acc({ company: "Acme", website: "acme.vn", country: "Vietnam", segment: "Direct client", region: "SEA", industry: "Retail" }, { key: "acme.vn", ownStatus: "Target", status: "Target" });
    const old = exportTables(s0());
    const h = old[0]!.headers;
    (old[0]!.body as Cell[][])[0]![h.indexOf("Industry")] = "Insurance";
    (old[0]!.body as Cell[][])[0]![h.indexOf("Key phụ (đã gộp)")] = null;
    const now = snap({ accounts: [x, y, a2], prospects: [p2] });
    const cs = ingestAppExport([old[0]!], { snapshot: now, sourceLabel: "Import: old-export.xlsx" });
    // Neither candidate receives the row's columns.
    expect(cs.accounts.update.filter((u) => u.id === x.id || u.id === y.id)).toEqual([]);
    expect(cs.accounts.create.map((a) => [a.fields.company, a.fields.industry])).toEqual([["Acme", "Insurance"]]);
    const pairs = cs.reviews.create.filter((r) => r.entity === "account");
    // Each candidate is paired with the new account (PY's similar-account reason when it finds the pair, else AMBIGUOUS_KEY_WHY).
    expect(pairs.map((r) => [r.a, r.b]).sort()).toEqual([[x.id, "tmp:acc:1"], [y.id, "tmp:acc:1"]].sort());
    expect(pairs.every((r) => r.reason === AMBIGUOUS_KEY_WHY || r.reason.startsWith("Cùng tên"))).toBe(true);
  });

  it("G4: an edited key with exactly one name + country candidate still matches it (no review)", () => {
    const x = acc({ company: "Acme", website: "acme.io", country: "Vietnam", segment: "Direct client", region: "SEA" }, { key: "acme.io", ownStatus: "Target", status: "Target" });
    const old = exportTables(s0());
    (old[0]!.body as Cell[][])[0]![old[0]!.headers.indexOf("Key phụ (đã gộp)")] = null;
    const cs = ingestAppExport([old[0]!], { snapshot: snap({ accounts: [x, a2], prospects: [p2] }), sourceLabel: "Import: old-export.xlsx" });
    expect(cs.accounts.create).toEqual([]);
    expect(cs.reviews.create.filter((r) => r.reason === AMBIGUOUS_KEY_WHY)).toEqual([]);
  });
  it("G4: with more candidates than PY's three similar-account reviews, every candidate still gets a review (AMBIGUOUS_KEY_WHY)", () => {
    const cands = ["acme.io", "acme.vn", "acme.asia", "acme.biz"].map((w) => acc({ company: "Acme", website: w, country: "Vietnam", segment: "Direct client", region: "SEA" }, { key: w, ownStatus: "Target", status: "Target" }));
    const old = exportTables(s0());
    (old[0]!.body as Cell[][])[0]![old[0]!.headers.indexOf("Key phụ (đã gộp)")] = null;
    const cs = ingestAppExport([old[0]!], { snapshot: snap({ accounts: [...cands, a2], prospects: [p2] }), sourceLabel: "Import: old-export.xlsx" });
    const pairs = cs.reviews.create.filter((r) => r.entity === "account");
    expect(pairs.map((r) => r.a).sort()).toEqual(cands.map((c) => c.id).sort());
    expect(pairs.filter((r) => r.reason === AMBIGUOUS_KEY_WHY)).toHaveLength(1);
  });
});
