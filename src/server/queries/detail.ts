// Account detail (PLAN M4 queries/detail.ts, SPEC §3.4, AC-6): the account
// with its prospects (and their tags), deals, and the merged timeline of the
// account and its prospects, newest first, paginated. Soft-deleted and
// superseded entries are hidden. Research entries carry every source and date
// (research_sources). Actor names are read from auth_user at read time.
import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { DetailProspectsQuery, type DetailProspectsQuery as DetailProspectsQueryT } from "../../domain/filters";
import { rollup } from "../../domain/rollup";
import { EVENT_TYPES, type EventType } from "../../domain/timeline";
import type { Status } from "../../domain/vocab";
import { accountSelect, accountTagsOf, type AccountRow } from "./accounts";
import type { ReadCtx } from "./context";
import { prospectSelect, prospectTagsOf, type ProspectRow } from "./prospects";
import { statusRank } from "./sql";

export const TIMELINE_PAGE_SIZE = 50;

export type AccountDetail = AccountRow & {
  lockedFields: string[];
  /** Where the rolled-up status comes from (SPEC §3.4 status chip). */
  statusSource: { kind: "own" } | { kind: "prospect"; prospectId: string; name: string | null };
};

export type Deal = {
  id: string;
  dealId: string | null;
  dealName: string | null;
  stageHubspot: string | null;
  outcome: string | null;
  amountUsd: string | null;
  projectType: string | null;
  service: string | null;
  closeDate: string | null;
  createDate: string | null;
  owner: string | null;
};

export type TimelineSource = { sourceLabel: string; observedAt: Date };

export type TimelineItem = {
  id: string;
  type: EventType;
  prospectId: string | null;
  prospectName: string | null;
  payload: Record<string, unknown>;
  sourceLabel: string;
  actor: string;
  /** Display name: the user's name, "Deleted user", "Migration" or "AI: <client>". */
  actorName: string;
  createdAt: Date;
  sources: TimelineSource[];
};

export type TimelinePage = { items: TimelineItem[]; total: number; page: number; pageSize: number };

export const TimelineQuery = z.strictObject({
  types: z.array(z.enum(EVENT_TYPES as [EventType, ...EventType[]])).max(EVENT_TYPES.length).default([]),
  onlyResearch: z.boolean().default(false),
  page: z.int().min(1).max(10_000).default(1),
});
export type TimelineQueryInput = z.input<typeof TimelineQuery>;

export async function getAccount(ctx: ReadCtx, id: string): Promise<AccountDetail | null> {
  if (!z.uuid().safeParse(id).success) return null;
  const { rows } = await ctx.db.execute<Omit<AccountRow, "tags"> & { lockedFields: string[] }>(sql`
    SELECT ${accountSelect(false)}, a.locked_fields AS "lockedFields" FROM gtm.accounts a WHERE a.id = ${id}`);
  const row = rows[0];
  if (!row) return null;
  const [tags, people] = await Promise.all([
    accountTagsOf(ctx, [id]),
    ctx.db.execute<{ id: string; status: Status; lastTouch: string | null; name: string | null }>(sql`
      SELECT id, status, last_touch::text AS "lastTouch", full_name AS name FROM gtm.prospects WHERE account_id = ${id} ORDER BY seq, id`),
  ]);
  const r = rollup({ ownStatus: row.ownStatus as Status, ownLastTouch: null, prospects: people.rows });
  const statusSource: AccountDetail["statusSource"] =
    r.statusSource.kind === "own"
      ? { kind: "own" }
      : { kind: "prospect", prospectId: r.statusSource.prospectId, name: people.rows.find((p) => p.id === (r.statusSource as { prospectId: string }).prospectId)?.name ?? null };
  return { ...row, tags: tags.get(id) ?? [], statusSource };
}

export async function accountProspects(ctx: ReadCtx, accountId: string, query: Partial<DetailProspectsQueryT> = {}): Promise<{ rows: ProspectRow[]; byStatus: Record<string, number> }> {
  const q = DetailProspectsQuery.parse(query);
  const d = sql.raw(q.dir === "asc" ? "ASC" : "DESC");
  const sort: SQL = q.sort === "status" ? statusRank(sql`p.status`) : q.sort === "lastTouch" ? sql`p.last_touch` : sql`lower(p.full_name)`;
  const statusCond = q.status.length ? sql`AND p.status IN (${sql.join(q.status.map((s) => sql`${s}`), sql`, `)})` : sql``;
  const [{ rows }, counts] = await Promise.all([
    ctx.db.execute<Omit<ProspectRow, "tags">>(sql`
      SELECT ${prospectSelect(false)} FROM gtm.prospects p JOIN gtm.accounts pa ON pa.id = p.account_id
      WHERE p.account_id = ${accountId} ${statusCond}
      ORDER BY ${sort} ${d} NULLS LAST, lower(p.full_name) ASC NULLS LAST, p.id`),
    ctx.db.execute<{ status: string; n: number }>(sql`SELECT status, count(*)::int AS n FROM gtm.prospects WHERE account_id = ${accountId} GROUP BY status`),
  ]);
  const tags = await prospectTagsOf(ctx, rows.map((r) => r.id));
  return { rows: rows.map((r) => ({ ...r, tags: tags.get(r.id) ?? [] })), byStatus: Object.fromEntries(counts.rows.map((c) => [c.status, c.n])) };
}

