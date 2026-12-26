// Deviation Register (PLAN §3.4) items that belong to gate G2: each test shows
// the engine differs from PY exactly as registered. D9, D10, D13 (service part),
// D14 (preview), D15 are gate G3. Also the locked_fields semantics of §3.4.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ChangeSet } from "@/domain/changeset";
import { D16_ALIAS_TAKEN_WHY, MergeDb } from "@/domain/engine/db";
import { capturePreFinalize, emitChangeSet } from "@/domain/engine/emit";
import { runEngine } from "@/domain/engine/index";
import { formatHistoryLine } from "@/domain/timeline";
import { DATA_FLAG_CONFLICT } from "@/domain/vocab";
import { MAP, acc, pro, snap, table } from "../../support/engine-fixtures";

type Ev = { type: string; accountRef: string; prospectRef: string | null; payload: Record<string, unknown> };
const events = (cs: ChangeSet) => cs.events as unknown as Ev[];
const ingest = (s: ReturnType<typeof snap>, headers: string[], rows: (string | number | null)[][], label = "S") =>
  runEngine({ snapshot: s, sourceLabel: label, tables: [table(MAP, headers, rows)], keepCandidates: true });

describe("D1 History → field_conflict events", () => {
  it("a disagreeing source is an event in the PY History format, and the Data flag comes from the events", () => {
    const a = acc({ company: "Acme", website: "acme.com", country: "Vietnam" }, { key: "acme.com" });
    const r = ingest(snap({ accounts: [a] }), ["Company", "Website", "Country"], [["Acme", "acme.com", "Japan"]]);
    const c = events(r.changeSet).filter((e) => e.type === "field_conflict");
    expect(c).toEqual([{ type: "field_conflict", accountRef: a.id, prospectRef: null, payload: { entity: "account", field: "Country", current: "Vietnam", incoming: "Japan", source: "S" } }]);
    expect(formatHistoryLine(c[0]!.payload as never)).toBe('Country: "Japan" (S) khác với "Vietnam"');
    expect(r.changeSet.accounts.update[0]!.set.data_flags).toEqual([DATA_FLAG_CONFLICT]);
    expect(ChangeSet.parse(r.changeSet)).toBeTruthy();
  });
  it("an identical (record, field, incoming, source) is not recorded twice — also when PY would (other current value)", () => {
    const a = acc({ company: "Acme", website: "acme.com", country: "Thailand" }, { key: "acme.com", dataFlags: [DATA_FLAG_CONFLICT] });
    const s0 = snap({ accounts: [a], conflicts: [{ accountId: a.id, prospectId: null, field: "Country", incoming: "Japan", source: "S" }] });
    const r = ingest(s0, ["Company", "Website", "Country"], [["Acme", "acme.com", "Japan"], ["Acme", "acme.com", "Japan"]]);
    // PY's History line would differ by its old value ("Thailand" now) and be written; the app keeps one event.
    expect(events(r.changeSet).filter((e) => e.type === "field_conflict")).toEqual([]);
  });
  it("a record whose only conflicts are older events still gets the Data flag (PY: History not empty)", () => {
    const a = acc({ company: "Acme", website: "acme.com", country: "Vietnam" }, { key: "acme.com" });
    const r = runEngine({ snapshot: snap({ accounts: [a], conflicts: [{ accountId: a.id, prospectId: null, field: "Industry", incoming: "x", source: "Migration" }] }), sourceLabel: "S" });
    expect(r.changeSet.accounts.update[0]!.set.data_flags).toEqual([DATA_FLAG_CONFLICT]);
  });
});

describe("D2 finalize defaults never touch a locked field; each change is an event", () => {
  it("defaults and recomputes Country, Business line, Account type, Segment, Region unless locked", () => {
    const open = acc({ company: "Open Co", website: "open.com.au", country: null, business_line: null, account_type: null, segment: null, region: null }, { key: "open.com.au" });
    const locked = acc({ company: "Locked Co", website: "locked.com.au", country: null, business_line: null, account_type: null, segment: null, region: null }, { key: "locked.com.au", lockedFields: ["country", "business_line", "account_type", "segment", "region"] });
    const r = runEngine({ snapshot: snap({ accounts: [open, locked] }), sourceLabel: "S" });
    expect(r.changeSet.accounts.update.find((u) => u.id === open.id)!.set).toMatchObject({ country: "Australia", business_line: "GEM", account_type: "Direct client", region: "ANZ", segment: "Chưa phân loại AU" });
    expect(r.changeSet.accounts.update.find((u) => u.id === locked.id)).toBeUndefined();
    const fc = events(r.changeSet).filter((e) => e.type === "field_changed" && e.accountRef === open.id);
    expect(fc.map((e) => [e.payload.field, e.payload.reason, e.payload.locked])).toContainEqual(["country", "derived", false]);
  });
});

