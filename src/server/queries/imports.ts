// Import wizard reads (PLAN M5.6), admin only: the batch list (failed batches
// included) and one batch with its tables, suggested mapping, an example value
// per column, and the stored preview. Writes go through import#previewAction /
// import#commitAction and the upload route (services/ingest).
import "server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { ImportSummary } from "../services/ingest";
import { assertAdmin, type ReadCtx } from "./context";

export type BatchRow = {
  id: string;
  fileName: string | null;
  status: "staged" | "committed" | "failed" | "expired";
  sourceLabel: string | null;
  createdAt: Date;
  runAt: Date | null;
  rowsRead: number | null;
  accountsNew: number | null;
  accountsMatched: number | null;
  prospectsNew: number | null;
  prospectsMatched: number | null;
  reviewPairs: number | null;
  rowsSkipped: number | null;
  errorCode: string | null;
  createdByName: string | null;
};

const BATCH_COLUMNS = sql`
  b.id, b.file_name AS "fileName", b.status, b.source_label AS "sourceLabel", b.created_at AS "createdAt", b.run_at AS "runAt",
  b.rows_read AS "rowsRead", b.accounts_new AS "accountsNew", b.accounts_matched AS "accountsMatched", b.prospects_new AS "prospectsNew",
  b.prospects_matched AS "prospectsMatched", b.review_pairs AS "reviewPairs", b.rows_skipped AS "rowsSkipped", b.error_code AS "errorCode",
  u.name AS "createdByName"`;

/** The latest batches, newest first (the migration's batch included). */
export async function listBatches(ctx: ReadCtx, limit = 50): Promise<BatchRow[]> {
  assertAdmin(ctx);
  const { rows } = await ctx.db.execute<BatchRow>(sql`
    SELECT ${BATCH_COLUMNS} FROM gtm.import_batches b LEFT JOIN gtm.auth_user u ON u.id = b.created_by
    ORDER BY b.created_at DESC, b.id LIMIT ${Math.min(Math.max(limit, 1), 200)}`);
  return rows;
}

export type BatchTable = {
  sheet: string;
  headers: string[];
  /** Column index → suggested or chosen field. */
  mapping: [number, string][];
  /** First non-empty value of each column (≤ 60 characters), for the mapping step. */
  examples: (string | null)[];
};

export type BatchDetail = BatchRow & {
  mode: "standard" | "app-export" | null;
  tagId: string | null;
  tables: BatchTable[];
  previewSummary: ImportSummary | null;
  previewDataVersion: number | null;
  currentDataVersion: number;
  skippedRows: { row: number; reason: string }[];
};

type StoredCell = string | number | boolean | null | { d: string };
const cellText = (c: StoredCell): string | null => {
  if (c === null || c === "") return null;
  const t = typeof c === "object" ? c.d.slice(0, 10) : String(c);
  return t.length > 60 ? `${t.slice(0, 60)}…` : t;
};

export async function importBatch(ctx: ReadCtx, id: string): Promise<BatchDetail | null> {
  assertAdmin(ctx);
  if (!z.uuid().safeParse(id).success) return null;
  const { rows } = await ctx.db.execute<
    BatchRow & {
      tagId: string | null;
      staged: { mode: "standard" | "app-export"; tables: { sheet: string; headers: string[]; body: StoredCell[][] }[] } | null;
      mapping: [number, string][][] | null;
      previewSummary: ImportSummary | null;
      previewDataVersion: string | null;
      currentDataVersion: string;
      skippedRows: { row: number; reason: string }[] | null;
    }
  >(sql`
    SELECT ${BATCH_COLUMNS}, b.tag_id AS "tagId", b.staged_rows AS staged, b.mapping, b.preview_summary AS "previewSummary",
      b.preview_data_version::text AS "previewDataVersion", b.skipped_rows AS "skippedRows",
      (SELECT data_version::text FROM gtm.app_meta WHERE id = 1) AS "currentDataVersion"
    FROM gtm.import_batches b LEFT JOIN gtm.auth_user u ON u.id = b.created_by WHERE b.id = ${id}`);
  const r = rows[0];
  if (!r) return null;
  const { staged, mapping, previewDataVersion, currentDataVersion, skippedRows, ...rest } = r;
  const tables: BatchTable[] = (staged?.tables ?? []).map((t, i) => ({
    sheet: t.sheet,
    headers: t.headers,
    mapping: mapping?.[i] ?? [],
    examples: t.headers.map((_, col) => {
      for (const row of t.body) {
        const v = cellText(row[col] ?? null);
        if (v) return v;
      }
      return null;
    }),
  }));
  return {
    ...rest,
    mode: staged?.mode ?? r.previewSummary?.mode ?? null,
    tables,
    previewDataVersion: previewDataVersion === null ? null : Number(previewDataVersion),
    currentDataVersion: Number(currentDataVersion),
    skippedRows: skippedRows ?? [],
  };
}
