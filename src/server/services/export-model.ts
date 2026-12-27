// What an export reads (PLAN M6, gate G5): the engine Snapshot (the same loader
// the import uses, so a re-import compares against exactly what was written —
// AC-12), plus what the Snapshot does not carry: deals, the History lines
// (field_conflict events, D1), and for the recovery file the review rows, the
// merge log (committed import batches) and the Sources sheet. One REPEATABLE
// READ READ ONLY transaction, so every sheet shows the same moment.
//
// Scope (data export only; the recovery file is always the whole database):
//   all       every account, prospect and deal;
//   filter    the list's filter (its URL query string, parsed with the list's own
//             codec) and the search text, both sent in a POST body — never a URL
//             (user decision 26/12). Accounts mode: the matching accounts with all
//             their prospects and deals. Prospects mode: the matching prospects,
//             their accounts and those accounts' deals;
//   selected  ids picked on the list (same rule per mode).
// Also writes the export audit row (user_audit, append-only for gtm_app): who,
// when, kind, scope and counts — never a value.
import { sql } from "drizzle-orm";
import { z } from "zod";
import { DomainError } from "../../domain/errors";
import { DEAL_FIELDS } from "../../domain/fields";
import { AccountFilter, ProspectFilter } from "../../domain/filters";
import type { Snapshot } from "../../domain/snapshot";
import { formatHistoryLine } from "../../domain/timeline";
import { parseListState } from "../../domain/url";
import type { ReviewDecision } from "../../domain/vocab";
import { buildAccountWhere, buildProspectWhere } from "../queries/where";
import { type ServiceCtx, type Tx, assertAdmin, inSequence, nowOf, todayOf, tzOf, uuidArray } from "./context";
import { fieldSelect, loadSnapshot } from "./snapshot";

/** Upper bound of a selection (a list page holds ≤ 100 rows; select-all across pages is not offered). */
export const MAX_SELECTED = 5_000;

export const ExportScope = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("all") }),
  z.strictObject({ type: z.literal("filter"), query: z.string().max(4_000), q: z.string().max(200).optional() }),
  z.strictObject({ type: z.literal("selected"), mode: z.enum(["accounts", "prospects"]), ids: z.array(z.uuid()).min(1).max(MAX_SELECTED) }),
]);
export type ExportScope = z.infer<typeof ExportScope>;

export type DealRow = { accountId: string; seq: number; fields: Record<string, string | null> };
export type ReviewRow = {
  entity: "account" | "prospect";
  decision: Exclude<ReviewDecision, "superseded">;
  reason: string | null;
  /** Current key of the record when it still exists, else the key captured at detection (PLAN M6). */
  keyA: string;
  keyB: string;
  labelA: string;
  labelB: string;
  detectedAt: Date;
  decidedAt: Date | null;
};
export type BatchRow = {
  runAt: Date | null;
  fileName: string | null;
  llmSource: string | null;
  rowsRead: number | null;
  accountsNew: number | null;
  accountsMatched: number | null;
  prospectsNew: number | null;
  prospectsMatched: number | null;
  reviewPairs: number | null;
  rowsSkipped: number | null;
  note: string | null;
};
export type SourceRow = { kind: "source" | "excluded"; name: string; type: string | null; rowsUsed: string | null; trust: string | null; link: string | null; note: string | null; reason: string | null };

export type ExportModel = {
  snapshot: Snapshot;
  /** Records in scope (null = all). */
  accountIds: ReadonlySet<string> | null;
  prospectIds: ReadonlySet<string> | null;
  deals: DealRow[];
  /** History lines per record: account id, or `p:<prospect id>` (D1, PY add_hist format). */
  history: ReadonlyMap<string, string[]>;
  /** Recovery file only. */
  reviews: ReviewRow[];
  batches: BatchRow[];
  sources: SourceRow[];
  /** Calendar day of the export in APP_TIMEZONE (file name). */
  today: string;
  tz: string;
};

