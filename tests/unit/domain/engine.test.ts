// MergeEngine unit tests (PLAN M3a): one block per ported PY function, then the
// ChangeSet contract. Deviations D1-D8, D11, D12, D16 are in engine-deviations.test.ts.
import { describe, expect, it } from "vitest";
import { ChangeSet } from "@/domain/changeset";
import { GENERIC, MergeDb, addListText } from "@/domain/engine/db";
import { checkInvariants, editFields, finalize, ingestRecords, ingestTables, mergeRecords, pyInboxLabel, runEngine } from "@/domain/engine/index";
import { fixedClock } from "@/domain/time";
import { MAP, acc, pro, snap, table } from "../../support/engine-fixtures";

const ctx = (snapshot: ReturnType<typeof snap>, mode: "standard" | "app-export" = "standard") => ({
  snapshot,
  sourceLabel: "Import: file.csv",
  clock: fixedClock("2026-12-24T05:00:00Z"),
  timeZone: "Asia/Ho_Chi_Minh",
  mode,
});
const H = ["Company", "Website", "Country", "Full name", "Title", "Email", "LinkedIn", "Status", "Notes"];
const rowOf = (r: Partial<Record<(typeof H)[number], string>>) => H.map((h) => r[h as keyof typeof r] ?? "");
const run = (snapshot: ReturnType<typeof snap>, rows: Partial<Record<(typeof H)[number], string>>[], headers = H) =>
  runEngine({ snapshot, sourceLabel: "Import: file.csv", tables: [table(MAP, headers, rows.map(rowOf))], keepCandidates: true });

describe("match_account (PY 506)", () => {
  const a = acc({ company: "Acme Robotics", website: "acme.com", country: "Vietnam" });
  const b = acc({ company: "Beta Labs", website: null, country: "Singapore" });
  const c = acc({ company: "Beta Labs", website: null, country: "Vietnam" });
  const db = new MergeDb(snap({ accounts: [a, b, c], accountAliases: [{ aliasKey: "gammaold|vn", accountId: a.id }, { aliasKey: "old-acme.com", accountId: a.id }] }));
  const id = (ref: string) => [...db.accounts.values()].find((x) => x.ref === ref)!.id;
  it("matches by host of the website or the email domain, and mail.<domain>", () => {
    expect(db.matchAccount({ Website: "https://www.acme.com/x" })).toEqual([id(a.id), "domain"]);
    expect(db.matchAccount({ _email: "x@acme.com" })).toEqual([id(a.id), "domain"]);
    expect(db.matchAccount({ Website: "mail.acme.com" })).toEqual([id(a.id), "domain"]);
  });
  it("matches a Key phụ alias (name|cc, and a bare domain alias)", () => {
    expect(db.matchAccount({ Company: "Gamma Old", Country: "Vietnam" })).toEqual([id(a.id), "key phụ"]);
    expect(db.matchAccount({ Company: "Gamma Old" })).toEqual([id(a.id), "key phụ"]);
    expect(db.matchAccount({ Website: "old-acme.com" })).toEqual([id(a.id), "domain"]);
  });
  it("matches by name + country, preferring the same country; same name with another domain is another company", () => {
    expect(db.matchAccount({ Company: "Beta Labs Pte Ltd", Country: "Vietnam" })).toEqual([id(c.id), "tên + country"]);
    // No country on the row: the first candidate wins (PY 523 needs `cc` to prefer a later one).
    expect(db.matchAccount({ Company: "Beta Labs" })).toEqual([id(b.id), "tên + country"]);
    expect(db.matchAccount({ Company: "Acme Robotics", Website: "other.com" })).toEqual([null, null]);
    expect(db.matchAccount({ Company: "Beta Labs", Country: "Japan" })).toEqual([null, null]);
  });
});

describe("similar_accounts (PY 531) and GENERIC (527)", () => {
  it("gives every reason, skips GENERIC one-word prefixes and names shorter than 3", () => {
    const base = acc({ company: "Orion Data Systems", website: "orion.com", country: "Vietnam" });
    const sub = acc({ company: "Orion Asia", website: "asia.orion.com", country: "Vietnam" });
    const sameOtherCountry = acc({ company: "Orion Data Systems", website: null, country: "Japan" });
    const sameOtherWeb = acc({ company: "Orion Data Systems", website: "oriondata.io", country: "Vietnam" });
    const typo = acc({ company: "Orion Data Sistems", website: null, country: "Vietnam" });
    const db = new MergeDb(snap({ accounts: [base, sub, sameOtherCountry, sameOtherWeb, typo] }), { keepCandidates: true });
    const id = (ref: string) => [...db.accounts.values()].find((x) => x.ref === ref)!.id;
    const [nid] = db.findOrCreate({ Company: "Orion Data" }, false);
    db.acc(nid).f.Country = "Vietnam";
    const out = db.similarAccountsAll(nid).map(([j, why]) => [db.acc(j).ref, why]);
    // sameOtherCountry: other country, so not a prefix candidate (PY 558).
    expect(out).toEqual([
      [base.id, "Tên này là phần đầu của tên kia"],
      [sameOtherWeb.id, "Tên này là phần đầu của tên kia"],
      [typo.id, "Tên này là phần đầu của tên kia"],
    ]);
    expect(db.similarAccountsAll(id(sub.id)).map(([j, why]) => [db.acc(j).ref, why])).toEqual([[base.id, "Cùng domain gốc orion.com (có thể là công ty con)"]]);
    const reasons = db.similarAccountsAll(id(base.id)).map(([j, why]) => [db.acc(j).ref, why]);
    expect(reasons).toContainEqual([sameOtherCountry.id, "Cùng tên, khác country (Vietnam / Japan)"]);
    expect(reasons).toContainEqual([sameOtherWeb.id, "Cùng tên, khác website (orion.com / oriondata.io)"]);
    expect(reasons).toContainEqual([typo.id, "Tên gần giống (có thể sai chính tả)"]);
    expect(db.candidates.length).toBe(3);
    const [short] = db.findOrCreate({ Company: "Ab" }, false);
    expect(db.similarAccountsAll(short)).toEqual([]);
    expect(GENERIC.has("cloud")).toBe(true);
    const g = new MergeDb(snap({ accounts: [acc({ company: "Cloud Nine Ventures" })] }));
    const [gid] = g.findOrCreate({ Company: "Cloud" }, false);
    expect(g.similarAccountsAll(gid)).toEqual([]);
    const [lid] = g.findOrCreate({ Company: "Cloudy" }, false);
    expect(g.similarAccountsAll(lid)).toEqual([]);
  });
});