export async function accountDeals(ctx: ReadCtx, accountId: string): Promise<Deal[]> {
  const { rows } = await ctx.db.execute<Deal>(sql`
    SELECT id, deal_id AS "dealId", deal_name AS "dealName", stage_hubspot AS "stageHubspot", outcome, amount_usd::text AS "amountUsd",
      project_type AS "projectType", service, close_date::text AS "closeDate", create_date::text AS "createDate", owner
    FROM gtm.deals WHERE account_id = ${accountId} ORDER BY create_date DESC NULLS LAST, seq, id`);
  return rows;
}

function actorName(actor: string, userName: string | null): string {
  if (actor === "migration") return "Migration";
  if (actor.startsWith("ai:")) return `AI: ${actor.slice(3)}`;
  return userName ?? "Deleted user";
}

/** Timeline of the account (all its events, prospects' included) or of one prospect. */
export async function timeline(ctx: ReadCtx, scope: { accountId: string; prospectId?: string }, query: TimelineQueryInput = {}): Promise<TimelinePage> {
  const q = TimelineQuery.parse(query);
  const conds: SQL[] = [sql`e.account_id = ${scope.accountId}`, sql`e.deleted_at IS NULL`, sql`e.superseded_by IS NULL`];
  if (scope.prospectId) conds.push(sql`e.prospect_id = ${scope.prospectId}`);
  if (q.onlyResearch) conds.push(sql`e.type = 'research'`);
  else if (q.types.length) conds.push(sql`e.type IN (${sql.join(q.types.map((t) => sql`${t}`), sql`, `)})`);
  const where = sql.join(conds, sql` AND `);
  const total = (await ctx.db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM gtm.timeline_events e WHERE ${where}`)).rows[0]!.n;
  const page = Math.max(1, Math.min(q.page, Math.ceil(total / TIMELINE_PAGE_SIZE)));
  const { rows } = await ctx.db.execute<Omit<TimelineItem, "actorName" | "sources"> & { userName: string | null }>(sql`
      SELECT e.id, e.type, e.prospect_id AS "prospectId", p.full_name AS "prospectName", e.payload, e.source_label AS "sourceLabel",
        e.actor, e.created_at AS "createdAt", u.name AS "userName"
      FROM gtm.timeline_events e
      LEFT JOIN gtm.prospects p ON p.id = e.prospect_id
      LEFT JOIN gtm.auth_user u ON e.actor LIKE 'user:%' AND u.id::text = substr(e.actor, 6)
      WHERE ${where}
      ORDER BY e.created_at DESC, e.id DESC
      LIMIT ${TIMELINE_PAGE_SIZE} OFFSET ${(page - 1) * TIMELINE_PAGE_SIZE}`);
  const researchIds = rows.filter((r) => r.type === "research").map((r) => r.id);
  const sources = new Map<string, TimelineSource[]>();
  if (researchIds.length) {
    const { rows: rs } = await ctx.db.execute<{ eventId: string; sourceLabel: string; observedAt: Date }>(sql`
      SELECT event_id AS "eventId", source_label AS "sourceLabel", observed_at AS "observedAt" FROM gtm.research_sources
      WHERE event_id IN (${sql.join(researchIds.map((i) => sql`${i}`), sql`, `)}) ORDER BY observed_at, source_label`);
    for (const s of rs) sources.set(s.eventId, [...(sources.get(s.eventId) ?? []), { sourceLabel: s.sourceLabel, observedAt: s.observedAt }]);
  }
  return {
    items: rows.map(({ userName, ...r }) => ({ ...r, actorName: actorName(r.actor, userName), sources: sources.get(r.id) ?? [] })),
    total,
    page,
    pageSize: TIMELINE_PAGE_SIZE,
  };
}

/** Event counts by type for the timeline type filter. */
export async function timelineTypeCounts(ctx: ReadCtx, accountId: string): Promise<Partial<Record<EventType, number>>> {
  const { rows } = await ctx.db.execute<{ type: EventType; n: number }>(sql`
    SELECT type, count(*)::int AS n FROM gtm.timeline_events WHERE account_id = ${accountId} AND deleted_at IS NULL AND superseded_by IS NULL GROUP BY type`);
  return Object.fromEntries(rows.map((r) => [r.type, r.n]));
}