describe("D3 Outcome defaults", () => {
  it("empty → Open / Not started by the rolled-up status; Not started → Open above Target; a locked outcome stays", () => {
    const a = acc({ company: "A", website: "a.com", outcome: null }, { key: "a.com" });
    const b = acc({ company: "B", website: "b.com", outcome: "Not started" }, { key: "b.com" });
    const c = acc({ company: "C", website: "c.com", outcome: "Not started" }, { key: "c.com", lockedFields: ["outcome"] });
    const pb = pro(b, { full_name: "P", email: "p@b.com" }, { key: "p@b.com", status: "Meeting" });
    const pc = pro(c, { full_name: "Q", email: "q@c.com" }, { key: "q@c.com", status: "Meeting" });
    const r = runEngine({ snapshot: snap({ accounts: [a, b, c], prospects: [pb, pc] }), sourceLabel: "S" });
    expect(r.changeSet.accounts.update.find((u) => u.id === a.id)!.set.outcome).toBe("Not started");
    expect(r.changeSet.accounts.update.find((u) => u.id === b.id)!.set.outcome).toBe("Open");
    expect(r.changeSet.accounts.update.find((u) => u.id === c.id)?.set.outcome).toBeUndefined();
    expect(events(r.changeSet)).toContainEqual({ type: "outcome_changed", accountRef: b.id, prospectRef: null, payload: { entity: "account", from: "Not started", to: "Open", locked: false } });
  });
});

describe("D4 import raises own_status and never sets last touch", () => {
  it("raises the own status (event, not locked), keeps last touch; a prospect's status does not raise own_status", () => {
    const a = acc({ company: "Acme", website: "acme.com", own_last_touch: "2026-01-01" }, { key: "acme.com" });
    const r = ingest(snap({ accounts: [a] }), ["Company", "Website", "Full name", "Email", "Status"], [["Acme", "acme.com", "Lan", "lan@acme.com", "Meeting booked"]]);
    const u = r.changeSet.accounts.update[0]!;
    expect(u.set.own_status).toBe("Meeting");
    expect(u.set.own_last_touch).toBeUndefined();
    expect(events(r.changeSet)).toContainEqual({ type: "status_changed", accountRef: a.id, prospectRef: null, payload: { entity: "account", from: "Target", to: "Meeting", locked: false } });
    const b = acc({ company: "Beta", website: "beta.com" }, { key: "beta.com" });
    const pb = pro(b, { full_name: "Q", email: "q@beta.com" }, { key: "q@beta.com", status: "Qualified Lead" });
    const r2 = runEngine({ snapshot: snap({ accounts: [b], prospects: [pb] }), sourceLabel: "S" });
    expect(r2.changeSet.accounts.update.find((x) => x.id === b.id)?.set.own_status).toBeUndefined();
  });
  it("a locked own status is not raised: field_conflict instead", () => {
    const a = acc({ company: "Acme", website: "acme.com" }, { key: "acme.com", lockedFields: ["own_status"] });
    const r = ingest(snap({ accounts: [a] }), ["Company", "Website", "Status"], [["Acme", "acme.com", "Qualified"]]);
    expect(r.changeSet.accounts.update[0]!.set.own_status).toBeUndefined();
    expect(events(r.changeSet)).toContainEqual(expect.objectContaining({ type: "field_conflict", payload: { entity: "account", field: "Status", current: "Target", incoming: "Qualified Lead", source: "S" } }));
  });
});