describe("find_or_create (PY 568)", () => {
  it("creates an account with PY defaults and counts matches / new", () => {
    const a = acc({ company: "Known Co", website: "known.com" });
    const db = new MergeDb(snap({ accounts: [a] }));
    const [id, isNew] = db.findOrCreate({ Company: " New Co ", Website: "new.com" }, true);
    expect(isNew).toBe(true);
    expect(db.acc(id).f.Company).toBe("New Co");
    expect(db.acc(id).f.Status).toBe("Target");
    expect(db.acc(id).ref).toBe("tmp:acc:1");
    expect(db.findOrCreate({ Website: "known.com" }, true)[1]).toBe(false);
    expect(db.report).toMatchObject({ accNew: 1, accMatch: 1 });
  });
});

describe("upsert_account (PY 600)", () => {
  it("fills empty fields, records conflicts for HIST_FIELDS_A, notes for Why now / angle / next action, raises status, adds owner and source", () => {
    const a = acc({ company: "Acme", website: "acme.com", country: "Vietnam", industry: "Software", next_action: "Call" }, { ownStatus: "Outreach" });
    const db = new MergeDb(snap({ accounts: [a] }));
    const id = db.upsertAccount(
      { Company: "Acme", Website: "https://www.acme.com/x", Country: "Japan", Industry: "software", City: "Hanoi", "Next action": "Email", Status: "Meeting", "Owner / PIC": "Lan", Notes: "met" },
      "S1",
    );
    const x = db.acc(id);
    expect(x.f.City).toBe("Hanoi");
    expect(x.f.Country).toBe("Vietnam");
    expect(x.conflicts).toEqual([{ field: "Country", current: "Vietnam", incoming: "Japan", source: "S1" }]);
    expect(x.f.Notes).toBe("[S1] Next action: Email\n[S1] met");
    expect(x.own).toBe("Meeting");
    expect(x.f["Owner / PIC"]).toBe("Lan");
    expect(x.f.Sources).toBe("S1");
    db.upsertAccount({ Company: "Acme", Website: "acme.com", Status: "Outreach", "Owner / PIC": "Lan" }, "S2");
    expect(x.own).toBe("Meeting");
    expect(x.f["Owner / PIC"]).toBe("Lan");
    expect(x.f.Sources).toBe("S1; S2");
  });
  it("stores the root domain of a new website and indexes it", () => {
    const db = new MergeDb(snap({ accounts: [acc({ company: "Delta", website: null, country: "Vietnam" })] }));
    const id = db.upsertAccount({ Company: "Delta", Country: "Vietnam", Website: "https://shop.delta.vn/a" }, "S");
    expect(db.acc(id).f.Website).toBe("delta.vn");
    expect(db.matchAccount({ Website: "delta.vn" })[0]).toBe(id);
  });
});

describe("upsert_prospect (PY 626) and _create_prospect (667)", () => {
  const a = acc({ company: "Acme", website: "acme.com" });
  const other = acc({ company: "Other", website: "other.com" });
  const p1 = pro(a, { full_name: "Lan Tran", email: "lan@acme.com", linkedin: "https://linkedin.com/in/lan-t", title: "CTO" });
  const p2 = pro(a, { full_name: "Minh Le", email: null, linkedin: null });
  const p3 = pro(other, { full_name: "Hoa Pham", email: "hoa@other.com" });
  const fresh = () => new MergeDb(snap({ accounts: [a, other], prospects: [p1, p2, p3] }));
  const iidOf = (db: MergeDb, ref: string) => [...db.accounts.values()].find((x) => x.ref === ref)!.id;
  it("matches by LinkedIn, then email, then name on the account; returns null without a person", () => {
    const db = fresh();
    expect(db.upsertProspect(iidOf(db, a.id), { LinkedIn: "linkedin.com/in/LAN-T?x=1", Title: "CEO" }, "S")!.ref).toBe(p1.id);
    expect(db.upsertProspect(iidOf(db, a.id), { Email: "LAN@acme.com" }, "S")!.ref).toBe(p1.id);
    expect(db.upsertProspect(iidOf(db, a.id), { "Full name": "Minh  Le", Phone: "+84" }, "S")!.ref).toBe(p2.id);
    expect(db.upsertProspect(iidOf(db, a.id), { Title: "x" }, "S")).toBeNull();
    const p = db.prospects.find((x) => x.ref === p1.id)!;
    expect(p.conflicts).toEqual([{ field: "Title", current: "CTO", incoming: "CEO", source: "S" }]);
    expect(db.prospects.find((x) => x.ref === p2.id)!.f.Phone).toBe("+84");
    expect(db.report).toMatchObject({ proMatch: 3, proNew: 0 });
  });
  it("same name, same account, other email: a new prospect and a review", () => {
    const db = fresh();
    const p = db.upsertProspect(iidOf(db, a.id), { "Full name": "Lan Tran", Email: "lan2@acme.com" }, "S")!;
    expect(p.isNew).toBe(true);
    expect(db.reviews).toHaveLength(1);
    expect(db.reviews[0]).toMatchObject({ kind: "Prospect", why: "Cùng tên, cùng công ty nhưng LinkedIn/email khác" });
  });
  it("a LinkedIn that differs only by URL form is not a conflict; a person found on another account records a Company conflict", () => {
    const db = fresh();
    db.upsertProspect(iidOf(db, a.id), { LinkedIn: "https://www.linkedin.com/in/lan-t/", Email: "lan@acme.com" }, "S");
    expect(db.prospects.find((x) => x.ref === p1.id)!.conflicts).toEqual([]);
    const q = db.upsertProspect(iidOf(db, a.id), { Email: "hoa@other.com", Status: "Meeting" }, "S")!;
    expect(q.ref).toBe(p3.id);
    expect(q.conflicts).toEqual([{ field: "Company", current: "Other", incoming: "Acme", source: "S" }]);
    expect(q.f.Status).toBe("Meeting");
  });
});