export type ExportCounts = { accounts: number; prospects: number; deals: number };

/** llm_source of the batches migrate-excel itself writes (marker, normalization): not rows of the Excel merge log. */
const MIGRATE_MARKER = "migrate-excel";

const DEAL_DEFS = DEAL_FIELDS;

type Row = Record<string, unknown>;
const text = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
/** Timestamps are selected as epoch milliseconds (the driver's own timestamp parsing is not relied on). */
const instant = (v: unknown): Date | null => (v === null || v === undefined ? null : new Date(Number(v)));

async function scopeIds(tx: Tx, ctx: ServiceCtx, scope: ExportScope): Promise<{ accounts: Set<string> | null; prospects: Set<string> | null }> {
  if (scope.type === "all") return { accounts: null, prospects: null };
  let mode: "accounts" | "prospects";
  let ids: string[];
  if (scope.type === "filter") {
    const state = parseListState(new URLSearchParams(scope.query));
    if (!state.success) throw new z.ZodError(state.error.issues);
    const env = { today: todayOf(ctx), tz: tzOf(ctx) };
    const q = scope.q?.trim() || undefined;
    mode = state.data.mode;
    if (mode === "accounts") {
      const where = buildAccountWhere(AccountFilter.parse({ ...state.data.filter, q }), env);
      ids = (await tx.execute<{ id: string }>(sql`SELECT a.id FROM gtm.accounts a WHERE ${where}`)).rows.map((r) => r.id);
    } else {
      const where = buildProspectWhere(ProspectFilter.parse({ ...state.data.filter, q }), env);
      ids = (await tx.execute<{ id: string }>(sql`SELECT p.id FROM gtm.prospects p JOIN gtm.accounts pa ON pa.id = p.account_id WHERE ${where}`)).rows.map((r) => r.id);
    }
  } else {
    mode = scope.mode;
    ids = scope.ids;
  }
  if (mode === "accounts") {
    const acc = (await tx.execute<{ id: string }>(sql`SELECT id FROM gtm.accounts WHERE id = ANY(${uuidArray(ids)})`)).rows.map((r) => r.id);
    const pro = (await tx.execute<{ id: string }>(sql`SELECT id FROM gtm.prospects WHERE account_id = ANY(${uuidArray(acc)})`)).rows.map((r) => r.id);
    return { accounts: new Set(acc), prospects: new Set(pro) };
  }
  const rows = (await tx.execute<{ id: string; account_id: string }>(sql`SELECT id, account_id FROM gtm.prospects WHERE id = ANY(${uuidArray(ids)})`)).rows;
  return { accounts: new Set(rows.map((r) => r.account_id)), prospects: new Set(rows.map((r) => r.id)) };
}

/** Loads everything an export of `scope` writes (`recovery`: also reviews, merge log and Sources). Admin only. */
export async function loadExportModel(ctx: ServiceCtx, scope: ExportScope, opts: { recovery?: boolean } = {}): Promise<ExportModel> {
  assertAdmin(ctx);
  const parsed = ExportScope.parse(scope);
  return ctx.db.transaction((tx) => readExportModel(tx, ctx, parsed, opts), { isolationLevel: "repeatable read", accessMode: "read only" });
}

