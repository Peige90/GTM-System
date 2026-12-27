// services/* (G3, PLAN M3b) as gtm_app: write lock + data_version, P-4 FORBIDDEN
// for viewers (AC-23/24 FORBIDDEN parts), AC-7 (status → rollup, last touch,
// event), D13 two steps, AC-10/AC-15 bulk tag, notes rules, review yes/no
// (AC-11), P-8 preferences, campaigns/goals audit, users (AC-21).
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, inject, it } from "vitest";
import { isDomainError } from "@/domain/errors";
import { searchProspects } from "@/server/queries/prospects";
import * as campaigns from "@/server/services/campaigns";
import * as goals from "@/server/services/goals";
import * as notes from "@/server/services/notes";
import * as prefs from "@/server/services/preferences";
import * as records from "@/server/services/records";
import * as reviews from "@/server/services/review";
import * as tags from "@/server/services/tags";
import * as users from "@/server/services/users";
import * as ingest from "@/server/services/ingest";
import { account, all, dataVersion, one, prospect, review, serviceCtx, tag } from "../support/business-fixture";
import { ctxOf, dbOf, emptyBusinessTables } from "../support/read-fixture";

const owner = new Pool({ connectionString: inject("ownerUrl"), max: 2 });
const app = new Pool({ connectionString: inject("appUrl"), max: 3 });
const admin = serviceCtx(app, "admin");
const viewer = serviceCtx(app, "viewer");

beforeEach(async () => {
  await emptyBusinessTables(owner);
});
afterAll(async () => {
  await emptyBusinessTables(owner);
  await owner.query("DELETE FROM gtm.auth_user WHERE email LIKE '%@svc.test'");
  await app.end();
  await owner.end();
});

async function forbidden(p: Promise<unknown> | (() => Promise<unknown>)): Promise<boolean> {
  try {
    await (typeof p === "function" ? p() : p);
    return false;
  } catch (e) {
    return isDomainError(e, "FORBIDDEN");
  }
}

describe("P-4: every write service refuses a viewer (FORBIDDEN), before touching data", () => {
  it("records, tags, notes, review, ingest, campaigns, goals, users", async () => {
    const a = await account(owner, { company: "Acme" });
    const t = await tag(owner, "T");
    const v0 = await dataVersion(owner);
    const calls: (() => Promise<unknown>)[] = [
      () => records.updateFields(viewer, "account", a, { city: "Hue" }),
      () => records.setStatus(viewer, "account", a, "Meeting"),
      () => records.setOutcome(viewer, "account", a, "Won"),
      () => records.setNextAction(viewer, "account", a, { text: "call", due: null }),
      () => records.unlockField(viewer, "account", a, "city"),
      () => tags.addTag(viewer, "account", a, t),
      () => tags.removeTag(viewer, "account", a, t),
      () => tags.bulkTag(viewer, "account", [a], t),
      () => notes.createEntry(viewer, { kind: "note", accountId: a, body: "x" }),
      () => notes.updateEntry(viewer, randomUUID(), { body: "y" }),
      () => notes.deleteEntry(viewer, randomUUID()),
      () => reviews.decide(viewer, randomUUID(), "yes"),
      () => ingest.stageUpload(viewer, { name: "x.csv", bytes: new TextEncoder().encode("Company\nA\n") }),
      () => ingest.preview(viewer, randomUUID()),
      () => ingest.commit(viewer, randomUUID(), randomUUID()),
      () => campaigns.createCampaign(viewer, "C", { start: "2027-01-01" }),
      () => campaigns.setDates(viewer, t, { start: "2027-01-01" }),
      () => goals.setTarget(viewer, { period: "2027-03", metric: "calls" }, 10),
      () => goals.setActual(viewer, { period: "2027-03", metric: "calls" }, 1),
      () => goals.markFinal(viewer, { period: "2027-03", metric: "calls" }),
      () => users.approve(viewer, randomUUID()),
      () => users.reject(viewer, randomUUID()),
      () => users.rejectMany(viewer, [randomUUID()]),
      () => users.disable(viewer, randomUUID()),
      () => users.enable(viewer, randomUUID()),
      () => users.changeRole(viewer, randomUUID(), "admin"),
      () => users.setTempPassword(viewer, randomUUID(), "k".repeat(40)),
    ];
    for (const [i, c] of calls.entries()) expect(await forbidden(c), `call ${i}`).toBe(true);
    expect(await dataVersion(owner)).toBe(v0);
    expect(await one(owner, "SELECT count(*)::int AS n FROM gtm.timeline_events")).toEqual({ n: 0 });
  });
});

