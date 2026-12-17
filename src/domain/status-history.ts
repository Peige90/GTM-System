// Status history semantics (PLAN M4 goalProgress, campaignWindow; SPEC §3.2-0,
// §3.2f): "the first time a record reached status X". Used by goals (calls =
// Meeting, qualified leads = Qualified Lead) and by campaign results
// (contacted = Outreach or higher, meetings, QL). Pure module: no I/O.
//
// Rules:
// - Input is every `created` / `status_changed` event of ONE record. After a
//   merge the kept record owns the events of both, so the earliest reach of
//   either side wins ("gộp lấy mốc sớm nhất").
// - Reaching X means rank >= rank(X) (Target < Outreach < Meeting < QL): a
//   jump from Outreach to Qualified Lead also reaches Meeting. Pass
//   `{ exact: true }` to count only events whose status is exactly X.
// - Events with actor `migration` are the baseline: when the earliest event
//   that reaches X is a migration event, the record had X before tracking began
//   and never counts in any period ("prospect đã có Meeting ... từ migration
//   thì không tính lại").
import { STATUS_RANK, type Status } from "./vocab";
import { isMigrationActor } from "./timeline";

export type StatusEvent =
  | { type: "created"; at: Date; actor: string; status: Status }
  | { type: "status_changed"; at: Date; actor: string; to: Status };

export type FirstReach = { kind: "never" } | { kind: "baseline" } | { kind: "reached"; at: Date };

export function rank(s: Status | null | undefined): number {
  return s ? STATUS_RANK[s] : -1;
}

export function maxStatus(a: Status | null | undefined, b: Status | null | undefined): Status | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return rank(b) > rank(a) ? b : a;
}

const statusOf = (e: StatusEvent): Status => (e.type === "created" ? e.status : e.to);

/** First time the record reached `target` (see module rules). */
export function firstReach(events: readonly StatusEvent[], target: Status, opts: { exact?: boolean } = {}): FirstReach {
  const hits = events.filter((e) => (opts.exact ? statusOf(e) === target : rank(statusOf(e)) >= rank(target)));
  if (hits.length === 0) return { kind: "never" };
  // Migration events come first in time; a tie is resolved in favour of the baseline.
  if (hits.some((e) => isMigrationActor(e.actor))) {
    const earliestMigration = Math.min(...hits.filter((e) => isMigrationActor(e.actor)).map((e) => e.at.getTime()));
    const earliestOther = Math.min(Infinity, ...hits.filter((e) => !isMigrationActor(e.actor)).map((e) => e.at.getTime()));
    if (earliestMigration <= earliestOther) return { kind: "baseline" };
  }
  const at = Math.min(...hits.map((e) => e.at.getTime()));
  return { kind: "reached", at: new Date(at) };
}

/** The first reach falls in [start, end). Baseline and never do not count. */
export function reachedWithin(reach: FirstReach, start: Date, end: Date): boolean {
  return reach.kind === "reached" && reach.at.getTime() >= start.getTime() && reach.at.getTime() < end.getTime();
}

/** The record had reached the status before `end` (baseline counts as "before"). */
export function reachedBefore(reach: FirstReach, end: Date): boolean {
  return reach.kind === "baseline" || (reach.kind === "reached" && reach.at.getTime() < end.getTime());
}
