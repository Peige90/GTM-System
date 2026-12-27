// services/ingest (PLAN M3b, P-3, D9, D14, D15): import of a research file in
// three steps.
//   stageUpload  ≤ 4 MB, ≤ 5,000 rows; parses the file (reader.ts), stores the
//                rows and the suggested mapping (map_headers) in import_batches.
//                Its own transaction; operational metadata (no write lock).
//   preview      data_version and the Snapshot in ONE REPEATABLE READ READ ONLY
//                transaction; runs the engine (D9 app export → ingestAppExport)
//                and counts the research entries to create (D15). Writes only the
//                batch's preview_summary / preview_data_version (own transaction).
//   commit       READ COMMITTED with the write lock. It names the preview it
//                confirms (`previewId`, a new id per preview): another preview
//                since then (other mapping / source / tag) → `stale` with the
//                latest summary (G4 security S2). If data_version moved since
//                the preview, re-runs the engine, stores the new summary (new
//                id) and returns `stale` without writing anything else (P-3); otherwise
//                applies the ChangeSet, writes the research entries and their
//                sources (D15), tags the rows with the campaign tag chosen, marks
//                the batch committed and drops its staged rows. A failure marks
//                the batch failed with a code (own transaction).
// Staged rows hold customer data; they are deleted at commit and after 24 hours.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { ALIASES, type AliasField, guessLlm } from "../../domain/aliases";
import type { ChangeSet } from "../../domain/changeset";
import { APP_EXPORT_SHEETS, type EngineTable, ingestAppExport, ingestTables, isAppExport } from "../../domain/engine/index";
import { DomainError, isDomainError } from "../../domain/errors";
import { s, type Cell } from "../../domain/normalize";
import { stripControl } from "../../domain/text";
import { type ReaderCell, readTableRows } from "../../domain/reader";
import { composeResearchBody, researchContentHash } from "../../domain/research";
import type { Snapshot } from "../../domain/snapshot";
import { SourceLabel, events as E, type TimelineEventInput, sourceLabels } from "../../domain/timeline";
import { expireStaleImportBatches } from "../cron/daily";
import { MAX_APP_EXPORT_ROWS, MAX_IMPORT_ROWS, MAX_STAGED_PER_ADMIN, MAX_UPLOAD_BYTES } from "../import-limits";
import { log } from "../log";
import { applyChangeSet, insertEvents } from "./apply";
import { NoWrite, type ServiceCtx, type Tx, actorOf, assertAdmin, jsonParam, nowOf, readDataVersion, tzOf, withWriteLock } from "./context";
import { loadSnapshot } from "./snapshot";

export { MAX_IMPORT_ROWS, MAX_UPLOAD_BYTES } from "../import-limits";

const MAPPABLE = new Set<string>(ALIASES.map(([f]) => f));
const RESEARCH_FIELDS = { signal: "why_now_signal", angle: "outreach_angle", notes: "notes" } as const;

type StoredCell = string | number | boolean | null | { d: string };
type StoredTable = { sheet: string; headers: string[]; body: StoredCell[][] };
export type ImportMode = "standard" | "app-export";
/**
 * Column index → canonical field, per table (in file order). `ignore` (G4,
 * the wizard's "Ignore") drops the column entirely; a column with no entry is
 * unmapped and goes to Notes like PY (905, 945).
 */
export type TableMapping = [number, string][];
export const IGNORE = "ignore";

/** Stored cell; text loses the C0 controls an .xlsx cannot carry (src/domain/text.ts, gate G5 C7). */
const encode = (c: ReaderCell): StoredCell => (c instanceof Date ? { d: c.toISOString() } : typeof c === "string" ? stripControl(c) : c);
const decode = (c: StoredCell): Cell => (c !== null && typeof c === "object" ? new Date(c.d) : c);

/** llm_source of the batch row migrate-excel writes (scripts/lib/migrate-excel-core.ts MIGRATE_MARKER). */
const MIGRATE_MARKER = "migrate-excel";

/**
 * G-PII in the app (build plan §3.4 "đường import ghi vào production", G3 reading):
 * the app cannot read the Mac's decisions, so a production database accepts an
 * import only after migrate-excel — which enforces the G-PII decision and the
 * check:db --pre-pii PASS — has loaded it. Local and test databases are not gated.
 */