describe("records (accounts / prospects)", () => {
  it("AC-7: a prospect set to Meeting rolls the account up, sets Last touch = today, locks the status, one event; data_version + 1", async () => {
    const a = await account(owner, { company: "Acme", own_status: "Outreach" });
    const p = await prospect(owner, a, { full_name: "Lan", status: "Outreach" });
    const v0 = await dataVersion(owner);
    expect(await records.setStatus(admin, "prospect", p, "Meeting")).toEqual({ changed: true });
    expect(await dataVersion(owner)).toBe(v0 + 1);
    expect(await one(owner, "SELECT status, last_touch::text AS lt, locked_fields FROM gtm.prospects WHERE id = $1", [p])).toEqual({ status: "Meeting", lt: "2027-03-15", locked_fields: ["status"] });
    expect(await one(owner, "SELECT status, last_touch::text AS lt, own_status FROM gtm.accounts WHERE id = $1", [a])).toEqual({ status: "Meeting", lt: "2027-03-15", own_status: "Outreach" });
    const ev = await all(owner, "SELECT type, payload, actor, source_label FROM gtm.timeline_events WHERE prospect_id = $1 ORDER BY type", [p]);
    expect(ev.map((e) => e.type)).toEqual(["field_changed", "status_changed"]);
    expect(ev[1]).toMatchObject({ payload: { entity: "prospect", from: "Outreach", to: "Meeting", locked: true }, actor: `user:${admin.actor.userId}`, source_label: "Manual" });
    // Same status again: nothing written, data_version unchanged.
    expect(await records.setStatus(admin, "prospect", p, "Meeting")).toEqual({ changed: false });
    expect(await dataVersion(owner)).toBe(v0 + 1);
  });

  it("D3: a status change applies the Outcome defaults at once, so the next finalize derives nothing; a locked Outcome stays", async () => {
    const a = await account(owner, { company: "Acme", website: "acme.com", account_key: "acme.com", country: "Vietnam", outcome: "Not started" });
    const p = await prospect(owner, a, { full_name: "Lan", email: "lan@acme.com", prospect_key: "lan@acme.com", outcome: null });
    const locked = await account(owner, { company: "Beta", website: "beta.io", account_key: "beta.io", country: "Vietnam", outcome: "Not started", locked_fields: ["outcome"] });
    await records.setStatus(admin, "prospect", p, "Outreach");
    await records.setStatus(admin, "account", locked, "Meeting");
    expect(await one(owner, "SELECT outcome FROM gtm.prospects WHERE id = $1", [p])).toEqual({ outcome: "Open" });
    expect(await one(owner, "SELECT outcome FROM gtm.accounts WHERE id = $1", [a])).toEqual({ outcome: "Open" });
    expect(await one(owner, "SELECT outcome FROM gtm.accounts WHERE id = $1", [locked])).toEqual({ outcome: "Not started" });
    const ev = await all(owner, "SELECT payload FROM gtm.timeline_events WHERE type = 'outcome_changed' ORDER BY created_at");
    expect(ev.map((e) => (e.payload as { to: string; locked: boolean }).locked)).toEqual([false, false]);
    const { finalize } = await import("@/domain/engine/index");
    const { loadSnapshot } = await import("@/server/services/snapshot");
    const cs = finalize({ snapshot: await loadSnapshot(admin.db), sourceLabel: "x", clock: { now: () => new Date() }, timeZone: "UTC", mode: "standard" });
    expect(cs.events.filter((e) => e.type === "outcome_changed")).toEqual([]);
  });

  it("setOutcome / setNextAction lock their fields; unlockField removes the lock with an event", async () => {
    const a = await account(owner, { company: "Acme" });
    await records.setOutcome(admin, "account", a, "Won");
    await records.setNextAction(admin, "account", a, { text: "Call back", due: "2027-03-20" });
    expect(await one(owner, "SELECT outcome, next_action, next_action_due::text AS d, locked_fields FROM gtm.accounts WHERE id = $1", [a])).toEqual({ outcome: "Won", next_action: "Call back", d: "2027-03-20", locked_fields: ["next_action", "next_action_due", "outcome"] });
    await records.unlockField(admin, "account", a, "outcome");
    expect((await one(owner, "SELECT locked_fields FROM gtm.accounts WHERE id = $1", [a]))!.locked_fields).toEqual(["next_action", "next_action_due"]);
    expect((await all(owner, "SELECT type FROM gtm.timeline_events ORDER BY created_at, type")).map((r) => r.type).sort()).toEqual(["field_unlocked", "next_action_set", "outcome_changed"]);
  });

  it("updateFields without a key change writes the patch, locks it and recomputes the derived fields (D2)", async () => {
    const a = await account(owner, { company: "Acme", website: "acme.com", account_key: "acme.com", country: "Vietnam" });
    const r = await records.updateFields(admin, "account", a, { city: "Hue", industry: "Banking" });
    expect(r).toMatchObject({ kind: "updated", mergedInto: null });
    expect(await one(owner, "SELECT city, industry, locked_fields FROM gtm.accounts WHERE id = $1", [a])).toEqual({ city: "Hue", industry: "Banking", locked_fields: ["city", "industry"] });
    const ev = await all<{ payload: { field: string; reason: string; locked: boolean } }>(owner, "SELECT payload FROM gtm.timeline_events WHERE type = 'field_changed'");
    expect(ev.filter((e) => e.payload.reason === "edit").map((e) => [e.payload.field, e.payload.locked]).sort()).toEqual([["city", true], ["industry", true]]);
  });

  it("D13: step 1 on a key collision writes nothing; step 2 merges and keeps the typed value on the record kept; STALE when data moved", async () => {
    const a = await account(owner, { company: "Acme", website: "acme.com", account_key: "acme.com", country: "Vietnam" });
    const b = await account(owner, { company: "Acme VN", account_key: "acmevn|vn", country: "Vietnam", city: "Hanoi" });
    const v0 = await dataVersion(owner);
    const step1 = await records.updateFields(admin, "account", b, { website: "acme.com", city: "Hue" });
    expect(step1).toMatchObject({ kind: "key_collision", withId: a, dataVersion: v0 });
    expect(await dataVersion(owner)).toBe(v0);
    expect((await one(owner, "SELECT city FROM gtm.accounts WHERE id = $1", [b]))!.city).toBe("Hanoi");
    // Something else is written in between: step 2 is STALE.
    await records.setOutcome(admin, "account", a, "Open");
    const stale = await records.updateFields(admin, "account", b, { website: "acme.com", city: "Hue" }, { confirmMergeWith: a, expectedDataVersion: v0 }).catch((e: unknown) => e);
    expect(isDomainError(stale, "STALE")).toBe(true);
    const again = await records.updateFields(admin, "account", b, { website: "acme.com", city: "Hue" });
    if (again.kind !== "key_collision") throw new Error("expected a collision");
    const done = await records.updateFields(admin, "account", b, { website: "acme.com", city: "Hue" }, { confirmMergeWith: again.withId, expectedDataVersion: again.dataVersion });
    expect(done).toMatchObject({ kind: "updated", mergedInto: a });
    expect(await one(owner, "SELECT count(*)::int AS n FROM gtm.accounts")).toEqual({ n: 1 });
    expect(await one(owner, "SELECT city, locked_fields FROM gtm.accounts WHERE id = $1", [a])).toMatchObject({ city: "Hue" });
    expect((await one(owner, "SELECT locked_fields FROM gtm.accounts WHERE id = $1", [a]))!.locked_fields).toContain("city");
  });

  it("D13 cascade: an account key edit that brings two name-keyed prospects together needs confirmProspectMerges", async () => {
    const a = await account(owner, { company: "Acme", website: "acme.com", account_key: "acme.com", country: "Vietnam" });
    const b = await account(owner, { company: "Acme VN", account_key: "acmevn|vn", country: "Vietnam" });
    const pa = await prospect(owner, a, { full_name: "Lan Tran", prospect_key: "lantran@acme.com" });
    const pb = await prospect(owner, b, { full_name: "Lan Tran", prospect_key: "lantran@acmevn|vn" });
    const s1 = await records.updateFields(admin, "account", b, { website: "acme.com" });
    if (s1.kind !== "key_collision") throw new Error("expected a collision");
    expect(s1.prospects).toEqual([{ id: pb, withId: pa }]);
    const half = await records.updateFields(admin, "account", b, { website: "acme.com" }, { confirmMergeWith: a, expectedDataVersion: s1.dataVersion });
    expect(half).toMatchObject({ kind: "key_collision" });
    const ok = await records.updateFields(admin, "account", b, { website: "acme.com" }, { confirmMergeWith: a, confirmProspectMerges: [pb], expectedDataVersion: s1.dataVersion });
    expect(ok).toMatchObject({ kind: "updated", mergedInto: a });
    expect(await all(owner, "SELECT id FROM gtm.prospects")).toEqual([{ id: pa }]);
  });

  it("rejects fields with their own command, unknown fields and bad dates", async () => {
    const a = await account(owner, { company: "Acme" });
    for (const patch of [{ own_status: "Meeting" }, { outcome: "Won" }, { nope: "x" }, { first_touch: "15/03/2027" }, {}]) {
      const e = await records.updateFields(admin, "account", a, patch).catch((x: unknown) => x);
      expect(isDomainError(e, "VALIDATION"), JSON.stringify(patch)).toBe(true);
    }
  });
});

