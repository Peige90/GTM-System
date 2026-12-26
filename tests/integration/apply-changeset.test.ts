// applyChangeSet (G3): hand-built ChangeSets (temp ids, deferrable keys, merges
// with everything applyChangeSet derives from merges[], alias conflicts) and
// ChangeSets produced by the engine on a Snapshot loaded from the database.
// Runs as gtm_app, like the app.
import { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, inject, it } from "vitest";
import { type ChangeSet, emptyChangeSet } from "@/domain/changeset";
import { D16_ALIAS_TAKEN_WHY } from "@/domain/engine/db";
import { checkInvariants, finalize, ingestTables, mergeRecords } from "@/domain/engine/index";
import { isEmptyChangeSet as emptyCs } from "@/domain/changeset";
import { isDomainError } from "@/domain/errors";
import { fixedClock } from "@/domain/time";
import { actors } from "@/domain/timeline";
import { createDb } from "@/server/db/safe-db";
import { ALIAS_TAKEN_WHY, applyChangeSet } from "@/server/services/apply";
import { keyCollision } from "@/server/services/context";
import { loadSnapshot } from "@/server/services/snapshot";
import { MAP, table } from "../support/engine-fixtures";
import { account, all, event, one, prospect, review, tag } from "../support/business-fixture";
import { emptyBusinessTables } from "../support/read-fixture";

const owner = new Pool({ connectionString: inject("ownerUrl"), max: 2 });
const app = new Pool({ connectionString: inject("appUrl"), max: 2 });
const db = createDb(app);
const ctx = { actor: actors.user("00000000-0000-4000-8000-0000000000aa"), sourceLabel: "Import: t.csv", importBatchId: null };
const engineCtx = async () => ({ snapshot: await loadSnapshot(db), sourceLabel: "Import: t.csv", clock: fixedClock("2027-03-15T03:00:00Z"), timeZone: "Asia/Ho_Chi_Minh", mode: "standard" as const });

const apply = (cs: ChangeSet) => db.transaction((tx) => applyChangeSet(tx, cs, ctx)).catch((e) => Promise.reject(keyCollision(e)));
const cs = (part: Partial<ChangeSet>): ChangeSet => ({ ...emptyChangeSet(), ...part });

beforeEach(async () => {
  await emptyBusinessTables(owner);
});
afterAll(async () => {
  await emptyBusinessTables(owner);
  await app.end();
  await owner.end();
});