async function assertImportAllowed(db: ServiceCtx["db"] | Tx): Promise<void> {
  const { rows } = await db.execute<{ env: string | null; migrated: boolean }>(sql`
    SELECT environment AS env, EXISTS (SELECT 1 FROM gtm.import_batches WHERE status = 'committed' AND llm_source = ${MIGRATE_MARKER}) AS migrated FROM gtm.app_meta WHERE id = 1`);
  if (rows[0]?.env === "production" && !rows[0].migrated) throw new DomainError("PII_GATE", "Imports open after the data migration has run on production.");
}

/** Advisory lock class of the per-admin staged-batch cap (two-key form: class, hash of the user id). */
const STAGE_LOCK = 0x67746d02;

/** Batches that still hold staged rows — staged, or failed (kept 24 h for a retry) — count against the cap. */
async function assertStagedRoom(db: ServiceCtx["db"] | Tx, userId: string): Promise<void> {
  const { rows } = await db.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM gtm.import_batches WHERE created_by = ${userId} AND status IN ('staged', 'failed') AND staged_rows IS NOT NULL`);
  if (rows[0]!.n >= MAX_STAGED_PER_ADMIN) throw new DomainError("IMPORT_TOO_MANY_STAGED", "Commit or wait for your staged imports before uploading more.", { staged: rows[0]!.n });
}

export type StageResult = { batchId: string; mode: ImportMode; rows: number; tables: { sheet: string; headers: string[]; mapping: TableMapping }[] };

export async function stageUpload(ctx: ServiceCtx, file: { name: string; bytes: Uint8Array }): Promise<StageResult> {
  assertAdmin(ctx);
  const name = z.string().trim().min(1).max(255).parse(file.name.split(/[\\/]/).at(-1));
  if (file.bytes.byteLength > MAX_UPLOAD_BYTES) throw new DomainError("IMPORT_TOO_LARGE", "The file is larger than 4 MB.");
  await assertImportAllowed(ctx.db);
  const now = nowOf(ctx);
  await expireStaleImportBatches(ctx.db, now);
  // Cheap early refusal before parsing; the authoritative count runs again under the lock below.
  await assertStagedRoom(ctx.db, ctx.actor.userId);
  let read;
  try {
    read = await readTableRows(file.bytes, name);
  } catch (e) {
    if (isDomainError(e)) throw e;
    throw new DomainError("IMPORT_UNREADABLE", "The file could not be read.");
  }
  if (!read.length) throw new DomainError("IMPORT_NO_HEADER", "No header row with a company column was found.");
  // Mode from the headers alone (no rows needed), so the row cap can depend on it.
  const mode: ImportMode = isAppExport(read.map((t) => ({ sheet: t.sheet, headers: t.headers, mapping: t.mapping, body: [] }))) ? "app-export" : "standard";
  // App export: only the Accounts and Prospects sheets D9 reads are kept — Deals and any other sheet are neither
  // counted nor stored in staged_rows (they hold customer data D9 never uses; G5 security review).
  const tables = mode === "app-export" ? read.filter((t) => t.sheet === APP_EXPORT_SHEETS.accounts || t.sheet === APP_EXPORT_SHEETS.prospects) : read;
  const rows = tables.reduce((n, t) => n + t.body.length, 0);
  const mapping: TableMapping[] = tables.map((t) => [...t.mapping]);
  // Caps: an app export 10,000 Accounts + Prospects rows (user, 27/12, lowered from 20,000); a research file 5,000 rows.
  if (mode === "app-export" && rows > MAX_APP_EXPORT_ROWS) throw new DomainError("IMPORT_TOO_MANY_ROWS", "The exported file has more than 10,000 account and prospect rows.", { rows });
  if (mode === "standard" && rows > MAX_IMPORT_ROWS) throw new DomainError("IMPORT_TOO_MANY_ROWS", "The file has more than 5,000 rows.", { rows });
  const stored: StoredTable[] = tables.map((t) => ({ sheet: t.sheet, headers: t.headers, body: t.body.map((r) => r.map(encode)) }));
  let llm = guessLlm(name);
  if (!llm) for (const t of tables) for (const [i, f] of t.mapping) if (f === "source") for (const r of t.body) llm ||= guessLlm(r[i] ?? null);
  // Count and insert under one transaction-scoped lock (per admin), so parallel uploads cannot pass the cap.
  const ins = await ctx.db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${STAGE_LOCK}, hashtext(${ctx.actor.userId}))`);
    await assertStagedRoom(tx, ctx.actor.userId);
    const { rows: r } = await tx.execute<{ id: string }>(sql`
      INSERT INTO gtm.import_batches (status, file_name, llm_source, rows_read, staged_rows, mapping, source_label, created_by, created_at)
      VALUES ('staged', ${name}, ${llm || null}, ${rows}, ${JSON.stringify({ mode, tables: stored })}::jsonb, ${JSON.stringify(mapping)}::jsonb, ${sourceLabels.import(name)}, ${ctx.actor.userId}, ${now})
      RETURNING id`);
    return r;
  });
  log.info("import_staged", { rows, tables: tables.length, mode });
  return { batchId: ins[0]!.id, mode, rows, tables: tables.map((t, i) => ({ sheet: t.sheet, headers: t.headers, mapping: mapping[i]! })) };
}