describe("tags", () => {
  it("AC-10 / AC-15: bulk tag of N prospects writes N events; the tag filter + Meeting finds prospects tagged or in a tagged account", async () => {
    const a = await account(owner, { company: "A" });
    const b = await account(owner, { company: "B" });
    const ps = [await prospect(owner, a, { status: "Meeting" }), await prospect(owner, a, { status: "Meeting" }), await prospect(owner, b, { status: "Target" })];
    const inTaggedAccount = await prospect(owner, b, { status: "Meeting" });
    const other = await account(owner, { company: "C" });
    await prospect(owner, other, { status: "Meeting" });
    const t = await tag(owner, "X");
    expect(await tags.bulkTag(admin, "prospect", ps, t)).toEqual({ changed: 3 });
    expect(await tags.bulkTag(admin, "prospect", ps, t)).toEqual({ changed: 0 });
    await tags.addTag(admin, "account", b, t);
    expect(await one(owner, "SELECT count(*)::int AS n FROM gtm.timeline_events WHERE type = 'tag_added' AND prospect_id IS NOT NULL")).toEqual({ n: 3 });
    const found = await searchProspects(ctxOf(dbOf(app)), { tags: [t], status: ["Meeting"], pageSize: 100 });
    expect(found.rows.map((r) => r.id).sort()).toEqual([ps[0], ps[1], inTaggedAccount].sort());
    expect(await tags.removeTag(admin, "account", b, t)).toEqual({ changed: 1 });
  });

  it("G4: bulk tag by name creates the tag in the same write; bulk untag removes it from the selection (one tag_removed each)", async () => {
    const a = await account(owner, { company: "A" });
    const b = await account(owner, { company: "B" });
    const v0 = await dataVersion(owner);
    expect(await tags.bulkTag(admin, "account", [a, b], { name: "Fresh list" })).toEqual({ changed: 2 });
    expect(await dataVersion(owner)).toBe(v0 + 1);
    const t = (await one<{ id: string }>(owner, "SELECT id FROM gtm.campaign_tags WHERE name = 'Fresh list'"))!.id;
    expect(await tags.bulkTag(admin, "account", [a], { name: "Fresh list" })).toEqual({ changed: 0 });
    expect(await tags.bulkUntag(admin, "account", [a, b], t)).toEqual({ changed: 2 });
    expect(await one(owner, "SELECT count(*)::int AS n FROM gtm.timeline_events WHERE type = 'tag_removed'")).toEqual({ n: 2 });
    // Removing is by id only: a name never creates a tag to remove.
    await expect(tags.bulkUntag(admin, "account", [a], { name: "Fresh list" } as unknown as string)).rejects.toThrow();
  });
});