describe("D5 deterministic candidate order (seq) and the full candidate list", () => {
  it("visits candidates by seq whatever the snapshot order; keeps the full list; reviews take the first three", () => {
    const names = ["Nova Data One", "Nova Data Two", "Nova Data Three", "Nova Data Four", "Nova Data Five"];
    const accounts = names.map((n, i) => acc({ company: n, country: "Vietnam" }, { key: `${n.replace(/ /g, "").toLowerCase()}|vn`, seq: 50 - i }));
    const r = ingest(snap({ accounts }), ["Company", "Country"], [["Nova Data", "Vietnam"]]);
    const call = r.db.candidates[0]!;
    expect(call.list.map(([j]) => r.db.acc(j).seq)).toEqual([46, 47, 48, 49, 50]);
    expect(r.changeSet.reviews.create.map((x) => x.a)).toEqual([accounts[4]!.id, accounts[3]!.id, accounts[2]!.id]);
    const reversed = ingest(snap({ accounts: [...accounts].reverse() }), ["Company", "Country"], [["Nova Data", "Vietnam"]]);
    expect(reversed.changeSet.reviews.create.map((x) => x.a)).toEqual(r.changeSet.reviews.create.map((x) => x.a));
  });
});

describe("D6 integral numbers print without .0", () => {
  it("an employee count read as the number 250 stays '250' and its size band is 201-500 (PY: '250.0', 51-200)", () => {
    const r = ingest(snap({}), ["Company", "Employees"], [["Acme", 250]]);
    expect(r.changeSet.accounts.create[0]!.fields).toMatchObject({ employees_raw: "250", size_band: "201-500" });
  });
});

describe("D7 ckey is dead code and not ported", () => {
  it("no ckey in the domain or the engine", () => {
    for (const f of ["src/domain/keys.ts", "src/domain/engine/db.ts", "src/domain/engine/index.ts"]) {
      expect(readFileSync(path.resolve(import.meta.dirname, "../../..", f), "utf8")).not.toMatch(/\b(function|const|let)\s+ckey\b/);
    }
  });
});

describe("D8 reviews by record id; a No carries over to the record kept", () => {
  it("an existing pending pair is not suggested again even when its stored keys are stale", () => {
    const a = acc({ company: "Orion Data", country: "Vietnam" }, { key: "oriondata|vn" });
    const r1 = ingest(snap({ accounts: [a] }), ["Company", "Country"], [["Orion Data Labs", "Vietnam"]]);
    expect(r1.changeSet.reviews.create).toHaveLength(1);
    // Same pair later in the app as an existing review with old key text: dedup is by id (applies across merges, below).
    const b = acc({ company: "Orion Data Systems", country: "Vietnam" }, { key: "oriondatasystems|vn" });
    const c = acc({ company: "Orion Data Group", country: "Vietnam" }, { key: "oriondatagroup|vn" });
    const s0 = snap({ accounts: [a, b, c], reviews: [{ id: "00000003-0000-4000-8000-000000000009", entity: "account", aId: b.id, bId: c.id, aKey: "stale-1", bKey: "stale-2", decision: "no" }] });
    // Merge c into a (review Yes); b–c was answered No, so a later b–a suggestion is not made.
    const r2 = runEngine({ snapshot: s0, sourceLabel: "S", merges: [{ entity: "account", keepId: a.id, dropId: c.id, reviewId: null }] });
    const db = r2.db;
    const bId = [...db.accounts.values()].find((x) => x.ref === b.id)!.id;
    const aId = [...db.accounts.values()].find((x) => x.ref === a.id)!.id;
    db.addReview("Account", aId, bId, "Tên này là phần đầu của tên kia");
    const resolve = (ref: string) => (ref === c.id ? a.id : ref);
    expect(db.finalReviews(resolve, (x) => x)).toEqual([]);
    const fresh = new MergeDb(s0);
    fresh.addReview("Account", [...fresh.accounts.values()][0]!.id, [...fresh.accounts.values()][1]!.id, "x");
    expect(fresh.finalReviews((x) => x, (x) => x)).toHaveLength(1);
  });
});

describe("D11 no new 'Country suy luận' flag", () => {
  it("the engine adds no data flag but the conflict flag, and keeps existing ones", () => {
    const a = acc({ company: "Acme", website: "acme.com.au", country: null }, { key: "acme.com.au", dataFlags: ["Country suy luận"] });
    const b = acc({ company: "Beta", website: "beta.vn", country: null }, { key: "beta.vn" });
    const r = runEngine({ snapshot: snap({ accounts: [a, b] }), sourceLabel: "S" });
    const all = [...r.db.accounts.values()].map((x) => x.f["Data flag"]);
    expect(all).toEqual(["Country suy luận", ""]);
    expect(r.changeSet.accounts.update.find((u) => u.id === b.id)!.set.country).toBe("Vietnam");
  });
});