describe("hand-built ChangeSets", () => {
  it("temporary ids become uuids everywhere (records, events, reviews, tags, row refs); rollup is written", async () => {
    const existing = await account(owner, { company: "Old", account_key: "old|vn" });
    const r = await apply(
      cs({
        accounts: { create: [{ ref: "tmp:acc:1", key: "new.com", seq: 99, fields: { company: "New", website: "new.com", own_status: "Outreach", sources: ["S"] }, lockedFields: [] }], update: [] },
        prospects: { create: [{ ref: "tmp:pro:1", accountRef: "tmp:acc:1", key: "li:lan", seq: 5, fields: { full_name: "Lan", linkedin: "https://linkedin.com/in/lan", status: "Meeting", last_touch: "2027-03-01" }, lockedFields: [] }], update: [] },
        reviews: { create: [{ entity: "account", a: existing, b: "tmp:acc:1", reason: "x", aKey: "old|vn", bKey: "new.com", aLabel: "Old", bLabel: "New" }] },
        tags: { ensure: ["T1"], add: [{ entity: "prospect", ref: "tmp:pro:1", tagName: "T1" }], remove: [] },
        events: [
          { type: "created", accountRef: "tmp:acc:1", prospectRef: null, payload: { entity: "account", status: "Outreach" } },
          { type: "created", accountRef: "tmp:acc:1", prospectRef: "tmp:pro:1", payload: { entity: "prospect", status: "Meeting" } },
        ],
      }),
    );
    const id = r.accountId("tmp:acc:1");
    const a = await one(owner, "SELECT company, own_status, status, last_touch::text AS lt, sources, account_key FROM gtm.accounts WHERE id = $1", [id]);
    expect(a).toEqual({ company: "New", own_status: "Outreach", status: "Meeting", lt: "2027-03-01", sources: ["S"], account_key: "new.com" });
    const p = await one(owner, "SELECT account_id FROM gtm.prospects WHERE id = $1", [r.prospectId("tmp:pro:1")]);
    expect(p!.account_id).toBe(id);
    expect(await all(owner, "SELECT type, actor, source_label FROM gtm.timeline_events ORDER BY type")).toEqual([
      { type: "created", actor: ctx.actor, source_label: "Import: t.csv" },
      { type: "created", actor: ctx.actor, source_label: "Import: t.csv" },
      { type: "tag_added", actor: ctx.actor, source_label: "Import: t.csv" },
    ]);
    expect(await one(owner, "SELECT b_account_id FROM gtm.merge_reviews")).toEqual({ b_account_id: id });
    expect(r.counts).toMatchObject({ accountsCreated: 1, prospectsCreated: 1, reviewsCreated: 1, tagsAdded: 1, events: 3 });
  });

  it("keys are deferrable: two accounts swap keys in one ChangeSet; a real collision fails at COMMIT as DUPLICATE_KEY", async () => {
    const a = await account(owner, { account_key: "a.com" });
    const b = await account(owner, { account_key: "b.com" });
    await apply(cs({ accounts: { create: [], update: [{ id: a, key: "b.com", set: {} }, { id: b, key: "a.com", set: {} }] } }));
    expect((await one(owner, "SELECT account_key FROM gtm.accounts WHERE id = $1", [a]))!.account_key).toBe("b.com");
    const err = await apply(cs({ accounts: { create: [], update: [{ id: a, key: "a.com", set: {} }] } })).catch((e: unknown) => e);
    expect(isDomainError(err, "DUPLICATE_KEY")).toBe(true);
    expect((await one(owner, "SELECT account_key FROM gtm.accounts WHERE id = $1", [a]))!.account_key).toBe("b.com");
  });

  it("an account merge moves prospects, deals, tags, aliases, timeline and 'No' reviews to A, supersedes B's pending reviews and deletes B", async () => {
    const A = await account(owner, { company: "Alpha", account_key: "alpha.com", locked_fields: ["city"] });
    const B = await account(owner, { company: "Alpha Co", account_key: "alpha|vn", locked_fields: ["industry"] });
    const C = await account(owner, { company: "Gamma", account_key: "gamma.com" });
    const D = await account(owner, { company: "Delta", account_key: "delta.com" });
    const pB = await prospect(owner, B, { full_name: "Lan" });
    await owner.query("INSERT INTO gtm.deals (account_id, seq, deal_name) VALUES ($1, 1, 'd')", [B]);
    const t1 = await tag(owner, "Shared");
    const t2 = await tag(owner, "OnlyB");
    await owner.query("INSERT INTO gtm.account_tags VALUES ($1, $3), ($2, $3), ($2, $4)", [A, B, t1, t2]);
    await owner.query("INSERT INTO gtm.account_aliases (alias_key, account_id) VALUES ('oldb|vn', $1)", [B]);
    const noBC = await review(owner, "account", B, C, "no");
    const noBA = await review(owner, "account", B, A, "no");
    const pendBD = await review(owner, "account", D, B, "pending");
    // Research: the same content on A (older) and B (newer) → B's is superseded by A's, sources move.
    const h = "a".repeat(64);
    const body = { origin: "import", title: null, body: "x", link: null, parts: null };
    const rA = await event(owner, { account_id: A, type: "research", payload: body, content_hash: h, created_at: "2027-01-01T00:00:00Z", actor: "migration" });
    const rB = await event(owner, { account_id: B, type: "research", payload: body, content_hash: h, created_at: "2027-02-01T00:00:00Z", actor: "migration" });
    await owner.query("INSERT INTO gtm.research_sources (event_id, source_label) VALUES ($1, 'S1'), ($2, 'S1'), ($2, 'S2')", [rA, rB]);

    await apply(cs({ merges: [{ entity: "account", keep: A, drop: B, reason: "review", reviewId: null }] }));

    expect(await one(owner, "SELECT count(*)::int AS n FROM gtm.accounts WHERE id = $1", [B])).toEqual({ n: 0 });
    expect((await one(owner, "SELECT account_id FROM gtm.prospects WHERE id = $1", [pB]))!.account_id).toBe(A);
    expect((await one(owner, "SELECT account_id FROM gtm.deals"))!.account_id).toBe(A);
    expect((await all(owner, "SELECT tag_id FROM gtm.account_tags WHERE account_id = $1 ORDER BY tag_id", [A])).map((r) => r.tag_id).sort()).toEqual([t1, t2].sort());
    // B's EXISTING alias moves; key(B) is never derived as an alias by applyChangeSet.
    expect(await all(owner, "SELECT alias_key, account_id FROM gtm.account_aliases")).toEqual([{ alias_key: "oldb|vn", account_id: A }]);
    expect((await one(owner, "SELECT locked_fields FROM gtm.accounts WHERE id = $1", [A]))!.locked_fields).toEqual(["city", "industry"]);
    const reviews = await all<{ id: string; decision: string; a: string | null; b: string | null }>(owner, "SELECT id, decision, a_account_id AS a, b_account_id AS b FROM gtm.merge_reviews");
    expect(reviews.find((r) => r.id === noBC)).toMatchObject({ decision: "no", a: A, b: C });
    // The self pair stays on B, whose id is nulled by the delete (snapshot keys stay readable).
    expect(reviews.find((r) => r.id === noBA)).toMatchObject({ decision: "no", a: null, b: A });
    expect(reviews.find((r) => r.id === pendBD)).toMatchObject({ decision: "superseded", a: D, b: null });
    expect(await all(owner, "SELECT id, account_id, superseded_by FROM gtm.timeline_events ORDER BY created_at")).toEqual([
      { id: rA, account_id: A, superseded_by: null },
      { id: rB, account_id: A, superseded_by: rA },
    ]);
    expect(await all(owner, "SELECT event_id, source_label FROM gtm.research_sources ORDER BY source_label")).toEqual([
      { event_id: rA, source_label: "S1" },
      { event_id: rA, source_label: "S2" },
    ]);
  });

  it("a prospect merge moves aliases, tags, timeline (to the keep's account) and supersedes B's pending reviews", async () => {
    const A = await account(owner, { account_key: "a.com" });
    const X = await account(owner, { account_key: "x.com" });
    const pa = await prospect(owner, A, { full_name: "Lan" });
    const pb = await prospect(owner, X, { full_name: "Lan 2" });
    const pc = await prospect(owner, A, { full_name: "Other" });
    await owner.query("INSERT INTO gtm.prospect_aliases (kind, value, prospect_id) VALUES ('email', 'old@x.com', $1)", [pb]);
    const t = await tag(owner, "P");
    await owner.query("INSERT INTO gtm.prospect_tags VALUES ($1, $2)", [pb, t]);
    await event(owner, { account_id: X, prospect_id: pb, type: "note", payload: { title: null, body: "n", link: null }, actor: "migration" });
    const pend = await review(owner, "prospect", pc, pb);
    await apply(cs({ merges: [{ entity: "prospect", keep: pa, drop: pb, reason: "review", reviewId: null }] }));
    expect(await all(owner, "SELECT prospect_id FROM gtm.prospect_aliases")).toEqual([{ prospect_id: pa }]);
    expect(await all(owner, "SELECT prospect_id FROM gtm.prospect_tags")).toEqual([{ prospect_id: pa }]);
    expect(await all(owner, "SELECT account_id, prospect_id FROM gtm.timeline_events")).toEqual([{ account_id: A, prospect_id: pa }]);
    expect((await one(owner, "SELECT decision FROM gtm.merge_reviews WHERE id = $1", [pend]))!.decision).toBe("superseded");
    expect(await one(owner, "SELECT count(*)::int AS n FROM gtm.prospects WHERE id = $1", [pb])).toEqual({ n: 0 });
  });

  it("an alias another record owns, or another record's live key, is not written: the pair goes to review (PLAN §3.3)", async () => {
    const A = await account(owner, { account_key: "a.com", company: "A" });
    const C = await account(owner, { account_key: "c.com", company: "C" });
    const D = await account(owner, { account_key: "d.com", company: "D" });
    await owner.query("INSERT INTO gtm.account_aliases (alias_key, account_id) VALUES ('owned|vn', $1)", [C]);
    const r = await apply(
      cs({
        aliases: {
          account: [
            { aliasKey: "owned|vn", accountRef: A, reason: "merge" },
            { aliasKey: "d.com", accountRef: A, reason: "merge" },
            { aliasKey: "free|vn", accountRef: A, reason: "merge" },
          ],
          prospect: [],
        },
      }),
    );
    expect(r.counts).toMatchObject({ aliasesAdded: 1, aliasConflictReviews: 2 });
    expect(await all(owner, "SELECT alias_key, account_id FROM gtm.account_aliases ORDER BY alias_key")).toEqual([
      { alias_key: "free|vn", account_id: A },
      { alias_key: "owned|vn", account_id: C },
    ]);
    const revs = await all<{ a: string; b: string; reason: string }>(owner, "SELECT a_account_id AS a, b_account_id AS b, reason FROM gtm.merge_reviews ORDER BY b_account_id");
    expect(revs.map((x) => [x.a, x.b, x.reason]).sort()).toEqual([[A, C, ALIAS_TAKEN_WHY], [A, D, ALIAS_TAKEN_WHY]].sort());
  });

  it("D16 follow-up: a prospect alias equal to another prospect's live email / LinkedIn is a review, not an alias", async () => {
    const A = await account(owner, { account_key: "a.com" });
    const pa = await prospect(owner, A, { full_name: "Lan", email: "lan@a.com" });
    const c1 = await prospect(owner, A, { full_name: "C1", email: "Shared@A.com " });
    const c2 = await prospect(owner, A, { full_name: "C2", linkedin: "https://www.linkedin.com/in/Taken-Slug/" });
    const r = await apply(
      cs({
        aliases: {
          account: [],
          prospect: [
            { kind: "email", value: "shared@a.com", prospectRef: pa },
            { kind: "li", value: "taken-slug", prospectRef: pa },
            { kind: "li", value: "free-slug", prospectRef: pa },
          ],
        },
      }),
    );
    expect(r.counts).toMatchObject({ aliasesAdded: 1, aliasConflictReviews: 2 });
    expect(await all(owner, "SELECT kind, value FROM gtm.prospect_aliases")).toEqual([{ kind: "li", value: "free-slug" }]);
    const revs = await all<{ b: string; reason: string }>(owner, "SELECT b_prospect_id AS b, reason FROM gtm.merge_reviews");
    expect(revs.map((x) => x.b).sort()).toEqual([c1, c2].sort());
    expect(new Set(revs.map((x) => x.reason))).toEqual(new Set([D16_ALIAS_TAKEN_WHY]));
  });

  it("merging a record whose tag came from Excel into one that has a tag_added keeps the Excel entry (migration tag_added at the migration time)", async () => {
    const A = await account(owner, { account_key: "a.com" });
    const B = await account(owner, { account_key: "b.com" });
    const t = await tag(owner, "Camp", { start: "2027-01-01" });
    await owner.query("INSERT INTO gtm.account_tags VALUES ($1, $3), ($2, $3)", [A, B, t]);
    await event(owner, { account_id: A, type: "created", payload: { entity: "account", status: "Target" }, actor: "migration", source_label: "Migration", created_at: "2026-12-01T00:00:00Z" });
    await event(owner, { account_id: B, type: "tag_added", payload: { entity: "account", tagId: t, tagName: "Camp" }, actor: "user:00000000-0000-4000-8000-0000000000aa", created_at: "2027-02-10T00:00:00Z" });
    await apply(cs({ merges: [{ entity: "account", keep: A, drop: B, reason: "review", reviewId: null }] }));
    expect(await all(owner, "SELECT actor, created_at FROM gtm.timeline_events WHERE type = 'tag_added' ORDER BY created_at")).toEqual([
      { actor: "migration", created_at: new Date("2026-12-01T00:00:00Z") },
      { actor: "user:00000000-0000-4000-8000-0000000000aa", created_at: new Date("2027-02-10T00:00:00Z") },
    ]);
  });
});