describe("finalize (PY 776-856)", () => {
  it("auto-merges key collisions (the earlier record is kept) and emits merged events", () => {
    const a = acc({ company: "Acme", website: "acme.com", country: "Vietnam", notes: "A note" }, { key: "acme.com" });
    const b = acc({ company: "Acme Vietnam", website: "https://acme.com", country: null, industry: "Software", notes: "B note" }, { key: "acmevietnam|?" });
    const r = runEngine({ snapshot: snap({ accounts: [a, b] }), sourceLabel: "S" });
    expect(r.changeSet.merges).toEqual([{ entity: "account", keep: a.id, drop: b.id, reason: "auto_key", reviewId: null }]);
    expect(r.changeSet.summary.mergedAccounts).toBe(1);
    const kept = r.db.accounts.values().next().value!;
    expect(kept.f.Industry).toBe("Software");
    expect(kept.f.Notes).toBe('A note\nB note\n[Gộp] Tự gộp vì trùng key: đã gộp "Acme Vietnam" (key cũ acmevietnam|?) vào account này.');
    expect(kept.conflicts).toEqual([
      { field: "Company", current: "Acme", incoming: "Acme Vietnam", source: 'Gộp từ "Acme Vietnam"' },
      { field: "Website", current: "acme.com", incoming: "https://acme.com", source: 'Gộp từ "Acme Vietnam"' },
    ]);
    // PY 743-745 adds account_key(B) recomputed at merge time, which equals A's key here: no Key phụ.
    expect(kept.f["Key phụ (đã gộp)"]).toBeNull();
    const merged = r.changeSet.events.find((e) => e.type === "merged") as unknown as { payload: Record<string, unknown> };
    expect(merged.payload).toMatchObject({ entity: "account", droppedId: b.id, droppedKey: "acmevietnam|?", reason: "auto_key" });
  });
  it("auto-merges prospects with the same key", () => {
    const a = acc({ company: "Acme", website: "acme.com" });
    const p = pro(a, { full_name: "Lan", email: "lan@acme.com" });
    const q = pro(a, { full_name: "Lan T", email: "LAN@acme.com", title: "CTO" });
    const r = runEngine({ snapshot: snap({ accounts: [a], prospects: [p, q] }), sourceLabel: "S" });
    expect(r.changeSet.merges).toEqual([{ entity: "prospect", keep: p.id, drop: q.id, reason: "auto_key", reviewId: null }]);
    expect(r.db.prospects[0]!.f.Title).toBe("CTO");
  });
  it("recomputes keys and updates the stored key", () => {
    const a = acc({ company: "Acme", website: "acme.com" }, { key: "stale" });
    const r = runEngine({ snapshot: snap({ accounts: [a] }), sourceLabel: "S" });
    expect(r.changeSet.accounts.update[0]).toMatchObject({ id: a.id, key: "acme.com" });
  });
});

describe("merge_accounts (PY 714) and merge_prospects (PY 753) through mergeRecords", () => {
  it("keeps A's values, fills empty ones from B, merges lists, notes, status, touches; moves prospects", () => {
    const a = acc({ company: "Alpha", website: "alpha.com", first_touch: "2026-03-01", own_last_touch: "2026-03-01", owner_pic: "Lan" }, { ownStatus: "Outreach", sources: ["S1"], tags: ["T1"] });
    const b = acc({ company: "Alpha Two", website: null, city: "Hue", first_touch: "2026-01-01", own_last_touch: "2026-05-01", owner_pic: "Minh; Lan" }, { key: "alphatwo|?", ownStatus: "Meeting", sources: ["S2", "S1"], tags: ["T2"] });
    const pb = pro(b, { full_name: "Hoa", email: "hoa@x.com" });
    const cs = mergeRecords("account", a.id, b.id, "00000003-0000-4000-8000-000000000001", ctx(snap({ accounts: [a, b], prospects: [pb] })));
    expect(ChangeSet.parse(cs)).toBeTruthy();
    expect(cs.merges).toEqual([{ entity: "account", keep: a.id, drop: b.id, reason: "review", reviewId: "00000003-0000-4000-8000-000000000001" }]);
    const u = cs.accounts.update.find((x) => x.id === a.id)!;
    expect(u.set).toMatchObject({ city: "Hue", first_touch: "2026-01-01", own_last_touch: "2026-05-01", owner_pic: "Lan; Minh", own_status: "Meeting", sources: ["S1", "S2"] });
    expect(cs.prospects.update).toContainEqual(expect.objectContaining({ id: pb.id, accountRef: a.id }));
    // PY 743: account_key(B) at merge time ≠ key(A), so it becomes an alias — listed explicitly (applyChangeSet derives none).
    expect(cs.aliases.account).toEqual([{ aliasKey: "alphatwo|?", accountRef: a.id, reason: "merge" }]);
  });
  it("an import that gives an existing account the website of another auto-merges them and adds no alias (PY 743-745)", () => {
    const corp = acc({ company: "Acme Corp", website: "acme.com", country: "Vietnam" }, { key: "acme.com" });
    const acme = acc({ company: "Acme", website: null, country: "Vietnam" }, { key: "acme|vn" });
    const r = run(snap({ accounts: [corp, acme] }), [{ Company: "Acme", Country: "Vietnam", Website: "https://shop.acme.com" }]);
    expect(r.changeSet.rowRefs).toEqual([{ row: 0, accountRef: corp.id, prospectRef: null }]);
    expect(r.changeSet.merges).toEqual([{ entity: "account", keep: corp.id, drop: acme.id, reason: "auto_key", reviewId: null }]);
    expect(r.db.accounts.values().next().value!.f["Key phụ (đã gộp)"]).toBeNull();
    expect(r.changeSet.aliases.account).toEqual([]);
  });
  it("prospect merge (review) moves LinkedIn/email of B as aliases (D16 derived by applyChangeSet) and merges title history", () => {
    const a = acc({ company: "Acme", website: "acme.com" });
    const p = pro(a, { full_name: "Lan", email: "lan@acme.com", title: "CTO" });
    const q = pro(a, { full_name: "Lan", email: "lan.old@acme.com", title: "CEO" });
    const r = runEngine({ snapshot: snap({ accounts: [a], prospects: [p, q] }), sourceLabel: "S", merges: [{ entity: "prospect", keepId: p.id, dropId: q.id, reviewId: null }] });
    expect(r.db.prospects[0]!.conflicts).toEqual([
      { field: "Title", current: "CTO", incoming: "CEO", source: "Gộp" },
      { field: "Email", current: "lan@acme.com", incoming: "lan.old@acme.com", source: "Gộp" },
    ]);
    expect(r.db.prospectAliasesOf(r.db.prospects[0]!)).toEqual([{ kind: "email", value: "lan.old@acme.com" }]);
  });
});