/** Ignored columns reach the engine with an empty header: ingest_file skips header-less columns (no Notes entry). */
function engineTables(stored: readonly StoredTable[], mapping: readonly TableMapping[]): EngineTable[] {
  return stored.map((t, i) => {
    const m = mapping[i] ?? [];
    const ignored = new Set(m.filter(([, f]) => f === IGNORE).map(([c]) => c));
    return {
      sheet: t.sheet,
      headers: t.headers.map((h, c) => (ignored.has(c) ? "" : h)),
      mapping: new Map(m.filter(([, f]) => f !== IGNORE)),
      body: t.body.map((r) => r.map(decode)),
    };
  });
}

type Batch = {
  id: string;
  status: string;
  staged_rows: { mode: ImportMode; tables: StoredTable[] } | null;
  mapping: TableMapping[];
  source_label: string;
  tag_id: string | null;
  preview_data_version: string | null;
  preview_summary: ImportSummary | null;
  file_name: string;
};

async function loadBatch(db: ServiceCtx["db"] | Tx, id: string, lock = false): Promise<Batch> {
  const { rows } = await db.execute<Batch>(sql`
    SELECT id, status, staged_rows, mapping, source_label, tag_id, preview_data_version::text AS preview_data_version, preview_summary, file_name
    FROM gtm.import_batches WHERE id = ${z.uuid().parse(id)} ${lock ? sql`FOR UPDATE` : sql``}`);
  const b = rows[0];
  if (!b) throw new DomainError("NOT_FOUND", "Import not found.");
  if (!(b.status === "staged" || b.status === "failed") || !b.staged_rows) throw new DomainError("BATCH_STATE", "This import can no longer be previewed or committed.", { status: b.status });
  return b;
}

export const PreviewOptions = z.strictObject({
  /** Per table, column index → field, or `ignore` (dropped, not even in Notes); a column left out goes to Notes. Default: the stored suggestion. */
  mapping: z.array(z.array(z.tuple([z.int().nonnegative().max(1_000), z.string()]))).optional(),
  sourceLabel: SourceLabel.optional(),
  /** Campaign tag put on every row's account (and prospect when the row has a person). */
  tagId: z.uuid().nullable().optional(),
});

export type ImportSummary = ChangeSet["summary"] & {
  mode: ImportMode;
  accountUpdates: number;
  prospectUpdates: number;
  conflicts: number;
  reviewsNew: number;
  /** D15: research entries the commit will create. */
  researchNew: number;
  skippedRows: { row: number; reason: string }[];
  dataVersion: number;
  /** Id of this preview (random, new each time): the commit names the preview it confirms. */
  previewId: string;
};

type Planned = { accountRef: string; prospectRef: string | null; body: string; hash: string; parts: Record<string, string | null> };