describe("engine-produced ChangeSets", () => {
  it("ingest → apply → reload: the database is a fixed point of finalize and passes the invariants", async () => {
    const A = await account(owner, { company: "Acme", website: "acme.com", account_key: "acme.com", country: "Vietnam", segment: "Fintech", region: "SEA" });
    await prospect(owner, A, { full_name: "Lan", email: "lan@acme.com", prospect_key: "lan@acme.com", seniority: "Individual contributor" });
    const before = await engineCtx();
    const out = ingestTables(
      [
        table(MAP, ["Company", "Website", "Country", "Full name", "Email", "Status"], [
          ["Acme", "acme.com", "Vietnam", "Lan", "lan@acme.com", "Meeting"],
          ["Newco", "newco.io", "Singapore", "Minh", "minh@newco.io", "Outreach"],
          ["Other Co", "", "Singapore", "", "", ""],
        ]),
      ],
      before,
    );
    expect(out.accounts.create.length).toBe(2);
    const r = await apply(out);
    expect((await one(owner, "SELECT status FROM gtm.accounts WHERE id = $1", [A]))!.status).toBe("Meeting");
    const after = await engineCtx();
    expect(checkInvariants(after.snapshot).ok).toBe(true);
    expect(emptyCs(finalize(after))).toBe(true);
    expect(r.counts.events).toBe(out.events.length);
    // Every row resolves to a real record.
    for (const ref of out.rowRefs) expect(after.snapshot.accounts.some((a) => a.id === r.accountId(ref.accountRef))).toBe(true);
  });

  it("review Yes: mergeRecords → apply leaves no dangling id; the dropped key keeps resolving to A on the next import (AC-11)", async () => {
    const A = await account(owner, { company: "Alpha", website: "alpha.com", account_key: "alpha.com", country: "Vietnam" });
    const B = await account(owner, { company: "Beta", account_key: "beta|vn", country: "Vietnam" });
    await prospect(owner, B, { full_name: "Lan", email: "lan@beta.vn", prospect_key: "lan@beta.vn" });
    const merged = mergeRecords("account", A, B, null, await engineCtx());
    expect(merged.aliases.account).toEqual([{ aliasKey: "beta|vn", accountRef: A, reason: "merge" }]);
    await apply(merged);
    expect(await all(owner, "SELECT alias_key, account_id FROM gtm.account_aliases")).toEqual([{ alias_key: "beta|vn", account_id: A }]);
    const again = ingestTables([table(MAP, ["Company", "Country"], [["Beta", "Vietnam"]])], await engineCtx());
    expect(again.rowRefs[0]!.accountRef).toBe(A);
    expect(again.accounts.create).toEqual([]);
  });
});
