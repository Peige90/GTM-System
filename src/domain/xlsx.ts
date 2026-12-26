// exceljs (non-streaming) workbook loading with one repair: a sheet whose Excel
// table parts are linked by a path exceljs 4.4.0 does not resolve gets
// `undefined` tables after reconcile, and `workbook.model = …` then throws a
// TypeError (worksheet.js `tables.reduce`). Cell values do not depend on table
// parts, so unresolved ones are dropped. Pure parsing of a given buffer.
import ExcelJS from "exceljs";

type Reconcile = (model: { worksheets?: ({ tables?: unknown[] } | undefined)[] }, options: unknown) => void;

export async function loadXlsx(raw: Uint8Array): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  const x = wb.xlsx as unknown as { reconcile: Reconcile };
  const reconcile = x.reconcile.bind(x);
  x.reconcile = (model, options) => {
    reconcile(model, options);
    for (const ws of model.worksheets ?? []) if (ws && Array.isArray(ws.tables)) ws.tables = ws.tables.filter((t) => t !== undefined && t !== null);
  };
  await wb.xlsx.load(raw as unknown as ArrayBuffer);
  return wb;
}