describe("D12 Last touch from the file: max rule, never into Notes, not when locked", () => {
  const headers = ["Company", "Website", "Full name", "Email", "Last touch"];
  it("raises account and prospect last touch to the later date; earlier or unreadable dates change nothing", () => {
    const a = acc({ company: "Acme", website: "acme.com", own_last_touch: "2026-02-01" }, { key: "acme.com" });
    const p = pro(a, { full_name: "Lan", email: "lan@acme.com", last_touch: null }, { key: "lan@acme.com" });
    const r = ingest(snap({ accounts: [a], prospects: [p] }), headers, [
      ["Acme", "acme.com", "Lan", "lan@acme.com", "15/03/2026"],
      ["Acme", "acme.com", "Lan", "lan@acme.com", "2026-01-01"],
      ["Acme", "acme.com", "Lan", "lan@acme.com", "soon"],
    ]);
    expect(r.changeSet.accounts.update[0]!.set.own_last_touch).toBe("2026-03-15");
    expect(r.changeSet.prospects.update[0]!.set.last_touch).toBe("2026-03-15");
    expect(JSON.stringify(r.changeSet)).not.toContain("Last touch:");
  });
  it("PY's mapping (no last_touch) puts the column in Notes instead — the registered difference", () => {
    const pyMap = { ...MAP };
    delete pyMap["Last touch"];
    const t = table(pyMap, headers, [["Acme", "acme.com", "Lan", "lan@acme.com", "2026-03-15"]]);
    const r = runEngine({ snapshot: snap({}), sourceLabel: "S", tables: [t] });
    expect(r.changeSet.prospects.create[0]!.fields.notes).toBe("[S] Last touch: 2026-03-15");
    expect(r.changeSet.accounts.create[0]!.fields.own_last_touch).toBeUndefined();
  });
  it("a locked last touch is kept and the file date recorded as a conflict", () => {
    const a = acc({ company: "Acme", website: "acme.com", own_last_touch: "2026-02-01" }, { key: "acme.com", lockedFields: ["own_last_touch"] });
    const r = ingest(snap({ accounts: [a] }), ["Company", "Website", "Last touch"], [["Acme", "acme.com", "2026-03-15"]]);
    expect(r.changeSet.accounts.update[0]!.set.own_last_touch).toBeUndefined();
    expect(events(r.changeSet)).toContainEqual(expect.objectContaining({ type: "field_conflict", payload: expect.objectContaining({ field: "Last touch", incoming: "2026-03-15" }) }));
  });
});

describe("D16 prospect aliases", () => {
  it("upsertProspect finds a prospect by an alias email / LinkedIn when no live record uses it; a live value wins", () => {
    const a = acc({ company: "Acme", website: "acme.com" }, { key: "acme.com" });
    const p = pro(a, { full_name: "Lan", email: "lan@acme.com" }, { key: "lan@acme.com" });
    const q = pro(a, { full_name: "Minh", email: "old@acme.com" }, { key: "old@acme.com" });
    const s0 = snap({ accounts: [a], prospects: [p, q], prospectAliases: [{ kind: "email", value: "lan.old@acme.com", prospectId: p.id }, { kind: "email", value: "old@acme.com", prospectId: p.id }, { kind: "li", value: "lan-li", prospectId: p.id }] });
    const r = ingest(s0, ["Company", "Website", "Email", "LinkedIn"], [
      ["Acme", "acme.com", "lan.old@acme.com", ""],
      ["Acme", "acme.com", "old@acme.com", ""],
      ["Acme", "acme.com", "", "https://linkedin.com/in/lan-li"],
    ]);
    expect(r.changeSet.rowRefs.map((x) => x.prospectRef)).toEqual([p.id, q.id, p.id]);
    expect(r.changeSet.prospects.create).toEqual([]);
  });
  it("a new prospect merged into an existing one leaves its differing email as an alias of the kept record (ChangeSet)", () => {
    const a = acc({ company: "Acme", website: "acme.com" }, { key: "acme.com" });
    const p = pro(a, { full_name: "Lan Tran", linkedin: "https://linkedin.com/in/lan-t", email: "lan@acme.com" }, { key: "li:lan-t" });
    const db = new MergeDb(snap({ accounts: [a], prospects: [p] }));
    const kept = db.prospects[0]!;
    const fresh = db.createProspect(kept.acc);
    fresh.f.LinkedIn = "https://www.linkedin.com/in/lan-t/";
    fresh.f.Email = "lan.home@acme.com";
    const pre = capturePreFinalize(db);
    const [merged, pmerged] = db.finalize();
    const cs = emitChangeSet({ db, rows: [], merged, pmerged, pre });
    expect(cs.summary.mergedProspects).toBe(1);
    expect(cs.prospects.create).toEqual([]);
    expect(cs.aliases.prospect).toEqual([{ kind: "email", value: "lan.home@acme.com", prospectRef: p.id }]);
    expect(cs.merges).toEqual([]);
  });
});

