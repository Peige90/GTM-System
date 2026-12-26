// Small hand-made business rows for the write-path integration tests (G3):
// accounts, prospects, deals, tags, aliases, reviews and events inserted as the
// owner, synthetic values only. Every file that uses it starts and ends with
// emptyBusinessTables (shared test database, any file order).
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { fakeActor } from "./read-fixture";
import type { ServiceCtx } from "@/server/services/context";
import { createDb } from "@/server/db/safe-db";
import { fixedClock, type Clock } from "@/domain/time";

let seq = 1_000;

export type Row = Record<string, unknown>;

async function insert(owner: Pool, table: string, row: Row): Promise<void> {
  const cols = Object.keys(row);
  await owner.query(`INSERT INTO gtm.${table} (${cols.join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")})`, Object.values(row));
}

export async function account(owner: Pool, fields: Row = {}): Promise<string> {
  const id = (fields.id as string | undefined) ?? randomUUID();
  const own = (fields.own_status as string | undefined) ?? "Target";
  await insert(owner, "accounts", {
    account_type: "Direct client",
    business_line: "GEM",
    outcome: "Not started",
    segment: "Direct client",
    region: "SEA",
    ...fields,
    id,
    account_key: fields.account_key ?? `k${seq}|vn`,
    own_status: own,
    status: fields.status ?? own,
    seq: fields.seq ?? ++seq,
  });
  return id;
}

export async function prospect(owner: Pool, accountId: string, fields: Row = {}): Promise<string> {
  const id = (fields.id as string | undefined) ?? randomUUID();
  await insert(owner, "prospects", { outcome: "Not started", seniority: "Individual contributor", ...fields, id, account_id: accountId, prospect_key: fields.prospect_key ?? `p${++seq}@x`, seq: fields.seq ?? ++seq });
  return id;
}

export async function tag(owner: Pool, name: string, dates: { start?: string; end?: string } = {}): Promise<string> {
  const id = randomUUID();
  await insert(owner, "campaign_tags", { id, name, start_date: dates.start ?? null, end_date: dates.end ?? null });
  return id;
}

export async function event(owner: Pool, row: Row): Promise<string> {
  const id = randomUUID();
  await insert(owner, "timeline_events", { source_label: "Manual", actor: "migration", ...row, id, payload: JSON.stringify(row.payload) });
  return id;
}

export async function review(owner: Pool, kind: "account" | "prospect", a: string, b: string, decision = "pending"): Promise<string> {
  const id = randomUUID();
  const ids = kind === "account" ? { a_account_id: a, b_account_id: b } : { a_prospect_id: a, b_prospect_id: b };
  await insert(owner, "merge_reviews", { id, kind, decision, reason: "test", a_key: "ka", b_key: "kb", a_label: "A", b_label: "B", ...ids });
  return id;
}

export async function one<T = Row>(owner: Pool, q: string, params: unknown[] = []): Promise<T | undefined> {
  return (await owner.query(q, params)).rows[0] as T | undefined;
}

export async function all<T = Row>(owner: Pool, q: string, params: unknown[] = []): Promise<T[]> {
  return (await owner.query(q, params)).rows as T[];
}

export async function dataVersion(owner: Pool): Promise<number> {
  return Number((await one<{ v: string }>(owner, "SELECT data_version::text AS v FROM gtm.app_meta"))!.v);
}

export const FIXTURE_NOW = "2027-03-15T03:00:00Z";

/** A service context as the app builds it (gtm_app pool), admin by default. */
export function serviceCtx(app: Pool, role: "admin" | "viewer" = "admin", opts: { userId?: string; clock?: Clock } = {}): ServiceCtx {
  const actor = fakeActor(role, opts.userId);
  return { actor: { userId: actor.userId, role }, db: createDb(app), clock: opts.clock ?? fixedClock(FIXTURE_NOW), tz: "Asia/Ho_Chi_Minh" };
}