describe("ingest_file (PY 877-954)", () => {
  it("company from the email domain; rows without a company are skipped with a reason (D14)", () => {
    const r = run(snap({}), [{ "Full name": "Lan", Email: "lan@newco.vn" }, { "Full name": "Minh", Email: "minh@gmail.com" }]);
    expect(r.changeSet.accounts.create[0]!.fields.company).toBe("newco.vn");
    expect(r.changeSet.accounts.create[0]!.fields.website).toBe("newco.vn");
    expect(r.changeSet.skippedRows).toEqual([{ row: 1, reason: "missing_company" }]);
    expect(r.changeSet.summary).toMatchObject({ rows: 2, skipped: 1, accountsNew: 1, prospectsNew: 1 });
  });
  it("ESG from segment / business line (word boundary), GEM/ESG business line, type and location extras", () => {
    const headers = ["Company", "Segment", "Business line", "Type", "Location", "Country"];
    const t = table(MAP, headers, [
      ["Green One", "ESG reporting", "", "Reseller", "Hanoi", "Vietnam"],
      ["Green Two", "esgx", "gem", "Partner", "", ""],
    ]);
    const r = runEngine({ snapshot: snap({}), sourceLabel: "S", tables: [t] });
    const [one, two] = r.changeSet.accounts.create;
    expect(one!.fields.business_line).toBe("ESG");
    expect(one!.fields.notes).toBe("[S] Type: Reseller; Location: Hanoi");
    expect(two!.fields.business_line).toBe("GEM");
    expect(two!.fields.account_type).toBe("Partner");
  });
  it("has_person keeps PY precedence: an email-only person column makes no prospect; a company LinkedIn URL still counts as a person", () => {
    const emailOnly = runEngine({ snapshot: snap({}), sourceLabel: "S", tables: [table(MAP, ["Company", "Email"], [["Acme", "a@acme.com"]])] });
    expect(emailOnly.changeSet.prospects.create).toEqual([]);
    // PY 907-909 keeps `li` after moving it to company_linkedin, so the row "has a person": the notes go to the
    // prospect path, and upsert_prospect returns at once (no name, no /in/ slug, no email) — PY drops the notes;
    // the app keeps them on the account (D18, user decision 26/12).
    const tables = [table(MAP, ["Company", "LinkedIn", "Email", "Notes"], [["Acme", "https://linkedin.com/company/acme", "", "hello"]])];
    const li = runEngine({ snapshot: snap({}), sourceLabel: "S", tables });
    expect(li.changeSet.accounts.create[0]!.fields.linkedin_company).toBe("https://linkedin.com/company/acme");
    expect(li.changeSet.accounts.create[0]!.fields.notes).toBe("[S] hello");
    expect(runEngine({ snapshot: snap({}), sourceLabel: "S", tables, pyCompat: true }).changeSet.accounts.create[0]!.fields.notes).toBeUndefined();
    expect(li.changeSet.prospects.create).toEqual([]);
    expect(li.changeSet.rowRefs).toEqual([{ row: 0, accountRef: "tmp:acc:1", prospectRef: null }]);
  });
  it("unmapped columns go to Notes (not '#', No., STT, Unnamed, ColumnN), on the prospect when the row has a person", () => {
    const headers = ["#", "STT", "Unnamed: 3", "Column7", "Company", "Full name", "Notes", "Remark x"];
    const r = runEngine({ snapshot: snap({}), sourceLabel: "S", tables: [table(MAP, headers, [["1", "2", "u", "c", "Acme", "Lan", "hello", "keep me"]])] });
    expect(r.changeSet.accounts.create[0]!.fields.notes).toBeUndefined();
    expect(r.changeSet.prospects.create[0]!.fields.notes).toBe("[S] hello; Remark x: keep me");
  });
  it("first + last name make the full name; status text maps to a status", () => {
    const t = table(MAP, ["Company", "First name", "Last name", "Status"], [["Acme", "Lan", "Tran", "Meeting booked"]]);
    const r = runEngine({ snapshot: snap({}), sourceLabel: "S", tables: [t] });
    expect(r.changeSet.prospects.create[0]!.fields.full_name).toBe("Lan Tran");
    expect(r.changeSet.prospects.create[0]!.fields.status).toBe("Meeting");
    expect(r.changeSet.accounts.create[0]!.fields.own_status).toBe("Meeting");
  });
  it("several tables: the sheet name is appended to the source label (PY 894); pyInboxLabel (882-891)", () => {
    const t1 = table(MAP, ["Company"], [["Acme"]], "Sheet A");
    const t2 = table(MAP, ["Company", "Source"], [["Beta"], ["Gamma", "Claude"]], "Sheet B");
    const label = pyInboxLabel("research.xlsx", [t1, t2], "2026-12-23");
    expect(label).toBe("Inbox › research.xlsx (Claude, 23/12/2026)");
    expect(pyInboxLabel("gpt_list.csv", [t1], "2026-12-23")).toBe("Inbox › gpt_list.csv (ChatGPT, 23/12/2026)");
    expect(pyInboxLabel("list.csv", [t1], "2026-12-23")).toBe("Inbox › list.csv (23/12/2026)");
    const r = runEngine({ snapshot: snap({}), sourceLabel: label, tables: [t1, t2] });
    expect(r.changeSet.accounts.create.map((a) => a.fields.sources)).toEqual([[`${label} › Sheet A`], [`${label} › Sheet B`], [`${label} › Sheet B`]]);
  });
  it("ingestRecords (header-keyed rows) equals ingestTables; an app export is refused there (D9 has its own function)", () => {
    const s0 = snap({ accounts: [acc({ company: "Acme", website: "acme.com" })] });
    const viaRecords = ingestRecords([{ Company: "Acme", Website: "acme.com", Notes: "x" }, { Company: "New" }], { Company: "company", Website: "website", Notes: "notes" }, ctx(s0));
    const viaTables = ingestTables([table(MAP, ["Company", "Website", "Notes"], [["Acme", "acme.com", "x"], ["New", null, null]])], ctx(s0));
    expect(viaRecords).toEqual(viaTables);
    expect(() => ingestRecords([], {}, ctx(s0, "app-export"))).toThrow(/D9/);
  });
});