describe("D16 alias owned by another record", () => {
  it("a merge does not take an alias another prospect already owns (PLAN §3.3)", () => {
    const a = acc({ company: "Acme", website: "acme.com" }, { key: "acme.com" });
    const p = pro(a, { full_name: "Lan", email: "lan@acme.com" }, { key: "lan@acme.com" });
    const q = pro(a, { full_name: "Lan", email: "lan.old@acme.com" }, { key: "lan.old@acme.com" });
    const c = pro(a, { full_name: "Minh", email: "minh@acme.com" }, { key: "minh@acme.com" });
    const s0 = snap({ accounts: [a], prospects: [p, q, c], prospectAliases: [{ kind: "email", value: "lan.old@acme.com", prospectId: c.id }] });
    const r = runEngine({ snapshot: s0, sourceLabel: "S", merges: [{ entity: "prospect", keepId: p.id, dropId: q.id, reviewId: null }] });
    expect(r.db.prospectAliasesOf(r.db.prospects[0]!)).toEqual([]);
    expect(r.changeSet.aliases.prospect).toEqual([]);
    // C keeps it and the pair A–C goes to review (PLAN §3.3), not counted as a PY review.
    expect(r.changeSet.reviews.create).toEqual([expect.objectContaining({ entity: "prospect", a: p.id, b: c.id, reason: D16_ALIAS_TAKEN_WHY })]);
    expect(r.changeSet.summary.reviews).toBe(0);
  });
  it("a merged prospect's email that is another prospect's live email is a review, not an alias (G3, PLAN §3.3)", () => {
    const a = acc({ company: "Acme", website: "acme.com" }, { key: "acme.com" });
    const p = pro(a, { full_name: "Lan", linkedin: "https://linkedin.com/in/lan-a", email: "lan@acme.com" }, { key: "li:lan-a" });
    const q = pro(a, { full_name: "Lan", linkedin: "https://linkedin.com/in/lan-b", email: "shared@acme.com" }, { key: "li:lan-b" });
    const c = pro(a, { full_name: "Minh", linkedin: "https://linkedin.com/in/minh", email: "shared@acme.com" }, { key: "li:minh" });
    const r = runEngine({ snapshot: snap({ accounts: [a], prospects: [p, q, c] }), sourceLabel: "S", merges: [{ entity: "prospect", keepId: p.id, dropId: q.id, reviewId: null }] });
    expect(r.changeSet.aliases.prospect).toEqual([{ kind: "li", value: "lan-b", prospectRef: p.id }]);
    expect(r.changeSet.reviews.create).toEqual([expect.objectContaining({ entity: "prospect", a: p.id, b: c.id, reason: D16_ALIAS_TAKEN_WHY })]);
    // The pair is not proposed again once it is pending (D8 dedup by id).
    const again = runEngine({
      snapshot: snap({ accounts: [a], prospects: [p, q, c], reviews: [{ id: "00000009-0000-4000-8000-000000000001", entity: "prospect", aId: p.id, bId: c.id, aKey: "li:lan-a", bKey: "li:minh", decision: "pending" }] }),
      sourceLabel: "S",
      merges: [{ entity: "prospect", keepId: p.id, dropId: q.id, reviewId: null }],
    });
    expect(again.changeSet.reviews.create).toEqual([]);
  });
  it("a merged prospect's LinkedIn that is another prospect's live LinkedIn is a review, not an alias", () => {
    const a = acc({ company: "Acme", website: "acme.com" }, { key: "acme.com" });
    const b = acc({ company: "Beta", website: "beta.com" }, { key: "beta.com" });
    const p = pro(a, { full_name: "Lan", email: "lan@acme.com", linkedin: "https://linkedin.com/in/lan-p" }, { key: "li:lan-p" });
    const q = pro(a, { full_name: "Lan", email: "lan2@acme.com", linkedin: "https://linkedin.com/in/x-y" }, { key: "li:x-y" });
    const c = pro(b, { full_name: "Other", linkedin: "https://www.linkedin.com/in/X-Y/" }, { key: "li:x-y-c" });
    const r = runEngine({ snapshot: snap({ accounts: [a, b], prospects: [p, q, c] }), sourceLabel: "S", merges: [{ entity: "prospect", keepId: p.id, dropId: q.id, reviewId: null }] });
    expect(r.changeSet.aliases.prospect).toEqual([{ kind: "email", value: "lan2@acme.com", prospectRef: p.id }]);
    expect(r.changeSet.reviews.create.map((x) => [x.a, x.b, x.reason])).toEqual([[p.id, c.id, D16_ALIAS_TAKEN_WHY]]);
  });
});

