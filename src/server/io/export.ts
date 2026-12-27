// Data export (PLAN M6 "Export dữ liệu", admin only): three sheets with exactly
// the workbook columns, in PY's order (ACC_COLS / PRO_COLS / DEAL_COLS, PY
// 379-387), plus `Campaign / List` as the last Prospects column (prospect tags;
// PRO_COLS has none, PY keeps an unknown column as an extra one, 416-417).
//   - computed columns at export time: # Prospects, # Deals, Deal value USD,
//     # Sources; History = the record's field_conflict events (D1, PY add_hist);
//   - Account › Status = the rolled-up status, Last touch = own_last_touch,
//     Key phụ (đã gộp) = account_aliases (D9); tags joined with "; ";
//   - prospects carry the columns copied from their account (Account key,
//     Company, Segment, Country, Industry, Business line; SPEC §2);
//   - rows in PY write_workbook order (1017-1019, D5: the Snapshot order).
// A re-import of an unedited export is an empty ChangeSet (D9, AC-12): the file
// is written from the same Snapshot the import compares against. Every export
// writes one audit row and one structured log line (who / when / counts, no value).
import { z } from "zod";
import { ACC_COLS, ACCOUNT_FIELDS, DEAL_COLS, DEAL_FIELDS, PRO_COLS, PROSPECT_FIELDS, PROSPECT_TAGS_COL, type FieldDef } from "../../domain/fields";
import type { SnapshotAccount, SnapshotProspect } from "../../domain/snapshot";
import { log } from "../log";
import type { ServiceCtx } from "../services/context";
import { type ExportCounts, type ExportModel, ExportScope, readExportModel, recordExport, withExportLock } from "../services/export-model";
import { type SheetSpec, type XCell, countLongCells, dateCell, workbookBytes } from "./xlsx";

export { ExportScope } from "../services/export-model";

/** Body of POST /api/export. */
export const ExportRequest = z.discriminatedUnion("kind", [z.strictObject({ kind: z.literal("data"), scope: ExportScope }), z.strictObject({ kind: z.literal("recovery") })]);
export type ExportRequest = z.infer<typeof ExportRequest>;

/** `longCells`: cells over Excel's 32,767 characters (Excel cuts them on open; count only). */
export type ExportFile = { bytes: Uint8Array; fileName: string; counts: ExportCounts; longCells: number };

/** Stored text columns written as numbers when they hold a plain integer (Excel stores them so; s() reads them back unchanged). */
const NUMERIC_TEXT = new Set(["Employees (raw)", "Revenue (raw)", "Fit score (1-5)"]);
const PLAIN_INT = /^(0|[1-9]\d{0,14})$/;

const list = (xs: readonly string[]): string | null => xs.join("; ") || null;

function fieldCell(f: FieldDef, v: string | null | undefined): XCell {
  if (v === null || v === undefined || v === "") return null;
  if (f.kind === "date") return dateCell(v);
  if (f.kind === "number") return Number(v);
  if (NUMERIC_TEXT.has(f.excel) && PLAIN_INT.test(v)) return Number(v);
  return v;
}

const ACCOUNT_BY_COL = new Map<string, FieldDef>(ACCOUNT_FIELDS.map((f) => [f.excel, f]));
const PROSPECT_BY_COL = new Map<string, FieldDef>(PROSPECT_FIELDS.map((f) => [f.excel, f]));
const DEAL_BY_COL = new Map<string, FieldDef>(DEAL_FIELDS.map((f) => [f.excel, f]));
/** Columns a prospect row copies from its account (PY finalize 826). */
const COPIED: Record<string, keyof SnapshotAccount["fields"]> = { Company: "company", Segment: "segment", Country: "country", Industry: "industry", "Business line": "business_line" };

export type DataSheets = { Accounts: XCell[][]; Prospects: XCell[][]; Deals: XCell[][] };