/** Runs the engine on the staged rows and plans the research entries (D15; none for an app export). */
function runImport(snapshot: Snapshot, stored: { mode: ImportMode; tables: StoredTable[] }, mapping: readonly TableMapping[], sourceLabel: string): { cs: ChangeSet; research: Planned[]; summary: ImportSummary } {
  const tables = engineTables(stored.tables, mapping);
  const t0 = performance.now();
  const cs = stored.mode === "app-export" ? ingestAppExport(tables, { snapshot, sourceLabel }) : ingestTables(tables, { snapshot, sourceLabel, clock: { now: () => new Date(0) }, timeZone: "UTC", mode: "standard" });
  const engineMs = Math.round(performance.now() - t0);
  const research: Planned[] = [];
  if (stored.mode === "standard") {
    const known = new Set(snapshot.researchHashes.map((h) => `${h.accountId}|${h.prospectId ?? ""}|${h.contentHash}`));
    const cells: Record<number, Record<string, string | null>> = {};
    let n = 0;
    for (const t of tables) {
      for (const row of t.body) {
        const parts: Record<string, string | null> = { why_now_signal: null, outreach_angle: null, notes: null };
        for (const [i, f] of t.mapping) if (f in RESEARCH_FIELDS && i < row.length) parts[RESEARCH_FIELDS[f as keyof typeof RESEARCH_FIELDS]] = s(row[i]) || null;
        cells[n++] = parts;
      }
    }
    for (const ref of cs.rowRefs) {
      const parts = cells[ref.row]!;
      const body = composeResearchBody(parts as { why_now_signal: string | null; outreach_angle: string | null; notes: string | null });
      if (!body) continue;
      const hash = researchContentHash(body);
      const k = `${ref.accountRef}|${ref.prospectRef ?? ""}|${hash}`;
      research.push({ accountRef: ref.accountRef, prospectRef: ref.prospectRef, body, hash, parts });
      if (!known.has(k)) known.add(k);
      else research[research.length - 1]!.body = "";
    }
  }
  const summary: ImportSummary = {
    ...cs.summary,
    mode: stored.mode,
    accountUpdates: cs.accounts.update.length,
    prospectUpdates: cs.prospects.update.length,
    conflicts: cs.events.filter((e) => e.type === "field_conflict").length,
    reviewsNew: cs.reviews.create.length,
    researchNew: research.filter((r) => r.body).length,
    skippedRows: cs.skippedRows.map((r) => ({ row: r.row, reason: r.reason })),
    dataVersion: snapshot.dataVersion,
    previewId: randomUUID(),
  };
  log.info("import_engine", { rows: cs.summary.rows, engineMs, merges: cs.merges.length });
  return { cs, research, summary };
}

function resolveMapping(b: Batch, override: z.infer<typeof PreviewOptions>["mapping"]): TableMapping[] {
  if (!override) return b.mapping;
  const tables = b.staged_rows!.tables;
  if (override.length !== tables.length) throw new DomainError("VALIDATION", "One mapping per table is needed.");
  return override.map((m, i) => {
    const seen = new Set<string>();
    const out: TableMapping = [];
    const cols = new Set<number>();
    for (const [col, field] of m) {
      if (col >= tables[i]!.headers.length) throw new DomainError("VALIDATION", "Mapping points past the last column.");
      if (cols.has(col)) throw new DomainError("VALIDATION", "A column is mapped twice.", { col });
      cols.add(col);
      if (field === IGNORE) {
        out.push([col, IGNORE]);
        continue;
      }
      if (!MAPPABLE.has(field)) throw new DomainError("VALIDATION", "Unknown field in the mapping.", { field });
      if (seen.has(field)) throw new DomainError("VALIDATION", "A field is mapped twice.", { field });
      seen.add(field);
      out.push([col, field as AliasField]);
    }
    return out;
  });
}

export async function preview(ctx: ServiceCtx, batchId: string, optsInput: unknown = {}): Promise<ImportSummary> {
  assertAdmin(ctx);
  const opts = PreviewOptions.parse(optsInput);
  const b = await loadBatch(ctx.db, batchId);
  const mapping = resolveMapping(b, opts.mapping);
  const sourceLabel = opts.sourceLabel ?? b.source_label;
  const tagId = opts.tagId === undefined ? b.tag_id : opts.tagId;
  if (tagId) await requireTag(ctx.db, tagId);
  const snapshot = await ctx.db.transaction(async (tx) => loadSnapshot(tx), { isolationLevel: "repeatable read", accessMode: "read only" });
  const { summary } = runImport(snapshot, b.staged_rows!, mapping, sourceLabel);
  await ctx.db.execute(sql`
    UPDATE gtm.import_batches SET mapping = ${JSON.stringify(mapping)}::jsonb, source_label = ${sourceLabel}, tag_id = ${tagId}, llm_source = coalesce(llm_source, ${guessLlm(sourceLabel) || null}),
      preview_summary = ${JSON.stringify(summary)}::jsonb, preview_data_version = ${summary.dataVersion}, skipped_rows = ${JSON.stringify(summary.skippedRows)}::jsonb
    WHERE id = ${b.id}`);
  return summary;
}