describe("ChangeSet of a run", () => {
  it("is Zod-valid; rowRefs point at the record kept after finalize; a new record merged away is never created", () => {
    const a = acc({ company: "Eta", website: "eta.com", country: "Vietnam" }, { key: "eta.com" });
    const pa = pro(a, { full_name: "Kim Ho" }, { key: "kimho@eta.com" });
    // A subdomain under a new name: PY stores the root domain → key collision with Eta → auto-merge.
    const r = run(snap({ accounts: [a], prospects: [pa] }), [
      { Company: "Eta Blog", Website: "https://blog.eta.com/x", "Full name": "Kim Ho" },
      { Company: "Brand New", Email: "x@brandnew.io" },
    ]);
    expect(ChangeSet.parse(r.changeSet)).toBeTruthy();
    expect(r.changeSet.merges).toEqual([]);
    expect(r.changeSet.accounts.create.map((x) => x.ref)).toEqual(["tmp:acc:2"]);
    expect(r.changeSet.prospects.create.map((x) => [x.ref, x.accountRef])).toEqual([["tmp:pro:2", "tmp:acc:2"]]);
    expect(r.changeSet.rowRefs).toEqual([
      { row: 0, accountRef: a.id, prospectRef: pa.id },
      { row: 1, accountRef: "tmp:acc:2", prospectRef: "tmp:pro:2" },
    ]);
    expect(r.changeSet.aliases.account).toEqual([]);
    expect(r.changeSet.summary).toMatchObject({ accountsNew: 2, mergedAccounts: 1, mergedProspects: 1 });
    expect(r.changeSet.events.filter((e) => e.type === "merged")).toEqual([]);
  });
  it("finalize on a consistent snapshot is empty (migration fixed point)", () => {
    const a = acc({ company: "Acme", website: "acme.com", country: "Vietnam", region: "SEA", segment: "Chưa phân loại VN" }, { key: "acme.com" });
    a.fields.segment = "Software VN";
    const cs = finalize(ctx(snap({ accounts: [a] })));
    expect(cs.accounts.update.filter((u) => Object.keys(u.set).length)).toEqual([]);
  });
});

describe("editFields (D13 step 1 / step 2, engine part)", () => {
  const a = acc({ company: "Acme", website: "acme.com" }, { key: "acme.com" });
  const b = acc({ company: "Beta", website: "beta.com" }, { key: "beta.com" });
  it("without confirmation a key collision returns KeyCollision and nothing else", () => {
    const r = editFields("account", b.id, { website: "acme.com" }, {}, ctx(snap({ accounts: [a, b] })));
    expect(r).toEqual({ kind: "key_collision", withId: a.id, withLabel: "Acme", dataVersion: 7, prospects: [] });
  });
  it("with confirmation merges the edited record into the other and re-applies the patch, locked", () => {
    const r = editFields("account", b.id, { website: "acme.com", city: "Hue" }, { confirmMergeWith: a.id }, ctx(snap({ accounts: [a, b] })));
    if ("kind" in r) throw new Error("expected a ChangeSet");
    expect(r.merges).toEqual([{ entity: "account", keep: a.id, drop: b.id, reason: "edit_collision", reviewId: null }]);
    const u = r.accounts.update.find((x) => x.id === a.id)!;
    expect(u.set.city).toBe("Hue");
    expect(u.lockedFields).toEqual(["city", "website"]);
    expect(r.events).toContainEqual(expect.objectContaining({ type: "field_changed", payload: expect.objectContaining({ field: "city", locked: true, reason: "edit" }) }));
  });
  it("a plain edit locks the field and records a locked change", () => {
    const r = editFields("account", a.id, { own_status: "Meeting" }, {}, ctx(snap({ accounts: [a, b] })));
    if ("kind" in r) throw new Error("expected a ChangeSet");
    expect(r.accounts.update[0]).toMatchObject({ id: a.id, lockedFields: ["own_status"] });
    expect(r.events).toContainEqual(expect.objectContaining({ type: "status_changed", payload: expect.objectContaining({ to: "Meeting", locked: true }) }));
  });
});