describe("notes", () => {
  it("creates, edits and soft-deletes a person's note; an imported or automatic entry cannot be changed", async () => {
    const a = await account(owner, { company: "A" });
    const { id } = await notes.createEntry(admin, { kind: "research", accountId: a, title: "Funding", body: "Raised a round" });
    await notes.updateEntry(admin, id, { body: "Raised a bigger round" });
    expect(await one(owner, "SELECT payload->>'body' AS body, content_hash IS NOT NULL AS h FROM gtm.timeline_events WHERE id = $1", [id])).toEqual({ body: "Raised a bigger round", h: true });
    await notes.deleteEntry(admin, id);
    expect((await one(owner, "SELECT deleted_at IS NOT NULL AS d FROM gtm.timeline_events WHERE id = $1", [id]))!.d).toBe(true);
    // The trail: one note_edited and one note_deleted, with the entry id and the previous content hash only.
    const trail = await all<{ type: string; payload: Record<string, unknown>; account_id: string }>(owner, "SELECT type, payload, account_id FROM gtm.timeline_events WHERE type IN ('note_edited', 'note_deleted') ORDER BY type DESC");
    expect(trail.map((x) => x.type)).toEqual(["note_edited", "note_deleted"]);
    expect(Object.keys(trail[0]!.payload).sort()).toEqual(["entryId", "kind", "previousContentHash"]);
    expect(trail[0]!.payload).toMatchObject({ kind: "research", entryId: id });
    expect(trail[1]!.payload.previousContentHash).not.toBe(trail[0]!.payload.previousContentHash);
    // Links are http(s) only.
    for (const link of ["javascript:alert(1)", "data:text/html,x", "file:///etc/passwd"]) {
      await expect(notes.createEntry(admin, { kind: "note", accountId: a, body: "x", link })).rejects.toThrow();
    }
    const ok = await notes.createEntry(admin, { kind: "note", accountId: a, body: "x", link: "https://example.test/a" });
    await expect(notes.updateEntry(admin, ok.id, { link: "javascript:alert(1)" })).rejects.toThrow();
    await owner.query("INSERT INTO gtm.timeline_events (account_id, type, payload, source_label, actor) VALUES ($1, 'note', '{\"title\":null,\"body\":\"m\",\"link\":null}', 'Migration', 'migration')", [a]);
    const mig = (await one<{ id: string }>(owner, "SELECT id FROM gtm.timeline_events WHERE actor = 'migration'"))!.id;
    expect(await forbidden(notes.updateEntry(admin, mig, { body: "x" }))).toBe(true);
  });
});

