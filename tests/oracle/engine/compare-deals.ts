// P-9 (gate G5, Critic C1): every DEAL_COLS cell of the deals PY's DB.__init__
// read from the recovery file against the app's gtm.deals. Deals are paired by
// Deal ID; deals without one by (Account key, Deal name, Create date, rank among
// equals). Comparator rules of parity (compare-state sameValue); Amount USD
// numerically to the cent. Returns mismatch counts per class, never values.
import { DEAL_COLS, DEAL_FIELDS } from "../../../src/domain/fields";
import { todate } from "../../../src/domain/normalize";
import { type Cols, type Typed, pyText } from "./dump";

/** One app deal as stored: Account key of its account and the field values as text (dates YYYY-MM-DD, amount numeric text). */
export type AppDeal = { accountKey: string; company: string | null; fields: Record<string, string | null> };

const FIELD_OF = new Map(DEAL_FIELDS.map((f) => [f.excel, f]));
const nz = (v: string | null | undefined) => (v == null ? "" : v);

function same(col: string, py: string | null, app: string | null): boolean {
  const f = FIELD_OF.get(col);
  if (f?.kind === "number") {
    if (!nz(py) || !nz(app)) return nz(py) === nz(app);
    return Math.abs(Number(py) - Number(app)) < 0.005;
  }
  if (f?.kind === "date") return todate(py) === todate(app);
  return nz(py) === nz(app);
}

function pairKey(id: string, acc: string, name: string, created: string): string {
  return id ? `id\u0000${id}` : `x\u0000${acc}\u0000${name}\u0000${created}`;
}

export function compareDeals(py: { cols: Cols }[], app: AppDeal[]): { compared: number; mismatches: Map<string, number> } {
  const mismatches = new Map<string, number>();
  const miss = (cls: string) => mismatches.set(cls, (mismatches.get(cls) ?? 0) + 1);
  const bucket = new Map<string, AppDeal[]>();
  for (const d of app) {
    const k = pairKey(nz(d.fields.deal_id), d.accountKey, nz(d.fields.deal_name), nz(d.fields.create_date));
    bucket.set(k, [...(bucket.get(k) ?? []), d]);
  }
  if (py.length !== app.length) miss("deal_count");
  let compared = 0;
  for (const p of py) {
    const t = (col: string) => pyText(p.cols[col] as Typed | undefined);
    const k = pairKey(nz(t("Deal ID")), nz(t("Account key")), nz(t("Deal name")), nz(todate(t("Create date"))));
    const d = bucket.get(k)?.shift();
    if (!d) {
      miss("deal_unpaired");
      continue;
    }
    for (const col of DEAL_COLS) {
      compared++;
      const want = col === "Account key" ? d.accountKey : col === "Company" ? d.company : d.fields[FIELD_OF.get(col)!.id] ?? null;
      if (!same(col, t(col), want)) miss(`deal_${col.replace(/[^A-Za-z]+/g, "_").replace(/_$/, "").toLowerCase()}`);
    }
  }
  return { compared, mismatches };
}
