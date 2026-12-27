// The M6 data export (src/server/io/export.ts dataSheets) of a Snapshot, as the
// tables the reader yields (header row + body, PY header mapping), for the D9 /
// AC-12 engine tests. Two deals on the first two accounts (Market "Vietnam",
// which PY's ingest_file would read as a Country alias) prove the Deals sheet
// is skipped. The file round trip (exceljs write → reader) is covered by
// tests/unit/export-xlsx.test.ts and tests/integration/export-roundtrip.test.ts.
import { mapHeaders } from "@/domain/aliases";
import type { EngineTable } from "@/domain/engine/index";
import type { Snapshot } from "@/domain/snapshot";
import { dataSheets } from "@/server/io/export";
import type { ExportModel } from "@/server/services/export-model";

export function exportModel(s: Snapshot, parts: Partial<ExportModel> = {}): ExportModel {
  const deals = s.accounts.slice(0, 2).map((a, i) => ({ accountId: a.id, seq: i + 1, fields: { deal_id: `D-${i + 1}`, deal_name: `Deal ${i + 1}`, market: "Vietnam", amount_usd: "1000", create_date: "2026-11-02" } as Record<string, string | null> }));
  return { snapshot: s, accountIds: null, prospectIds: null, deals, history: new Map(), reviews: [], batches: [], sources: [], today: "2027-03-15", tz: "Asia/Ho_Chi_Minh", ...parts };
}

export function exportTables(s: Snapshot): EngineTable[] {
  const d = dataSheets(exportModel(s));
  const t = (sheet: string, grid: (string | number | Date | null)[][]): EngineTable => ({ sheet, headers: grid[0] as string[], mapping: mapHeaders(grid[0] as string[]), body: grid.slice(1) });
  return [t("Accounts", d.Accounts), t("Prospects", d.Prospects), t("Deals", d.Deals)];
}