async function requireTag(db: ServiceCtx["db"] | Tx, tagId: string): Promise<string> {
  const { rows } = await db.execute<{ name: string }>(sql`SELECT name FROM gtm.campaign_tags WHERE id = ${tagId}`);
  if (!rows[0]) throw new DomainError("NOT_FOUND", "Tag not found.");
  return rows[0].name;
}

export type CommitResult = { kind: "committed"; summary: ImportSummary; researchCreated: number; researchSourcesAdded: number } | { kind: "stale"; summary: ImportSummary };

/** Commit (P-3): `previewId` is the preview the admin saw; another preview since, or a write since → stale, nothing else written. */
export async function commit(ctx: ServiceCtx, batchId: string, previewIdInput: unknown): Promise<CommitResult> {
  assertAdmin(ctx);
  const id = z.uuid().parse(batchId);
  const previewId = z.uuid().parse(previewIdInput);
  try {
    return await withWriteLock<CommitResult>(ctx, async (tx, current) => {
      await assertImportAllowed(tx);
      const b = await loadBatch(tx, id, true);
      if (b.preview_data_version === null || !b.preview_summary) throw new DomainError("BATCH_STATE", "Preview the import before committing it.");
      // Another preview (other mapping, source label or tag) replaced the one confirmed: show the latest, write nothing.
      if (b.preview_summary.previewId !== previewId) return new NoWrite({ kind: "stale" as const, summary: b.preview_summary });
      const snapshot = await loadSnapshot(tx);
      const run = runImport(snapshot, b.staged_rows!, b.mapping, b.source_label);
      if (Number(b.preview_data_version) !== current) {
        await tx.execute(sql`UPDATE gtm.import_batches SET preview_summary = ${JSON.stringify(run.summary)}::jsonb, preview_data_version = ${current}, skipped_rows = ${JSON.stringify(run.summary.skippedRows)}::jsonb WHERE id = ${b.id}`);
        return new NoWrite({ kind: "stale" as const, summary: run.summary });
      }
      const at = nowOf(ctx);
      const cs = run.cs;
      if (b.tag_id) {
        const name = await requireTag(tx, b.tag_id);
        cs.tags.ensure.push(name);
        for (const r of cs.rowRefs) {
          cs.tags.add.push({ entity: "account", ref: r.accountRef, tagName: name });
          if (r.prospectRef) cs.tags.add.push({ entity: "prospect", ref: r.prospectRef, tagName: name });
        }
      }
      const applied = await applyChangeSet(tx, cs, { actor: actorOf(ctx), sourceLabel: b.source_label, importBatchId: b.id, at });
      const research = await writeResearch(tx, run.research, applied, { actor: actorOf(ctx), sourceLabel: b.source_label, importBatchId: b.id, at });
      const sm = run.summary;
      await tx.execute(sql`
        UPDATE gtm.import_batches SET status = 'committed', staged_rows = NULL, run_at = ${at}, rows_read = ${sm.rows}, accounts_new = ${sm.accountsNew}, accounts_matched = ${sm.accountsMatched},
          prospects_new = ${sm.prospectsNew}, prospects_matched = ${sm.prospectsMatched}, review_pairs = ${sm.reviews}, rows_skipped = ${sm.skipped},
          preview_summary = ${JSON.stringify(sm)}::jsonb, skipped_rows = ${JSON.stringify(sm.skippedRows)}::jsonb, error_code = NULL
        WHERE id = ${b.id}`);
      log.info("import_committed", { rows: sm.rows, accountsNew: sm.accountsNew, prospectsNew: sm.prospectsNew, merges: cs.merges.length, research: research.created, tz: tzOf(ctx) });
      return { kind: "committed" as const, summary: sm, researchCreated: research.created, researchSourcesAdded: research.sources };
    });
  } catch (e) {
    const code = isDomainError(e) ? e.code : "COMMIT_FAILED";
    if (!(isDomainError(e) && (e.code === "BATCH_STATE" || e.code === "NOT_FOUND" || e.code === "FORBIDDEN" || e.code === "PII_GATE"))) {
      await ctx.db.execute(sql`UPDATE gtm.import_batches SET status = 'failed', error_code = ${code} WHERE id = ${id} AND status IN ('staged', 'failed')`);
    }
    log.error("import_commit_failed", e, { code });
    throw e;
  }
}