describe("aliases already stored are never re-emitted", () => {
  it("an account's own aliases and the aliases of a merged account are not in the ChangeSet (applyChangeSet re-points them)", () => {
    const a = acc({ company: "Alpha", website: "alpha.com" }, { key: "alpha.com" });
    const b = acc({ company: "Beta", website: "beta.com" }, { key: "beta.com" });
    const s0 = snap({ accounts: [a, b], accountAliases: [{ aliasKey: "alphaold|vn", accountId: a.id }, { aliasKey: "betaold|vn", accountId: b.id }] });
    expect(runEngine({ snapshot: s0, sourceLabel: "S" }).changeSet.aliases.account).toEqual([]);
    const m = runEngine({ snapshot: s0, sourceLabel: "S", merges: [{ entity: "account", keepId: a.id, dropId: b.id, reviewId: null }] });
    expect(m.db.accounts.values().next().value!.f["Key phụ (đã gộp)"]).toBe("alphaold|vn; beta.com; betaold|vn");
    expect(m.changeSet.aliases.account).toEqual([{ aliasKey: "beta.com", accountRef: a.id, reason: "merge" }]);
  });
});

describe("editFields: touched account and cascaded prospect collisions (D13)", () => {
  it("an edited account is touched: finalize recomputes its Region / Segment unless locked", () => {
    const a = acc({ company: "Acme", website: "acme.vn", country: "Australia", region: "ANZ", segment: "Software AU", industry: "Software" }, { key: "acme.vn" });
    const r = editFields("account", a.id, { country: "Vietnam" }, {}, ctx(snap({ accounts: [a] })));
    if ("kind" in r) throw new Error("expected a ChangeSet");
    expect(r.accounts.update[0]!.set).toMatchObject({ country: "Vietnam", region: "SEA" });
    const locked = { ...a, lockedFields: ["region"] };
    const r2 = editFields("account", a.id, { city: "Hue" }, {}, ctx(snap({ accounts: [locked] })));
    if ("kind" in r2) throw new Error("expected a ChangeSet");
    expect(r2.accounts.update[0]!.set.region).toBeUndefined();
  });
  it("an account key change that re-keys a prospect onto another's key returns KEY_COLLISION with the prospect ids", () => {
    const a = acc({ company: "Acme", website: null, country: "Vietnam" }, { key: "acme|vn" });
    const p = pro(a, { full_name: "Lan" }, { key: "lan@acme|vn" });
    const c = acc({ company: "Other", website: "other.com" }, { key: "other.com" });
    const q = pro(c, { full_name: "Lan Tran", email: "lan@acme.com" }, { key: "lan@acme.com" });
    const s0 = snap({ accounts: [a, c], prospects: [p, q] });
    const r = editFields("account", a.id, { website: "acme.com" }, {}, ctx(s0));
    expect(r).toEqual({ kind: "key_collision", withId: q.id, withLabel: "Lan Tran", dataVersion: 7, prospects: [{ id: p.id, withId: q.id }] });
    const ok = editFields("account", a.id, { website: "acme.com" }, { confirmProspectMerges: [p.id] }, ctx(s0));
    if ("kind" in ok) throw new Error("expected a ChangeSet");
    expect(ok.merges).toEqual([{ entity: "prospect", keep: q.id, drop: p.id, reason: "edit_collision", reviewId: null }]);
  });
  it("an account merge confirmed in step 2 still asks before merging the prospects it brings together", () => {
    const corp = acc({ company: "Acme Corp", website: "acme.com" }, { key: "acme.com" });
    const q = pro(corp, { full_name: "Lan" }, { key: "lan@acme.com" });
    const a = acc({ company: "Acme", website: null, country: "Vietnam" }, { key: "acme|vn" });
    const p = pro(a, { full_name: "Lan" }, { key: "lan@acme|vn" });
    const s0 = snap({ accounts: [corp, a], prospects: [q, p] });
    const step1 = editFields("account", a.id, { website: "acme.com" }, {}, ctx(s0));
    expect(step1).toEqual({ kind: "key_collision", withId: corp.id, withLabel: "Acme Corp", dataVersion: 7, prospects: [{ id: p.id, withId: q.id }] });
    expect(editFields("account", a.id, { website: "acme.com" }, { confirmMergeWith: corp.id }, ctx(s0))).toMatchObject({ kind: "key_collision" });
    const step2 = editFields("account", a.id, { website: "acme.com" }, { confirmMergeWith: corp.id, confirmProspectMerges: [p.id] }, ctx(s0));
    if ("kind" in step2) throw new Error("expected a ChangeSet");
    expect(step2.merges).toEqual([
      { entity: "account", keep: corp.id, drop: a.id, reason: "edit_collision", reviewId: null },
      { entity: "prospect", keep: q.id, drop: p.id, reason: "edit_collision", reviewId: null },
    ]);
    expect(step2.summary.mergedProspects).toBe(0);
  });
});