describe("review", () => {
  it("No is remembered; Yes merges B into A (AC-11) and closes B's other pending reviews", async () => {
    const a = await account(owner, { company: "Alpha", website: "alpha.com", account_key: "alpha.com", country: "Vietnam" });
    const b = await account(owner, { company: "Alfa", account_key: "alfa|vn", country: "Vietnam" });
    const c = await account(owner, { company: "Gamma", account_key: "gamma|vn", country: "Vietnam" });
    const r1 = await review(owner, "account", a, b);
    const r2 = await review(owner, "account", c, b);
    const r3 = await review(owner, "account", a, c);
    expect(await reviews.decide(admin, r3, "no")).toEqual({ decision: "no", keptId: null });
    expect(await reviews.decide(admin, r1, "yes")).toEqual({ decision: "yes", keptId: a });
    const rows = await all<{ id: string; decision: string; decided_by: string | null }>(owner, "SELECT id, decision, decided_by FROM gtm.merge_reviews");
    expect(Object.fromEntries(rows.map((r) => [r.id, r.decision]))).toEqual({ [r1]: "yes", [r2]: "superseded", [r3]: "no" });
    expect(rows.find((r) => r.id === r1)!.decided_by).toBe(admin.actor.userId);
    expect(await all(owner, "SELECT alias_key FROM gtm.account_aliases")).toEqual([{ alias_key: "alfa|vn" }]);
    expect(await one(owner, "SELECT count(*)::int AS n FROM gtm.timeline_events WHERE type = 'merged'")).toEqual({ n: 1 });
    expect(isDomainError(await reviews.decide(admin, r1, "no").catch((e: unknown) => e), "BATCH_STATE")).toBe(true);
  });
});