/** The model read inside `tx` (REPEATABLE READ: every sheet shows the same moment). */
export async function readExportModel(tx: Tx, ctx: ServiceCtx, scope: ExportScope, opts: { recovery?: boolean } = {}): Promise<ExportModel> {
  assertAdmin(ctx);
  const parsed = ExportScope.parse(scope);
  const snapshot = await loadSnapshot(tx);
  const { accounts, prospects } = await scopeIds(tx, ctx, parsed);
  const [dealRows, conflicts, reviews, batches, sources] = await inSequence([
    () => tx.execute<Row>(sql`SELECT d.account_id, d.seq::int AS seq, ${fieldSelect(DEAL_DEFS, "d")} FROM gtm.deals d`),
    () =>
      tx.execute<{ account_id: string; prospect_id: string | null; payload: Record<string, string> }>(sql`
        SELECT account_id, prospect_id, payload FROM gtm.timeline_events WHERE type = 'field_conflict' ORDER BY created_at, id`),
    () =>
      opts.recovery
        ? tx.execute<Row>(sql`
            SELECT r.kind, r.decision, r.reason, (extract(epoch from r.detected_at) * 1000)::float8 AS detected_at, (extract(epoch from r.decided_at) * 1000)::float8 AS decided_at, r.a_label, r.b_label,
              coalesce(aa.account_key, ap.prospect_key, r.a_key) AS key_a, coalesce(ba.account_key, bp.prospect_key, r.b_key) AS key_b
            FROM gtm.merge_reviews r
            LEFT JOIN gtm.accounts aa ON aa.id = r.a_account_id LEFT JOIN gtm.accounts ba ON ba.id = r.b_account_id
            LEFT JOIN gtm.prospects ap ON ap.id = r.a_prospect_id LEFT JOIN gtm.prospects bp ON bp.id = r.b_prospect_id
            WHERE r.decision <> 'superseded'
            ORDER BY (r.decision = 'pending') DESC, r.detected_at, r.id`)
        : Promise.resolve({ rows: [] as Row[] }),
    () =>
      opts.recovery
        ? tx.execute<Row>(sql`
            SELECT (extract(epoch from run_at) * 1000)::float8 AS run_at, (extract(epoch from created_at) * 1000)::float8 AS created_at, file_name, llm_source, rows_read, accounts_new, accounts_matched, prospects_new, prospects_matched, review_pairs, rows_skipped, note
            FROM gtm.import_batches WHERE status = 'committed' AND llm_source IS DISTINCT FROM ${MIGRATE_MARKER}
            ORDER BY coalesce(run_at, created_at), created_at, id`)
        : Promise.resolve({ rows: [] as Row[] }),
    () => (opts.recovery ? tx.execute<Row>(sql`SELECT kind, name, type, rows_used, trust, link, note, reason FROM gtm.sources ORDER BY kind DESC, seq, id`) : Promise.resolve({ rows: [] as Row[] })),
  ]);
  const history = new Map<string, string[]>();
  for (const c of conflicts.rows) {
    const k = c.prospect_id ? `p:${c.prospect_id}` : c.account_id;
    const p = c.payload;
    history.set(k, [...(history.get(k) ?? []), formatHistoryLine("raw" in p ? { raw: p.raw! } : { field: p.field!, current: p.current!, incoming: p.incoming!, source: p.source! })]);
  }
  const deals = dealRows.rows
    .filter((r) => accounts === null || accounts.has(String(r.account_id)))
    .map((r) => ({ accountId: String(r.account_id), seq: Number(r.seq), fields: Object.fromEntries(DEAL_DEFS.map((f) => [f.id, text(r[f.id])])) }));
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return {
    snapshot,
    accountIds: accounts,
    prospectIds: prospects,
    deals,
    history,
    reviews: reviews.rows.map((r) => ({
      entity: r.kind as "account" | "prospect",
      decision: r.decision as ReviewRow["decision"],
      reason: text(r.reason),
      keyA: String(r.key_a),
      keyB: String(r.key_b),
      labelA: String(r.a_label),
      labelB: String(r.b_label),
      detectedAt: instant(r.detected_at)!,
      decidedAt: instant(r.decided_at),
    })),
    batches: batches.rows.map((r) => ({
      runAt: instant(r.run_at) ?? instant(r.created_at),
      fileName: text(r.file_name),
      llmSource: text(r.llm_source),
      rowsRead: num(r.rows_read),
      accountsNew: num(r.accounts_new),
      accountsMatched: num(r.accounts_matched),
      prospectsNew: num(r.prospects_new),
      prospectsMatched: num(r.prospects_matched),
      reviewPairs: num(r.review_pairs),
      rowsSkipped: num(r.rows_skipped),
      note: text(r.note),
    })),
    sources: sources.rows.map((r) => ({
      kind: r.kind as "source" | "excluded",
      name: String(r.name),
      type: text(r.type),
      rowsUsed: text(r.rows_used),
      trust: text(r.trust),
      link: text(r.link),
      note: text(r.note),
      reason: text(r.reason),
    })),
    today: todayOf(ctx),
    tz: tzOf(ctx),
  };
}

