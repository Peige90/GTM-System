// Differential test (G3 review): the one-pass merge loop of finalize against a
// reference that rescans after every merge exactly like PY 780-800 (the G2 code),
// on seeded random snapshots: locked fields, name|cc keys, generic / LinkedIn /
// free-mail / sub-domain websites, email / LinkedIn / name prospect keys, D16
// prospect aliases, account aliases and review merges chained before finalize.
import { describe, expect, it } from "vitest";
import { MERGE_AUTO_WHY, MERGE_REVIEW_WHY, MergeDb, type WAccount, type WProspect } from "@/domain/engine/db";
import { accountKey, prospectKey } from "@/domain/keys";
import type { Snapshot, SnapshotAccount, SnapshotProspect } from "@/domain/snapshot";

function rng(seed: number) {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) / 4294967296;
  };
}
const uuid = (kind: number, i: number) => `0000000${kind}-0000-4000-8000-${i.toString(16).padStart(12, "0")}`;

function randomSnapshot(seed: number): { snapshot: Snapshot; reviewMerges: [string, string][] } {
  const r = rng(seed);
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
  const companies = ["Acme", "Acme Ltd", "ACME", "Beta", "Beta Pte", "Gamma", "", "Ltd", "Công ty Delta", "Delta"];
  const websites = [null, null, "acme.com", "www.acme.com", "sub.acme.com", "gmail.com", "linkedin.com/company/acme", "beta.io", "n/a", "delta.vn", "https://delta.vn/x"];
  const countries = [null, "Vietnam", "VN", "Singapore", "Atlantis", "Viet Nam"];
  const lockable = ["website", "company", "country", "city", "industry", "notes"];
  const accounts: SnapshotAccount[] = [];
  const nA = 8 + Math.floor(r() * 30);
  for (let i = 1; i <= nA; i++) {
    accounts.push({
      id: uuid(1, i),
      key: `stored-${i}`,
      seq: i,
      fields: { company: pick(companies) || null, website: pick(websites), country: pick(countries), city: r() < 0.3 ? `City ${i}` : null, industry: r() < 0.3 ? pick(["Banking", "Software"]) : null, notes: r() < 0.2 ? `note ${i}` : null, business_line: "GEM", account_type: "Direct client", outcome: "Not started" },
      ownStatus: pick(["Target", "Outreach", "Meeting"] as const),
      status: "Target",
      lastTouch: null,
      sources: [],
      dataFlags: [],
      lockedFields: lockable.filter(() => r() < 0.15),
      tags: r() < 0.2 ? ["T"] : [],
    });
  }
  const names = ["Lan", "Lan Tran", "Minh", "", "Bao"];
  const emails = [null, null, "lan@acme.com", "LAN@acme.com", "minh@beta.io", "x@gmail.com", "no-at-sign"];
  const lis = [null, null, "https://linkedin.com/in/lan", "https://www.linkedin.com/in/LAN/", "https://linkedin.com/in/minh", "https://linkedin.com/company/acme"];
  const prospects: SnapshotProspect[] = [];
  const nP = Math.floor(r() * 40);
  for (let i = 1; i <= nP; i++) {
    prospects.push({
      id: uuid(2, i),
      key: `p-stored-${i}`,
      accountId: pick(accounts).id,
      seq: i,
      fields: { full_name: pick(names) || null, email: pick(emails), linkedin: pick(lis), title: r() < 0.5 ? pick(["CEO", "Vice President", "Engineer"]) : null, outcome: "Not started", seniority: null },
      status: pick(["Target", "Outreach", "Meeting"] as const),
      sources: [],
      dataFlags: [],
      lockedFields: ["email", "linkedin", "full_name", "title"].filter(() => r() < 0.1),
      tags: [],
    });
  }
  const accountAliases = r() < 0.5 ? [{ aliasKey: "acme|vn", accountId: pick(accounts).id }, { aliasKey: "beta.io", accountId: pick(accounts).id }].filter((a, i, xs) => xs.findIndex((x) => x.aliasKey === a.aliasKey) === i) : [];
  const prospectAliases = prospects.length && r() < 0.5 ? [{ kind: "email" as const, value: "old@acme.com", prospectId: pick(prospects).id }] : [];
  const reviewMerges: [string, string][] = [];
  for (let k = 0; k < 3 && accounts.length > 3; k++) if (r() < 0.4) reviewMerges.push([accounts[k]!.id, accounts[accounts.length - 1 - k]!.id]);
  return { snapshot: { dataVersion: 1, accounts, prospects, accountAliases, prospectAliases, reviews: [], conflicts: [], researchHashes: [] }, reviewMerges };
}

