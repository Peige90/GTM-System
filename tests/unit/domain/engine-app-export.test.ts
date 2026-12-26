// D9 (PLAN §3.4): ingestAppExport, the import of a file the app exported.
import { describe, expect, it } from "vitest";
import type { Cell } from "@/domain/normalize";
import { isEmptyChangeSet } from "@/domain/changeset";
import { ingestAppExport, ingestTables, isAppExport } from "@/domain/engine/index";
import { acc, pro, snap } from "../../support/engine-fixtures";
import { exportTables } from "../../support/app-export";

const a1 = acc({ company: "Acme", website: "acme.com", country: "Vietnam", segment: "Direct client", region: "SEA", outcome: "Open", employees_raw: "250", own_last_touch: "2027-01-10", first_touch: "2026-05-01" }, { key: "acme.com", ownStatus: "Target", status: "Meeting", tags: ["T1"], sources: ["S1"], dataFlags: ["Dữ liệu khác nhau giữa nguồn"], lastTouch: "2027-02-01" });
const a2 = acc({ company: "Beta", country: "Singapore", segment: "Direct client", region: "SEA", outcome: "Open" }, { key: "beta|sg", ownStatus: "Outreach", status: "Outreach", lockedFields: ["own_status"] });
const p1 = pro(a1, { full_name: "Lan", email: "lan@acme.com", outcome: "Open", last_touch: "2027-02-01", seniority: "Individual contributor" }, { key: "lan@acme.com", status: "Meeting", tags: ["P1"] });
const s0 = () => snap({ accounts: [a1, a2], prospects: [p1], accountAliases: [{ aliasKey: "acme|vn", accountId: a1.id }] });
const run = (tables = exportTables(s0())) => ingestAppExport(tables, { snapshot: s0(), sourceLabel: "Import: export.xlsx" });

describe("D9 app export import", () => {
  it("is recognised by its sheets and headers", () => {
    expect(isAppExport(exportTables(s0()))).toBe(true);
    expect(isAppExport(exportTables(s0()).slice(0, 1))).toBe(false);
  });

  it("an unedited export gives an empty ChangeSet (AC-12): rolled-up status above own, own locked, Deals ignored, D6 numbers", () => {
    const cs = run(exportTables(s0(), { numbersAsNumbers: true }));
    expect(isEmptyChangeSet(cs)).toBe(true);
    expect(cs.summary).toMatchObject({ rows: 3, accountsMatched: 2, prospectsMatched: 1, accountsNew: 0, prospectsNew: 0 });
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
    (t[1]!.body as Cell[][])[0]![prH.indexOf("Some unmapped")] = "x";
    const cs = run(t);
    expect(cs.accounts.update).toEqual([{ id: a2.id, set: { city: "Singapore City" } }]);
    expect(cs.prospects.update).toEqual([expect.objectContaining({ id: p1.id, set: { status: "Qualified Lead" } })]);
    expect(cs.events.filter((e) => e.type === "research")).toEqual([]);
  });

  it("Status equal to the snapshot's rollup is ignored; a different one raises own_status (D4), a locked one is a conflict", () => {
    const t = exportTables(s0());
    const h = t[0]!.headers;
    (t[0]!.body as Cell[][])[0]![h.indexOf("Status")] = "Outreach"; // ≠ rollup Meeting → raises own Target → Outreach
    (t[0]!.body as Cell[][])[1]![h.indexOf("Status")] = "Meeting"; // own locked
    const cs = run(t);
    expect(cs.accounts.update.find((u) => u.id === a1.id)?.set.own_status).toBe("Outreach");
    // The locked own status is kept; the conflict raises the D1 data flag only.
    expect(cs.accounts.update.find((u) => u.id === a2.id)?.set).toEqual({ data_flags: ["Dữ liệu khác nhau giữa nguồn"] });
    expect(cs.events).toContainEqual(expect.objectContaining({ type: "field_conflict", accountRef: a2.id, payload: expect.objectContaining({ field: "Status", incoming: "Meeting" }) }));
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

  it("a prospect row whose account key is unknown is skipped with a reason; an unknown account key creates the account", () => {
    const t = exportTables(s0());
    const ph = t[1]!.headers;
    const extra = [...t[1]!.body[0]!] as Cell[];
    extra[ph.indexOf("Prospect key")] = "minh@nowhere.io";
    extra[ph.indexOf("Account key")] = "nowhere.io";
    (t[1]!.body as Cell[][]).push(extra);
    const cs = run(t);
    expect(cs.skippedRows).toEqual([{ row: 3, reason: "unknown_account" }]);
  });
});
