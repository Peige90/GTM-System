// Recovery file (PLAN M6 "File khôi phục", admin only, always the whole
// database): the six sheets gtm_merge.py's DB.__init__ reads (PY 409-469), so
// the old Excel workflow can take over again (P-9):
//   Accounts / Prospects / Deals  as the data export (io/export.ts);
//   Cần kiểm tra  REVIEW_COLS (PY 390): Key A / Key B are the CURRENT keys of the
//                 records that still exist (PY answers by current key, 690-712,
//                 and remembers "No" only through finalize's dedup by key pair,
//                 842-855), the keys captured at detection when a record is gone;
//                 Loại Account / Prospect; Trạng thái `Chờ bạn chọn`,
//                 `Đã gộp (dd/mm/yyyy)` (Gộp? Yes) or `Giữ riêng (dd/mm/yyyy)`
//                 (Gộp? No); superseded reviews are left out;
//   Lịch sử gộp   LOG_COLS (PY 391) from the committed import batches (migrate-
//                 excel's own marker / normalization batches are not merge runs);
//                 Ngày chạy as PY writes it, "YYYY-MM-DD HH:MM" in APP_TIMEZONE;
//   Sources       the two titled blocks (Source / Loại, File / Lý do; PY 452-461).
// Not a full copy (PLAN §8): the timeline beyond History and Notes, research
// sources, prospect aliases, locked fields and app users have no place in Excel.
import { EXCLUDED_COLS, EXCLUDED_TITLE, LOG_COLS, REVIEW_COLS, REVIEW_STATUS_KEPT_PREFIX, REVIEW_STATUS_MERGED_PREFIX, REVIEW_STATUS_PENDING, SOURCES_COLS, SOURCES_TITLE } from "../../domain/fields";
import { dateInZone } from "../../domain/time";
import { log } from "../log";
import type { ServiceCtx } from "../services/context";
import { type ExportModel, readExportModel, recordExport, withExportLock } from "../services/export-model";
import { type DataSheets, type ExportFile, countsOf, dataSheetSpecs, dataSheets } from "./export";
import { type SheetSpec, type XCell, countLongCells, dateCell, workbookBytes } from "./xlsx";

export type RecoverySheets = DataSheets & { "Cần kiểm tra": XCell[][]; "Lịch sử gộp": XCell[][]; Sources: XCell[][] };

const ddmmyyyy = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

/** "YYYY-MM-DD HH:MM" of an instant in `tz` (PY main: now.strftime('%Y-%m-%d %H:%M')). */
function localMinute(at: Date, tz: string): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

/** The six sheets (header rows first; Sources as two titled blocks). Pure. */
export function recoverySheets(m: ExportModel): RecoverySheets {
  if (m.accountIds !== null || m.prospectIds !== null) throw new Error("The recovery file is always the whole database.");
  const reviews = m.reviews.map((r): XCell[] => {
    const decided = ddmmyyyy(dateInZone(r.decidedAt ?? r.detectedAt, m.tz));
    const status = r.decision === "pending" ? REVIEW_STATUS_PENDING : r.decision === "yes" ? `${REVIEW_STATUS_MERGED_PREFIX} (${decided})` : `${REVIEW_STATUS_KEPT_PREFIX} (${decided})`;
    const answer = r.decision === "pending" ? null : r.decision === "yes" ? "Yes" : "No";
    return [r.entity === "account" ? "Account" : "Prospect", r.labelA, r.keyA, r.labelB, r.keyB, r.reason, answer, dateCell(dateInZone(r.detectedAt, m.tz)), status];
  });
  const logRows = m.batches.map((b): XCell[] => [
    b.runAt ? localMinute(b.runAt, m.tz) : null,
    b.fileName,
    b.llmSource,
    b.rowsRead,
    b.accountsNew,
    b.accountsMatched,
    b.prospectsNew,
    b.prospectsMatched,
    b.reviewPairs,
    b.rowsSkipped,
    b.note,
  ]);
  const src = m.sources.filter((x) => x.kind === "source").map((x): XCell[] => [x.name, x.type, x.rowsUsed, x.trust, x.link, x.note]);
  const exc = m.sources.filter((x) => x.kind === "excluded").map((x): XCell[] => [x.name, x.reason]);
  return {
    ...dataSheets(m),
    "Cần kiểm tra": [[...REVIEW_COLS], ...reviews],
    "Lịch sử gộp": [[...LOG_COLS], ...logRows],
    Sources: [[SOURCES_TITLE], [...SOURCES_COLS], ...src, [], [EXCLUDED_TITLE], [...EXCLUDED_COLS], ...exc],
  };
}

export const recoverySheetSpecs = (r: RecoverySheets): SheetSpec[] => [
  ...dataSheetSpecs(r),
  { name: "Cần kiểm tra", rows: r["Cần kiểm tra"] },
  { name: "Lịch sử gộp", rows: r["Lịch sử gộp"] },
  { name: "Sources", rows: r.Sources, header: false },
];

export const recoveryFileName = (today: string) => `gtm-recovery-${today}.xlsx`;

/** Builds the recovery file of the whole database (admin), records the audit row, logs counts only. */
export async function exportRecovery(ctx: ServiceCtx): Promise<ExportFile> {
  return withExportLock(ctx, async (tx) => {
    const t0 = performance.now();
    const model = await readExportModel(tx, ctx, { type: "all" }, { recovery: true });
    const sheets = recoverySheets(model);
    const specs = recoverySheetSpecs(sheets);
    const bytes = await workbookBytes(specs, new Date());
    const counts = countsOf(sheets);
    const longCells = countLongCells(specs);
    await recordExport(ctx, "recovery", "all", counts, tx);
    log.info("export_recovery", { ...counts, longCells, reviews: model.reviews.length, batches: model.batches.length, bytes: bytes.byteLength, ms: Math.round(performance.now() - t0) });
    return { bytes, fileName: recoveryFileName(model.today), counts, longCells };
  });
}