describe("finalize merge order (PY 780-800, one pass in G3)", () => {
  it("every later record of a key merges into the first one, in record order across keys", () => {
    const a = acc({ company: "A1", website: "one.com" }, { key: "one.com", seq: 1 });
    const c = acc({ company: "C1", website: "two.com" }, { key: "two.com", seq: 2 });
    const b = acc({ company: "B1", website: "x.one.com" }, { key: "x.one.com", seq: 3 });
    const d = acc({ company: "D1", website: "two.com" }, { key: "two-old", seq: 4 });
    const e = acc({ company: "E1", website: "one.com" }, { key: "one-old", seq: 5 });
    // Websites are stored as root domains, so b's key is its host x.one.com: only d and e clash.
    const r = runEngine({ snapshot: snap({ accounts: [a, c, b, d, e] }), sourceLabel: "S" });
    expect(r.changeSet.merges.map((m) => [m.keep, m.drop])).toEqual([
      [c.id, d.id],
      [a.id, e.id],
    ]);
    const three = runEngine({ snapshot: snap({ accounts: [a, acc({ company: "A2", website: "one.com" }, { key: "k2", seq: 6, id: "00000001-0000-4000-8000-0000000000f1" }), e] }), sourceLabel: "S" });
    expect(three.changeSet.merges.map((m) => [m.keep, m.drop])).toEqual([
      [a.id, "00000001-0000-4000-8000-0000000000f1"],
      [a.id, e.id],
    ]);
  });
  it("prospect clashes merge into the first holder too, after the account loop", () => {
    const a = acc({ company: "Acme", website: "acme.com" }, { key: "acme.com" });
    const p = pro(a, { full_name: "Lan", email: "lan@acme.com" }, { key: "lan@acme.com" });
    const q = pro(a, { full_name: "Lan T", email: "LAN@acme.com" }, { key: "q-old" });
    const x = pro(a, { full_name: "L", email: "lan@acme.com" }, { key: "x-old" });
    const r = runEngine({ snapshot: snap({ accounts: [a], prospects: [p, q, x] }), sourceLabel: "S" });
    expect(r.changeSet.merges.map((m) => [m.entity, m.keep, m.drop])).toEqual([
      ["prospect", p.id, q.id],
      ["prospect", p.id, x.id],
    ]);
  });
});