/** D15: one research entry per row with mapped research content; an entry that exists gets the source instead. */
async function writeResearch(
  tx: Tx,
  planned: readonly Planned[],
  applied: { accountId(r: string): string; prospectId(r: string): string },
  ctx: { actor: TimelineEventInput["actor"]; sourceLabel: string; importBatchId: string; at: Date },
): Promise<{ created: number; sources: number }> {
  if (!planned.length) return { created: 0, sources: 0 };
  const rows = planned.map((p) => ({ a: applied.accountId(p.accountRef), p: p.prospectRef ? applied.prospectId(p.prospectRef) : null, h: p.hash, body: p.body, parts: p.parts }));
  const fresh = rows.filter((r) => r.body);
  const ids = await insertEvents(
    tx,
    fresh.map((r) =>
      E.research(ctx, { accountId: r.a, prospectId: r.p }, { origin: "import", title: null, body: r.body, link: null, parts: r.parts as { why_now_signal: string | null; outreach_angle: string | null; notes: string | null } }, r.h),
    ),
  );
  // Every row (new or already known) points its source at the oldest live entry of its (account, prospect, hash).
  const res = await tx.execute(sql`
    INSERT INTO gtm.research_sources (event_id, source_label, import_batch_id, observed_at)
    SELECT DISTINCT ON (e.id) e.id, ${ctx.sourceLabel}, ${ctx.importBatchId}::uuid, ${ctx.at}::timestamptz
    FROM jsonb_to_recordset(${jsonParam(rows.map((r) => ({ a: r.a, p: r.p, h: r.h })))}) AS u(a uuid, p uuid, h text)
    CROSS JOIN LATERAL (
      SELECT id FROM gtm.timeline_events
      WHERE type = 'research' AND account_id = u.a AND prospect_id IS NOT DISTINCT FROM u.p AND content_hash = u.h AND superseded_by IS NULL AND deleted_at IS NULL
      ORDER BY created_at, id LIMIT 1
    ) e
    ON CONFLICT DO NOTHING`);
  const added = res.rowCount ?? 0;
  return { created: ids.length, sources: added - ids.length };
}

/**
 * Discard a staged (or failed) import without committing it (G6): its staged rows are dropped and it becomes
 * `expired` with error code DISCARDED — the same end state as the daily expiry, so nothing new in the schema.
 * Writes no business record and does not touch data_version. Used by the wizard's "Discard" and by the
 * production perf probe (smoke:prod --perf: preview only, then discard).
 */
export async function discard(ctx: ServiceCtx, batchId: string): Promise<{ discarded: boolean }> {
  assertAdmin(ctx);
  const id = z.uuid().parse(batchId);
  // One transaction: the batch change and its audit row (who discarded which batch; G6 review S5).
  const rows = await ctx.db.transaction(async (tx) => {
    const { rows: r } = await tx.execute<{ id: string; rows_read: number }>(sql`
      UPDATE gtm.import_batches SET status = 'expired', staged_rows = NULL, error_code = 'DISCARDED'
      WHERE id = ${id} AND status IN ('staged', 'failed') RETURNING id, rows_read`);
    if (r.length) {
      await tx.execute(sql`
        INSERT INTO gtm.user_audit (actor_kind, actor_user_id, action, target_user_id, target_label, detail, created_at)
        VALUES ('user', ${ctx.actor.userId}, 'import_discarded', NULL, ${`import ${id}`}, ${JSON.stringify({ batchId: id, rows: r[0]!.rows_read })}::jsonb, ${nowOf(ctx)})`);
    }
    return r;
  });
  log.info("import_discarded", { discarded: rows.length });
  return { discarded: rows.length === 1 };
}

/** Data version the batch was previewed at (UI shows "preview is stale" before commit). */
export async function batchPreviewVersion(ctx: ServiceCtx, batchId: string): Promise<{ preview: number | null; current: number }> {
  assertAdmin(ctx);
  const b = await loadBatch(ctx.db, batchId);
  return { preview: b.preview_data_version === null ? null : Number(b.preview_data_version), current: await readDataVersion(ctx.db) };
}