describe("P-8 preferences, campaigns, goals: no write lock, no data_version", () => {
  it("columns are per user and mode; saving does not change data_version; unknown ids are refused", async () => {
    const u1 = serviceCtx(app, "viewer", { userId: await user("u1") });
    const u2 = serviceCtx(app, "admin", { userId: await user("u2") });
    const v0 = await dataVersion(owner);
    await prefs.saveColumns(u1, "accounts", ["company", "country"]);
    await prefs.saveColumns(u2, "accounts", ["country"]);
    expect(await dataVersion(owner)).toBe(v0);
    expect(await prefs.readColumns(u1, "accounts")).toEqual(["company", "country"]);
    expect(await prefs.readColumns(u2, "accounts")).toEqual(["country"]);
    await expect(prefs.saveColumns(u1, "accounts", ["nope"])).rejects.toThrow();
    // A column the app gains later is appended; one it drops disappears.
    await owner.query(`UPDATE gtm.view_preferences SET columns = '["company","gone","!country"]' WHERE user_id = $1`, [u1.actor.userId]);
    const read = await prefs.readColumns(u1, "accounts");
    expect(read.slice(0, 1)).toEqual(["company"]);
    expect(read).not.toContain("gone");
    expect(read).not.toContain("country");
  });

  it("campaigns and goals write their audit trail and leave data_version alone (AC-24, AC-23)", async () => {
    const v0 = await dataVersion(owner);
    const { id } = await campaigns.createCampaign(admin, "Spring", { start: "2027-03-01", end: "2027-03-31" });
    await campaigns.setDates(admin, id, { start: "2027-03-02", end: null });
    await expect(campaigns.setDates(admin, id, { start: "2027-03-10", end: "2027-03-01" })).rejects.toThrow();
    await goals.setTarget(admin, { period: "2027-03", metric: "calls" }, 40);
    await goals.setActual(admin, { period: "2027-03", metric: "calls" }, 12);
    await goals.markFinal(admin, { period: "2027-03", metric: "calls" });
    await expect(goals.setTarget(admin, { period: "2027", metric: "calls" }, 1)).rejects.toThrow();
    expect(await dataVersion(owner)).toBe(v0);
    expect((await all(owner, "SELECT field FROM gtm.campaign_audit WHERE tag_id = $1 ORDER BY created_at, field", [id])).map((r) => r.field)).toEqual(["end_date", "name", "start_date", "end_date", "start_date"]);
    expect(await one(owner, "SELECT target::int AS t, actual_override::int AS a, is_draft FROM gtm.goals WHERE period = '2027-03' AND metric = 'calls'")).toEqual({ t: 40, a: 12, is_draft: false });
    expect((await all(owner, "SELECT field FROM gtm.goal_audit WHERE period = '2027-03'")).length).toBe(3);
  });
});

async function user(tag: string, opts: { role?: "admin" | "viewer"; status?: "pending" | "approved" | "disabled" } = {}): Promise<string> {
  const id = randomUUID();
  const status = opts.status ?? "approved";
  await owner.query("INSERT INTO gtm.auth_user (id, name, email, role, status, banned) VALUES ($1, $2, $3, $4, $5, $6)", [id, tag, `${tag}-${id.slice(0, 8)}@svc.test`, opts.role ?? "viewer", status, status !== "approved"]);
  await owner.query("INSERT INTO gtm.auth_account (account_id, provider_id, user_id, password, updated_at) VALUES ($1, 'credential', $2, 'x', now())", [id, id]);
  await owner.query("INSERT INTO gtm.auth_session (expires_at, token, user_id, updated_at) VALUES (now() + interval '1 day', $1, $2, now())", [randomUUID(), id]);
  return id;
}

