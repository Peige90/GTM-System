// Concurrent writes (PLAN §7 "Nhiều commit song song: khoá tuần tự hoá đúng"): the
// write lock serialises them, so of two commits previewed at the same
// data_version one goes through and the other comes back stale (P-3); of two D13
// confirmations made with the same data_version one merges and the other is STALE.
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, inject, it } from "vitest";
import { isDomainError } from "@/domain/errors";
import { commit, preview, stageUpload } from "@/server/services/ingest";
import { updateFields } from "@/server/services/records";
import { changeRole, disable } from "@/server/services/users";
import { account, one, serviceCtx } from "../support/business-fixture";
import { emptyBusinessTables } from "../support/read-fixture";

const owner = new Pool({ connectionString: inject("ownerUrl"), max: 2 });
const app = new Pool({ connectionString: inject("appUrl"), max: 4 });
const admin = serviceCtx(app, "admin", { userId: randomUUID() });
const csv = (t: string) => new TextEncoder().encode(t);

beforeEach(async () => {
  await emptyBusinessTables(owner);
});
afterAll(async () => {
  await emptyBusinessTables(owner);
  await app.end();
  await owner.end();
});

describe("concurrent business writes", () => {
  it("two commits previewed at the same data_version: one commits, the other is stale and writes nothing", async () => {
    const b1 = await stageUpload(admin, { name: "one.csv", bytes: csv("Company,Website\nAlpha,alpha.io\n") });
    const b2 = await stageUpload(admin, { name: "two.csv", bytes: csv("Company,Website\nBeta,beta.io\n") });
    const p1 = await preview(admin, b1.batchId);
    const p2 = await preview(admin, b2.batchId);
    expect(p1.dataVersion).toBe(p2.dataVersion);
    const results = await Promise.all([commit(admin, b1.batchId, p1.previewId), commit(admin, b2.batchId, p2.previewId)]);
    expect(results.map((r) => r.kind).sort()).toEqual(["committed", "stale"]);
    expect(await one(owner, "SELECT count(*)::int AS n FROM gtm.accounts")).toEqual({ n: 1 });
    expect(await one(owner, "SELECT count(*)::int AS n FROM gtm.import_batches WHERE status = 'committed'")).toEqual({ n: 1 });
  });

  it("two D13 confirmations with the same data_version: one merges, the other is STALE", async () => {
    const a = await account(owner, { company: "Acme", website: "acme.com", account_key: "acme.com", country: "Vietnam" });
    const b = await account(owner, { company: "Acme VN", account_key: "acmevn|vn", country: "Vietnam" });
    const c = await account(owner, { company: "Beta", website: "beta.io", account_key: "beta.io", country: "Vietnam" });
    const d = await account(owner, { company: "Beta VN", account_key: "betavn|vn", country: "Vietnam" });
    const s1 = await updateFields(admin, "account", b, { website: "acme.com" });
    const s2 = await updateFields(admin, "account", d, { website: "beta.io" });
    if (s1.kind !== "key_collision" || s2.kind !== "key_collision") throw new Error("expected collisions");
    expect(s1.dataVersion).toBe(s2.dataVersion);
    const out = await Promise.allSettled([
      updateFields(admin, "account", b, { website: "acme.com" }, { confirmMergeWith: a, expectedDataVersion: s1.dataVersion }),
      updateFields(admin, "account", d, { website: "beta.io" }, { confirmMergeWith: c, expectedDataVersion: s2.dataVersion }),
    ]);
    expect(out.filter((x) => x.status === "fulfilled").length).toBe(1);
    const rejected = out.find((x) => x.status === "rejected") as PromiseRejectedResult;
    expect(isDomainError(rejected.reason, "STALE")).toBe(true);
    expect(await one(owner, "SELECT count(*)::int AS n FROM gtm.accounts")).toEqual({ n: 3 });
  });
});

describe("concurrent user commands (G4 security S4)", () => {
  it("two admins demoting (or disabling) each other at once: no deadlock, one wins, the other is LAST_ADMIN", async () => {
    const tag = randomUUID().slice(0, 8);
    // Only these two are approved admins while the test runs.
    const others = (await owner.query<{ id: string }>("UPDATE gtm.auth_user SET role = 'viewer' WHERE role = 'admin' AND status = 'approved' RETURNING id")).rows.map((r) => r.id);
    try {
      for (const [round, cmd] of (["role", "disable", "role", "disable", "role"] as const).entries()) {
        const ids = [randomUUID(), randomUUID()];
        for (const [i, id] of ids.entries()) {
          await owner.query("INSERT INTO gtm.auth_user (id, name, email, role, status, banned) VALUES ($1, 'Admin', $2, 'admin', 'approved', false)", [id, `s4-${tag}-${round}-${i}@svc.test`]);
        }
        const [a, b] = ids.map((id) => serviceCtx(app, "admin", { userId: id }));
        const run = (by: typeof a, target: string) => (cmd === "role" ? changeRole(by!, target, "viewer") : disable(by!, target));
        const out = await Promise.allSettled([run(a, ids[1]!), run(b, ids[0]!)]);
        const errs = out.filter((o) => o.status === "rejected").map((o) => (o as PromiseRejectedResult).reason);
        expect(out.filter((o) => o.status === "fulfilled"), `round ${round}`).toHaveLength(1);
        expect(errs.map((e) => isDomainError(e, "LAST_ADMIN")), `round ${round}`).toEqual([true]);
        expect((await owner.query("SELECT count(*)::int AS n FROM gtm.auth_user WHERE id = ANY($1) AND role = 'admin' AND status = 'approved'", [ids])).rows[0].n).toBe(1);
        await owner.query("DELETE FROM gtm.auth_user WHERE id = ANY($1)", [ids]);
      }
    } finally {
      await owner.query("UPDATE gtm.auth_user SET role = 'admin' WHERE id = ANY($1)", [others]);
    }
  });
});