/** The three data sheets (header row first) of the model's scope. Pure. */
export function dataSheets(m: ExportModel): DataSheets {
  const s = m.snapshot;
  const accById = new Map(s.accounts.map((a) => [a.id, a]));
  const order = new Map(s.accounts.map((a, i) => [a.id, i]));
  const aliases = new Map<string, string[]>();
  for (const al of s.accountAliases) aliases.set(al.accountId, [...(aliases.get(al.accountId) ?? []), al.aliasKey]);
  const prospectCount = new Map<string, number>();
  for (const p of s.prospects) prospectCount.set(p.accountId, (prospectCount.get(p.accountId) ?? 0) + 1);
  const dealCount = new Map<string, number>();
  const dealValue = new Map<string, number>();
  for (const d of m.deals) {
    dealCount.set(d.accountId, (dealCount.get(d.accountId) ?? 0) + 1);
    const amount = d.fields.amount_usd === null ? 0 : Number(d.fields.amount_usd);
    dealValue.set(d.accountId, (dealValue.get(d.accountId) ?? 0) + (Number.isFinite(amount) ? amount : 0));
  }
  const history = (k: string) => m.history.get(k)?.join("\n") || null;

  const accountRow = (a: SnapshotAccount): XCell[] =>
    ACC_COLS.map((col): XCell => {
      switch (col) {
        case "Account key":
          return a.key;
        case "Key phụ (đã gộp)":
          return list([...(aliases.get(a.id) ?? [])].sort());
        case "Campaign / List":
          return list(a.tags);
        case "Status":
          return a.status;
        case "# Prospects":
          return prospectCount.get(a.id) ?? 0;
        case "# Deals":
          return dealCount.get(a.id) ?? 0;
        case "Deal value USD":
          return Math.round((dealValue.get(a.id) ?? 0) * 100) / 100;
        case "# Sources":
          return a.sources.length;
        case "History (dữ liệu khác nhau)":
          return history(a.id);
        case "Sources":
          return list(a.sources);
        case "Data flag":
          return list(a.dataFlags);
      }
      const f = ACCOUNT_BY_COL.get(col)!;
      return fieldCell(f, (a.fields as Record<string, string | null>)[f.id]);
    });

  const prospectRow = (p: SnapshotProspect): XCell[] => {
    const a = accById.get(p.accountId)!;
    return [
      ...PRO_COLS.map((col): XCell => {
        if (col === "Prospect key") return p.key;
        if (col === "Account key") return a.key;
        if (col in COPIED) return a.fields[COPIED[col]!] || null;
        if (col === "Status") return p.status;
        if (col === "History (dữ liệu khác nhau)") return history(`p:${p.id}`);
        if (col === "Sources") return list(p.sources);
        if (col === "Data flag") return list(p.dataFlags);
        const f = PROSPECT_BY_COL.get(col)!;
        return fieldCell(f, (p.fields as Record<string, string | null>)[f.id]);
      }),
      list(p.tags),
    ];
  };

  const accounts = s.accounts.filter((a) => m.accountIds === null || m.accountIds.has(a.id));
  const prospects = s.prospects.filter((p) => m.prospectIds === null || m.prospectIds.has(p.id));
  // PY 1019: account order, then Create date (as text), then the stored order.
  const deals = m.deals
    .filter((d) => order.has(d.accountId) && (m.accountIds === null || m.accountIds.has(d.accountId)))
    .sort((x, y) => order.get(x.accountId)! - order.get(y.accountId)! || (x.fields.create_date ?? "").localeCompare(y.fields.create_date ?? "") || x.seq - y.seq);
  const dealRow = (d: ExportModel["deals"][number]): XCell[] => {
    const a = accById.get(d.accountId)!;
    return DEAL_COLS.map((col): XCell => (col === "Account key" ? a.key : col === "Company" ? a.fields.company || null : fieldCell(DEAL_BY_COL.get(col)!, d.fields[DEAL_BY_COL.get(col)!.id])));
  };
  return {
    Accounts: [[...ACC_COLS], ...accounts.map(accountRow)],
    Prospects: [[...PRO_COLS, PROSPECT_TAGS_COL], ...prospects.map(prospectRow)],
    Deals: [[...DEAL_COLS], ...deals.map(dealRow)],
  };
}

export const countsOf = (d: DataSheets): ExportCounts => ({ accounts: d.Accounts.length - 1, prospects: d.Prospects.length - 1, deals: d.Deals.length - 1 });

export const dataSheetSpecs = (d: DataSheets): SheetSpec[] => [
  { name: "Accounts", rows: d.Accounts },
  { name: "Prospects", rows: d.Prospects },
  { name: "Deals", rows: d.Deals },
];

/** File name of a data export: a date only, never a filter value or a name (no PII in headers or logs). */
export const dataFileName = (today: string) => `gtm-export-${today}.xlsx`;

/** Builds the data export of `scope` (admin), records the audit row, logs counts only. */
export async function exportData(ctx: ServiceCtx, scope: ExportScope): Promise<ExportFile> {
  return withExportLock(ctx, async (tx) => {
    const t0 = performance.now();
    const model = await readExportModel(tx, ctx, scope);
    const sheets = dataSheets(model);
    const specs = dataSheetSpecs(sheets);
    const bytes = await workbookBytes(specs, new Date());
    const counts = countsOf(sheets);
    const longCells = countLongCells(specs);
    await recordExport(ctx, "data", scope.type, counts, tx);
    log.info("export_data", { scope: scope.type, ...counts, longCells, bytes: bytes.byteLength, ms: Math.round(performance.now() - t0) });
    return { bytes, fileName: dataFileName(model.today), counts, longCells };
  });
}