describe("users (AC-21)", () => {
  it("approve, reject, disable (sessions revoked), enable, change role (sessions revoked), temp password; every action audited", async () => {
    // Its own admin (audit rows of other tests in this file are not counted) and a clock that moves one second per
    // call, so the audit order is the call order whatever ran before (`--sequence.shuffle`).
    let tick = 0;
    const admin = serviceCtx(app, "admin", { clock: { now: () => new Date(Date.UTC(2027, 2, 15, 3, 0, tick++)) } });
    const pending = await user("p", { status: "pending" });
    const pending2 = await user("p2", { status: "pending" });
    const v = await user("v");
    await users.approve(admin, pending);
    expect(await one(owner, "SELECT status, banned FROM gtm.auth_user WHERE id = $1", [pending])).toEqual({ status: "approved", banned: false });
    await users.reject(admin, pending2);
    expect(await one(owner, "SELECT count(*)::int AS n FROM gtm.auth_user WHERE id = $1", [pending2])).toEqual({ n: 0 });
    await users.disable(admin, v);
    expect(await one(owner, "SELECT status, banned FROM gtm.auth_user WHERE id = $1", [v])).toEqual({ status: "disabled", banned: true });
    expect(await one(owner, "SELECT count(*)::int AS n FROM gtm.auth_session WHERE user_id = $1", [v])).toEqual({ n: 0 });
    await users.enable(admin, v);
    await owner.query("INSERT INTO gtm.auth_session (expires_at, token, user_id, updated_at) VALUES (now() + interval '1 day', $1, $2, now())", [randomUUID(), v]);
    await users.changeRole(admin, v, "admin");
    expect(await one(owner, "SELECT role FROM gtm.auth_user WHERE id = $1", [v])).toEqual({ role: "admin" });
    expect(await one(owner, "SELECT count(*)::int AS n FROM gtm.auth_session WHERE user_id = $1", [v])).toEqual({ n: 0 });
    const temp = await users.setTempPassword(admin, v, "k".repeat(40));
    expect(temp.password.length).toBeGreaterThanOrEqual(16);
    expect(await one(owner, "SELECT must_change_password, temp_password_expires_at > now() AS live FROM gtm.auth_user WHERE id = $1", [v])).toEqual({ must_change_password: true, live: true });
    expect((await one<{ password: string }>(owner, "SELECT password FROM gtm.auth_account WHERE user_id = $1", [v]))!.password).not.toContain(temp.password);
    const audit = await all(owner, "SELECT action FROM gtm.user_audit WHERE actor_user_id = $1 ORDER BY created_at", [admin.actor.userId]);
    expect(audit.map((r) => r.action)).toEqual(["approve", "reject", "disable", "enable", "change_role", "set_temp_password"]);
  });

  it("G4 security S3: an admin cannot disable, demote or set a temporary password for themselves; another admin can", async () => {
    const me = await user("me", { role: "admin" });
    const other = await user("other", { role: "admin" });
    const self = serviceCtx(app, "admin", { userId: me });
    for (const call of [() => users.disable(self, me), () => users.changeRole(self, me, "viewer"), () => users.setTempPassword(self, me, "k".repeat(40))]) {
      expect(isDomainError(await call().catch((e: unknown) => e), "SELF_CHANGE")).toBe(true);
    }
    expect(await one(owner, "SELECT role, status, must_change_password FROM gtm.auth_user WHERE id = $1", [me])).toEqual({ role: "admin", status: "approved", must_change_password: false });
    // Promoting yourself is a no-op (already admin), and another admin may act on you.
    await users.changeRole(serviceCtx(app, "admin", { userId: other }), me, "viewer");
    expect(await one(owner, "SELECT role FROM gtm.auth_user WHERE id = $1", [me])).toEqual({ role: "viewer" });
  });

  it("the last approved admin cannot be disabled or demoted", async () => {
    await owner.query("UPDATE gtm.auth_user SET role = 'viewer' WHERE role = 'admin'");
    const only = await user("a", { role: "admin" });
    for (const p of [users.disable(admin, only), users.changeRole(admin, only, "viewer")]) expect(isDomainError(await p.catch((e: unknown) => e), "LAST_ADMIN")).toBe(true);
    const second = await user("b", { role: "admin" });
    await users.changeRole(admin, only, "viewer");
    expect(isDomainError(await users.disable(admin, second).catch((e: unknown) => e), "LAST_ADMIN")).toBe(true);
  });
});