describe("locked_fields (PLAN §3.4)", () => {
  it("import keeps a locked field, even empty, and records a conflict", () => {
    const a = acc({ company: "Acme", website: "acme.com", city: null, industry: "Software" }, { key: "acme.com", lockedFields: ["city", "industry"] });
    const r = ingest(snap({ accounts: [a] }), ["Company", "Website", "Location", "Industry"], [["Acme", "acme.com", "", "banking"]]);
    expect(r.changeSet.accounts.update[0]?.set.industry).toBeUndefined();
    expect(events(r.changeSet)).toContainEqual(expect.objectContaining({ type: "field_conflict", payload: expect.objectContaining({ field: "Industry", current: "Software" }) }));
    const db = new MergeDb(snap({ accounts: [a] }));
    const id = db.upsertAccount({ Company: "Acme", Website: "acme.com", City: "Hue" }, "S");
    expect(db.acc(id).f.City).toBeNull();
    expect(db.acc(id).conflicts).toContainEqual({ field: "City", current: "None", incoming: "Hue", source: "S" });
  });
  it("merge: a field locked on A keeps A's value even empty; a differing value locked on B is a conflict; locks are united", () => {
    const a = acc({ company: "Alpha", website: "alpha.com", city: null }, { key: "alpha.com", lockedFields: ["city"] });
    const b = acc({ company: "Alpha", website: null, city: "Hue", priority_tier: "T1" }, { key: "alpha|?", lockedFields: ["city", "priority_tier"] });
    const r = runEngine({ snapshot: snap({ accounts: [a, b] }), sourceLabel: "S", merges: [{ entity: "account", keepId: a.id, dropId: b.id, reviewId: null }] });
    const kept = r.db.accounts.values().next().value!;
    expect(kept.f.City).toBeNull();
    expect(kept.f["Priority / Tier"]).toBe("T1");
    expect([...kept.locked].sort()).toEqual(["city", "priority_tier"]);
    expect(kept.conflicts).toContainEqual(expect.objectContaining({ field: "City", incoming: "Hue" }));
    expect(r.changeSet.accounts.update[0]!.lockedFields).toEqual(["city", "priority_tier"]);
  });
  it("a locked Notes field takes no import note (conflict instead)", () => {
    const a = acc({ company: "Acme", website: "acme.com", notes: "mine" }, { key: "acme.com", lockedFields: ["notes"] });
    const r = ingest(snap({ accounts: [a] }), ["Company", "Website", "Notes"], [["Acme", "acme.com", "theirs"]]);
    expect(r.changeSet.accounts.update[0]?.set.notes).toBeUndefined();
    expect(events(r.changeSet)).toContainEqual(expect.objectContaining({ type: "field_conflict", payload: expect.objectContaining({ field: "Notes", incoming: "[S] theirs" }) }));
  });
});

describe("D18 notes of a company-LinkedIn row without a prospect stay on the account (user decision 26/12)", () => {
  it("PY drops them (pyCompat); the app keeps them; a row that does create a prospect is unchanged", () => {
    const s0 = snap({ accounts: [acc({ company: "Acme", website: "acme.com" }, { key: "acme.com" })] });
    const t = [table(MAP, ["Company", "Website", "LinkedIn", "Notes", "Extra"], [
      ["Acme", "acme.com", "https://www.linkedin.com/company/acme", "Met at expo", "x1"],
      ["Acme", "acme.com", "https://www.linkedin.com/in/lan", "Person note", "x2"],
    ])];
    const app = runEngine({ snapshot: s0, sourceLabel: "S", tables: t });
    const py = runEngine({ snapshot: s0, sourceLabel: "S", tables: t, pyCompat: true });
    const appA = [...app.db.accounts.values()][0]!;
    const pyA = [...py.db.accounts.values()][0]!;
    expect(appA.f.Notes).toBe("[S] Met at expo; Extra: x1");
    expect(pyA.f.Notes ?? "").not.toContain("Met at expo");
    expect(app.db.d18Notes).toEqual([{ acc: appA.id, line: "[S] Met at expo; Extra: x1" }]);
    // The second row created a prospect: its notes went to the prospect in both runs.
    expect(app.db.prospects[0]!.f.Notes).toBe(py.db.prospects[0]!.f.Notes);
    expect(app.changeSet.rowRefs.map((r) => r.prospectRef === null)).toEqual([true, false]);
  });
});

describe("D19 vice president is VP / Director / Head (user decision 26/12)", () => {
  it("blank Seniority + a vice-president title → VP in finalize; PY's rule (pyCompat) gives C-level", () => {
    const a = acc({ company: "Acme", website: "acme.com" }, { key: "acme.com" });
    const p = pro(a, { full_name: "Lan", email: "lan@acme.com", title: "Senior Vice President, Sales", seniority: null }, { key: "lan@acme.com" });
    expect(runEngine({ snapshot: snap({ accounts: [a], prospects: [p] }), sourceLabel: "S" }).db.prospects[0]!.f.Seniority).toBe("VP / Director / Head");
    expect(runEngine({ snapshot: snap({ accounts: [a], prospects: [p] }), sourceLabel: "S", pyCompat: true }).db.prospects[0]!.f.Seniority).toBe("C-level / Founder");
  });
});