/** The G2 finalize merge loops: rescan everything after each merge (PY 780-800), then the same defaults. */
function referenceFinalize(db: MergeDb): void {
  for (;;) {
    const seen = new Map<string, number>();
    let clash: [number, number] | null = null;
    for (const [iid, a] of db.accounts) {
      const k = accountKey(a.f);
      if (seen.has(k)) {
        clash = [seen.get(k)!, iid];
        break;
      }
      seen.set(k, iid);
    }
    if (!clash) break;
    db.mergeAccounts(clash[0], clash[1], MERGE_AUTO_WHY, "auto_key");
  }
  for (const a of db.accounts.values()) a.f["Account key"] = accountKey(a.f);
  for (;;) {
    const seen = new Map<string, WProspect>();
    let clash: [WProspect, WProspect] | null = null;
    for (const p of db.prospects) {
      const k = prospectKey(p.f, db.acc(p.acc).f["Account key"]!);
      if (seen.has(k)) {
        clash = [seen.get(k)!, p];
        break;
      }
      seen.set(k, p);
    }
    if (!clash) break;
    db.mergeProspects(clash[0], clash[1], MERGE_AUTO_WHY, "auto_key");
  }
  (db as unknown as { finalizeDefaults(): void }).finalizeDefaults();
}

function state(db: MergeDb) {
  const acc = (a: WAccount) => ({ ref: a.ref, f: a.f, own: a.own, locked: [...a.locked].sort(), conflicts: a.conflicts });
  return {
    merges: db.merges.map((m) => [m.entity, m.entity === "account" ? db.accounts.get(m.keep)?.ref ?? m.keep : m.keep.ref, m.dropRef, m.reason]),
    accounts: [...db.accounts.values()].map(acc),
    prospects: db.prospects.map((p) => ({ ref: p.ref, acc: db.acc(p.acc).ref, f: p.f, locked: [...p.locked].sort(), conflicts: p.conflicts, aliases: db.prospectAliasesOf(p) })),
    reviews: db.reviews.map((x) => (x.kind === "Account" ? ["A", db.accounts.get(x.a)?.ref ?? x.a, db.accounts.get(x.b)?.ref ?? x.b, x.why] : ["P", x.a.ref, x.b.ref, x.why])),
  };
}

describe("finalize: one pass = PY's rescan (differential, seeded)", () => {
  it("gives the same merges, records, aliases and reviews on 600 random snapshots", () => {
    let merges = 0;
    for (let seed = 1; seed <= 600; seed++) {
      const { snapshot, reviewMerges } = randomSnapshot(seed);
      const fast = new MergeDb(snapshot);
      const slow = new MergeDb(snapshot);
      for (const db of [fast, slow]) {
        for (const [keep, drop] of reviewMerges) {
          const k = [...db.accounts.values()].find((a) => a.ref === keep);
          const d = [...db.accounts.values()].find((a) => a.ref === drop);
          if (k && d && k !== d) db.mergeAccounts(k.id, d.id, MERGE_REVIEW_WHY, "review");
        }
      }
      fast.finalize();
      referenceFinalize(slow);
      expect(state(fast), `seed ${seed}`).toEqual(state(slow));
      merges += fast.merges.filter((m) => m.reason === "auto_key").length;
    }
    // The generator does produce clashes (accounts and prospects), so the comparison is not vacuous.
    expect(merges).toBeGreaterThan(1_000);
    // ≈1.2 s alone on the dev Mac; generous headroom for CPU-loaded parallel runs. Deterministic:
    // fixed seeds 1..600, fixed ids, no clock or randomness outside the seeded generator.
  }, 20_000);
});