describe("checkInvariants", () => {
  it("counts duplicate and stale keys, orphans and alias collisions without values", () => {
    const a = acc({ company: "Acme", website: "acme.com" }, { key: "acme.com" });
    const b = acc({ company: "Beta", website: null, country: "Vietnam" }, { key: "old-key" });
    const ok = checkInvariants(snap({ accounts: [a, b], accountAliases: [{ aliasKey: "x|vn", accountId: a.id }] }));
    expect(ok).toEqual({ ok: true, counts: expect.objectContaining({ staleAccountKeys: 1, duplicateAccountKeys: 0, aliasOnLiveKey: 0 }) });
    const bad = checkInvariants(snap({ accounts: [a, b], accountAliases: [{ aliasKey: "acme.com", accountId: b.id }] }));
    expect(bad.ok).toBe(false);
    expect(bad.counts.aliasOnLiveKey).toBe(1);
    const c = acc({ company: "Gamma", website: "gamma.com", own_last_touch: "2026-01-01" }, { key: "gamma.com", ownStatus: "Outreach", status: "Outreach", lastTouch: "2026-01-01" });
    const pc = pro(c, { full_name: "P", email: "p@gamma.com", last_touch: "2026-02-01" }, { key: "p@gamma.com", status: "Meeting" });
    const stale = checkInvariants(snap({ accounts: [c], prospects: [pc] }));
    expect(stale).toEqual({ ok: false, counts: expect.objectContaining({ rollupStatusMismatch: 1, rollupLastTouchMismatch: 1 }) });
    const fixed = checkInvariants(snap({ accounts: [{ ...c, status: "Meeting", lastTouch: "2026-02-01" }], prospects: [pc] }));
    expect(fixed.ok).toBe(true);
    const orphan = checkInvariants(snap({ accounts: [a], prospects: [pro(b, { full_name: "X" })] }));
    expect(orphan).toEqual({ ok: false, counts: expect.objectContaining({ orphanProspects: 1 }) });
  });
});

describe("PY boundary rules (each kills one engine mutant of parity:mutations)", () => {
  it("match_account: without countries on either side the first candidate stays (PY 523 `ac == cc and cc`)", () => {
    const x = acc({ company: "Twin Co", country: null });
    const y = acc({ company: "Twin Co", country: null });
    const db = new MergeDb(snap({ accounts: [x, y] }));
    expect(db.acc(db.matchAccount({ Company: "Twin Co" })[0]!).ref).toBe(x.id);
  });
  it("similar_accounts boundaries: names of 2 characters, one-token prefixes under 5, ratio exactly 0.9, names under 6", () => {
    // Fuzzy cases share one website so the other name is a candidate (same root, same host: PY 553 does not fire).
    const pairs: [string, string, string | null, boolean][] = [
      ["Qx", "QX", null, false], // len(nn) < 3: no suggestion even for the same name on another website
      ["Nova", "Nova Data", null, false], // one-token prefix "nova" is shorter than 5
      ["Novas", "Novas Data", "Tên này là phần đầu của tên kia", false],
      ["Abcdefghij", "Abcdefghix", "Tên gần giống (có thể sai chính tả)", true], // ratio exactly 0.9
      ["Abcde", "Abcdex", null, true], // ratio 0.909 but the shorter name has 5 characters
    ];
    for (const [neu, old, why, shared] of pairs) {
      const b = acc({ company: old, website: shared ? "shared.test" : `${old.length}-old.test`, country: "Vietnam" });
      const db = new MergeDb(snap({ accounts: [b] }));
      // Created under another country (else "Qx" would match "QX" by name), then moved to the same country.
      const [id, created] = db.findOrCreate({ Company: neu, Country: "Japan" }, false);
      expect(created).toBe(true);
      db.acc(id).f.Country = "Vietnam";
      db.acc(id).f.Website = shared ? "shared.test" : "other-new.test";
      expect(db.similarAccountsAll(id).map(([, w]) => w)).toEqual(why ? [why] : []);
    }
  });
  it("add_note keeps one copy of the same note; same name with another LinkedIn is a new prospect", () => {
    const a = acc({ company: "Acme", website: "acme.com" }, { key: "acme.com" });
    const p = pro(a, { full_name: "Lan Tran", linkedin: "https://linkedin.com/in/lan-a" }, { key: "li:lan-a" });
    const r = run(snap({ accounts: [a], prospects: [p] }), [
      { Company: "Acme", Website: "acme.com", Notes: "same" },
      { Company: "Acme", Website: "acme.com", Notes: "same" },
      { Company: "Acme", Website: "acme.com", "Full name": "Lan Tran", LinkedIn: "linkedin.com/in/lan-b" },
    ]);
    expect(r.db.accounts.values().next().value!.f.Notes).toBe("[Import: file.csv] same");
    expect(r.changeSet.prospects.create).toHaveLength(1);
    expect(r.changeSet.reviews.create.map((x) => x.reason)).toEqual(["Cùng tên, cùng công ty nhưng LinkedIn/email khác"]);
  });
  it("prospect merge: a differing LinkedIn of B becomes an alias of A (D16)", () => {
    const a = acc({ company: "Acme", website: "acme.com" });
    const p = pro(a, { full_name: "Lan", email: "lan@acme.com", linkedin: "https://linkedin.com/in/lan-a" });
    const q = pro(a, { full_name: "Lan", email: "lan@acme.com", linkedin: "https://linkedin.com/in/lan-b" });
    const r = runEngine({ snapshot: snap({ accounts: [a], prospects: [p, q] }), sourceLabel: "S", merges: [{ entity: "prospect", keepId: p.id, dropId: q.id, reviewId: null }] });
    expect(r.db.prospectAliasesOf(r.db.prospects[0]!)).toEqual([{ kind: "li", value: "lan-b" }]);
  });
  it("finalize recomputes a segment ending in ' ?' on an untouched account; a locked empty seniority stays empty", () => {
    const a = acc({ company: "Acme", website: "acme.com.au", country: "Australia", region: "ANZ", industry: "Fintech", segment: "Fintech ?" }, { key: "acme.com.au" });
    const p = pro(a, { full_name: "Lan", email: "lan@acme.com.au", title: "CTO", seniority: null }, { key: "lan@acme.com.au", lockedFields: ["seniority"] });
    const r = runEngine({ snapshot: snap({ accounts: [a], prospects: [p] }), sourceLabel: "S" });
    expect(r.db.accounts.values().next().value!.f.Segment).not.toBe("Fintech ?");
    expect(r.db.prospects[0]!.f.Seniority).toBeNull();
  });
  it("ingest: Sub-segment is cut at 150 characters; Location needs a Country on the row; a company LinkedIn column wins over a /company/ URL", () => {
    const long = "x".repeat(160);
    const t = table({ ...MAP, "Company LinkedIn": "company_linkedin" }, ["Company", "Industry", "Country", "Location", "Company LinkedIn", "LinkedIn"], [
      ["One", long, "", "Hanoi", "https://linkedin.com/company/one-page", "https://linkedin.com/company/one-other"],
    ]);
    const r = runEngine({ snapshot: snap({}), sourceLabel: "S", tables: [t] });
    const f = r.changeSet.accounts.create[0]!.fields;
    expect((f.sub_segment as string).length).toBe(150);
    expect(f.linkedin_company).toBe("https://linkedin.com/company/one-page");
    const loc = runEngine({ snapshot: snap({}), sourceLabel: "S", tables: [table(MAP, ["Company", "Country", "Location"], [["Two", "", "Hanoi"], ["Three", "Vietnam", "Hanoi"]])] });
    expect(loc.changeSet.accounts.create.map((x) => x.fields.notes ?? null)).toEqual([null, "[S] Location: Hanoi"]);
  });
});