/** Advisory lock class of the per-user export lock (two-key form: class, hash of the user id). */
const EXPORT_LOCK = 0x67746d03;

/**
 * Runs one export of this user at a time (gate G5 security S1) in ONE transaction on
 * one pool connection: pg_try_advisory_xact_lock(class, hashtext(user id)) first —
 * taken already: BUSY (429) — then `fn` reads the model and writes the audit row in
 * the same REPEATABLE READ transaction (security review: not a second connection).
 * Transaction scope, so it is safe behind the transaction-mode pooler.
 */
export async function withExportLock<T>(ctx: ServiceCtx, fn: (tx: Tx) => Promise<T>): Promise<T> {
  assertAdmin(ctx);
  return ctx.db.transaction(
    async (tx) => {
      const { rows } = await tx.execute<{ ok: boolean }>(sql`SELECT pg_try_advisory_xact_lock(${EXPORT_LOCK}, hashtext(${ctx.actor.userId})) AS ok`);
      if (!rows[0]!.ok) throw new DomainError("BUSY", "An export of yours is still being prepared. Try again when it has finished.");
      return fn(tx);
    },
    { isolationLevel: "repeatable read" },
  );
}

export type ExportKind = "data" | "recovery";

/** Audit row of one export (user_audit is append-only for gtm_app): counts and the scope type, never a value. */
export async function recordExport(ctx: ServiceCtx, kind: ExportKind, scope: ExportScope["type"], counts: ExportCounts, db: Tx | ServiceCtx["db"] = ctx.db): Promise<void> {
  assertAdmin(ctx);
  const scopeLabel = kind === "recovery" ? "whole database" : scope === "all" ? "everything" : scope === "filter" ? "current filter" : "selected rows";
  const label = `${scopeLabel} · ${counts.accounts} accounts · ${counts.prospects} prospects · ${counts.deals} deals`;
  await db.execute(sql`
    INSERT INTO gtm.user_audit (actor_kind, actor_user_id, action, target_user_id, target_label, detail, created_at)
    VALUES ('user', ${ctx.actor.userId}, ${kind === "data" ? "export_data" : "export_recovery"}, NULL, ${label}, ${JSON.stringify({ scope, ...counts })}::jsonb, ${nowOf(ctx)})`);
}

/** Counts of a scope without building a file (the Export page's scope options). */
export async function countExportScope(ctx: ServiceCtx, scope: ExportScope): Promise<ExportCounts> {
  assertAdmin(ctx);
  const parsed = ExportScope.parse(scope);
  return ctx.db.transaction(
    async (tx) => {
      const { accounts, prospects } = await scopeIds(tx, ctx, parsed);
      if (accounts === null) {
        const { rows } = await tx.execute<ExportCounts>(sql`SELECT (SELECT count(*)::int FROM gtm.accounts) AS accounts, (SELECT count(*)::int FROM gtm.prospects) AS prospects, (SELECT count(*)::int FROM gtm.deals) AS deals`);
        return rows[0]!;
      }
      const { rows } = await tx.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM gtm.deals WHERE account_id = ANY(${uuidArray(accounts)})`);
      return { accounts: accounts.size, prospects: prospects?.size ?? 0, deals: rows[0]!.n };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
