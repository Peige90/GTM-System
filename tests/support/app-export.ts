// Test double of the M6 data export (gate G5): the three sheets an export has
// (Accounts / Prospects / Deals in the workbook columns, `Campaign / List` at the
// end of Prospects), as the tables the reader yields, built from a Snapshot.
// Only for the D9 / AC-12 round-trip tests until server/io/export.ts exists.
import { ACC_COLS, ACCOUNT_FIELDS, DEAL_COLS, PRO_COLS, PROSPECT_FIELDS, PROSPECT_TAGS_COL } from "@/domain/fields";
import { mapHeaders } from "@/domain/aliases";
import type { EngineTable } from "@/domain/engine/index";
import type { Snapshot } from "@/domain/snapshot";

type Cell = string | number | Date | null;
const date = (v: string | null | undefined): Cell => (v ? new Date(`${v}T00:00:00.000Z`) : null);

export function exportTables(s: Snapshot, opts: { numbersAsNumbers?: boolean } = {}): EngineTable[] {
  const accById = new Map(s.accounts.map((a) => [a.id, a]));
  const aliases = new Map<string, string[]>();
  for (const al of s.accountAliases) aliases.set(al.accountId, [...(aliases.get(al.accountId) ?? []), al.aliasKey]);
  const pros = new Map<string, number>();
  for (const p of s.prospects) pros.set(p.accountId, (pros.get(p.accountId) ?? 0) + 1);
  const accField = new Map(ACCOUNT_FIELDS.map((f) => [f.excel, f]));
  const proField = new Map(PROSPECT_FIELDS.map((f) => [f.excel, f]));
  const num = (v: string | null | undefined): Cell => (opts.numbersAsNumbers && v && /^\d+$/.test(v) ? Number(v) : (v ?? null));
  const accounts = s.accounts.map((a) =>
    ACC_COLS.map((col): Cell => {
      if (col === "Account key") return a.key;
      if (col === "Key phụ (đã gộp)") return (aliases.get(a.id) ?? []).join("; ") || null;
      if (col === "Campaign / List") return a.tags.join("; ") || null;
      if (col === "Status") return a.status;
      if (col === "# Prospects") return pros.get(a.id) ?? 0;
      if (col === "# Deals" || col === "Deal value USD") return 0;
      if (col === "# Sources") return a.sources.length;
      if (col === "History (dữ liệu khác nhau)") return null;
      if (col === "Sources") return a.sources.join("; ") || null;
      if (col === "Data flag") return a.dataFlags.join("; ") || null;
      const f = accField.get(col);
      if (!f) return null;
      const v = (a.fields as Record<string, string | null>)[f.id];
      return f.kind === "date" ? date(v) : col === "Employees (raw)" ? num(v) : (v ?? null);
    }),
  );
  const prospects = s.prospects.map((p) => {
    const a = accById.get(p.accountId)!;
    return [...PRO_COLS, PROSPECT_TAGS_COL].map((col, i): Cell => {
      if (i === PRO_COLS.length) return p.tags.join("; ") || null;
      if (col === "Prospect key") return p.key;
      if (col === "Account key") return a.key;
      if (col === "Company") return a.fields.company ?? null;
      if (col === "Segment" || col === "Country" || col === "Industry" || col === "Business line") return (a.fields as Record<string, string | null>)[col.toLowerCase().replace(" ", "_")] ?? null;
      if (col === "Status") return p.status;
      if (col === "History (dữ liệu khác nhau)") return null;
      if (col === "Sources") return p.sources.join("; ") || null;
      if (col === "Data flag") return p.dataFlags.join("; ") || null;
      const f = proField.get(col);
      if (!f) return null;
      const v = (p.fields as Record<string, string | null>)[f.id];
      return f.kind === "date" ? date(v) : (v ?? null);
    });
  });
  const t = (sheet: string, headers: string[], body: Cell[][]): EngineTable => ({ sheet, headers, mapping: mapHeaders(headers), body });
  return [
    t("Accounts", [...ACC_COLS], accounts),
    t("Prospects", [...PRO_COLS, PROSPECT_TAGS_COL], prospects),
    t("Deals", [...DEAL_COLS], s.accounts.slice(0, 2).map((a) => DEAL_COLS.map((c) => (c === "Account key" ? a.key : c === "Company" ? (a.fields.company ?? null) : c === "Market" ? "Vietnam" : null)))),
  ];
}