describe("Snapshot D5 order (write_workbook 1017-1019)", () => {
  it("accounts by rolled-up status desc, company by code point, seq; prospects by account order, status desc, name", async () => {
    const { compareAccountsD5, compareProspectsD5 } = await import("@/domain/snapshot");
    const a = acc({ company: "beta" }, { seq: 1, ownStatus: "Target", status: "Meeting" });
    const b = acc({ company: "Alpha" }, { seq: 2, status: "Meeting" });
    const c = acc({ company: "Zed" }, { seq: 3, ownStatus: "Outreach", status: "Outreach" });
    const d = acc({ company: "Ångström" }, { seq: 4, status: "Meeting" });
    expect([c, d, a, b].sort(compareAccountsD5).map((x) => x.fields.company)).toEqual(["Alpha", "beta", "Ångström", "Zed"]);
    const order = new Map([b, a].map((x, i) => [x.id, i]));
    const p1 = pro(a, { full_name: "Lan" }, { status: "Target" });
    const p2 = pro(b, { full_name: "Minh" }, { status: "Target" });
    const p3 = pro(b, { full_name: "an" }, { status: "Meeting" });
    expect([p1, p2, p3].sort(compareProspectsD5(order)).map((x) => x.fields.full_name)).toEqual(["an", "Minh", "Lan"]);
  });
});

describe("review gaps (G2 Critic mutations)", () => {
  it("GENERIC: a one-token generic prefix ('Global') is not suggested against 'Global Payments'", () => {
    const g = acc({ company: "Global Payments", country: "Vietnam" }, { key: "globalpayments|vn" });
    const r = run(snap({ accounts: [g] }), [{ Company: "Global", Country: "Vietnam" }]);
    expect(r.changeSet.accounts.create).toHaveLength(1);
    expect(r.changeSet.reviews.create).toEqual([]);
  });
  it("add_list is case-sensitive: 'Owner A' and 'owner a' are both kept", () => {
    expect(addListText("Owner A", "owner a")).toBe("Owner A; owner a");
    expect(addListText("Owner A; owner a", "Owner A")).toBeNull();
  });
  it("finalize keeps a country country_norm maps to '' ('TBD', PY 808 `or a['Country']`) and a locked raw country", () => {
    const tbd = acc({ company: "T", website: "t.com", country: "TBD" }, { key: "t.com" });
    const raw = acc({ company: "R", website: "r.com", country: "viet nam" }, { key: "r.com", lockedFields: ["country"] });
    const r = runEngine({ snapshot: snap({ accounts: [tbd, raw] }), sourceLabel: "S" });
    const [x, y] = [...r.db.accounts.values()];
    expect(x!.f.Country).toBe("TBD");
    expect(y!.f.Country).toBe("viet nam");
  });
  it("a touched account gets its Region recomputed from Country (Vietnam + ANZ → SEA)", () => {
    const a = acc({ company: "Acme", website: "acme.com", country: "Vietnam", region: "ANZ" }, { key: "acme.com" });
    const r = run(snap({ accounts: [a] }), [{ Company: "Acme", Website: "acme.com" }]);
    expect(r.changeSet.accounts.update[0]!.set.region).toBe("SEA");
    const untouched = runEngine({ snapshot: snap({ accounts: [a] }), sourceLabel: "S" });
    expect(untouched.changeSet.accounts.update[0]?.set.region).toBeUndefined();
  });
  it("Notes dedup is a substring test: '[S] Met at expo 2026' swallows '[S] Met at expo' (add_note 592, merge 724)", () => {
    const a = acc({ company: "Acme", website: "acme.com", notes: "[S] Met at expo 2026" }, { key: "acme.com" });
    const r = runEngine({ snapshot: snap({ accounts: [a] }), sourceLabel: "S", tables: [table(MAP, ["Company", "Website", "Notes"], [["Acme", "acme.com", "Met at expo"]])] });
    expect(r.db.accounts.values().next().value!.f.Notes).toBe("[S] Met at expo 2026");
    const b = acc({ company: "Acme Two", website: null, notes: "[S] Met at expo" }, { key: "acmetwo|?" });
    const m = runEngine({ snapshot: snap({ accounts: [a, b] }), sourceLabel: "S", merges: [{ entity: "account", keepId: a.id, dropId: b.id, reviewId: null }] });
    expect(m.db.accounts.values().next().value!.f.Notes).toBe('[S] Met at expo 2026\n[Gộp] Bạn chọn gộp ở sheet Cần kiểm tra: đã gộp "Acme Two" (key cũ acmetwo|?) vào account này.');
  });
});
