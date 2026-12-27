// The P-9 deal comparator (gate G5, Critic C1) and the Deals sheet of the export:
// every DEAL_COLS cell is written and compared; emptying Amount, Deal ID or Stage
// on either side is reported.
import { describe, expect, it } from "vitest";
import { DEAL_COLS } from "@/domain/fields";
import { dataSheets } from "@/server/io/export";
import { compareDeals, type AppDeal } from "../oracle/engine/compare-deals";
import type { Cols } from "../oracle/engine/dump";
import { exportModel } from "../support/app-export";
import { acc, snap } from "../support/engine-fixtures";

const FULL = {
  deal_id: "D-100", deal_name: "Synthetic platform build", stage_hubspot: "Closed won", outcome: "Won", amount_usd: "12500.5",
  project_type: "Fixed price", service: "Engineering", industry_hubspot: "Fintech", market: "Vietnam", lead_source: "Referral",
  create_date: "2026-05-04", close_date: "2026-08-30", lost_reason_category: null, lost_reason_detail: null, owner: "Owner Synthetic",
  contact_email: "deal@synthetic.example", source: "HubSpot",
};
const a = acc({ company: "Acme", country: "Vietnam" }, { key: "acme.com" });

/** PY's view of the deal: what DB.__init__ would read from the exported cells. */
function pyDeal(row: (string | number | Date | null)[]): { cols: Cols } {
  const cols: Cols = {};
  DEAL_COLS.forEach((c, i) => {
    const v = row[i];
    cols[c] = v === null || v === undefined ? { t: "none" } : v instanceof Date ? { t: "datetime", v: v.toISOString().slice(0, 19) } : typeof v === "number" ? { t: Number.isInteger(v) ? "int" : "float", v } : { t: "str", v };
  });
  return { cols };
}

describe("Deals sheet and the P-9 deal comparator (C1)", () => {
  const model = exportModel(snap({ accounts: [a] }), { deals: [{ accountId: a.id, seq: 1, fields: { ...FULL } }] });
  const row = dataSheets(model).Deals[1]!;
  const app: AppDeal[] = [{ accountKey: "acme.com", company: "Acme", fields: { ...FULL } }];

  it("writes every DEAL_COLS cell: keys and company from the account, dates as dates, amount as a number", () => {
    expect(Object.fromEntries(DEAL_COLS.map((c, i) => [c, row[i]]))).toEqual({
      "Account key": "acme.com", Company: "Acme", "Deal ID": "D-100", "Deal name": "Synthetic platform build", "Stage (HubSpot)": "Closed won",
      Outcome: "Won", "Amount USD": 12500.5, "Project type": "Fixed price", Service: "Engineering", "Industry (HubSpot)": "Fintech", Market: "Vietnam",
      "Lead source": "Referral", "Create date": new Date("2026-05-04T00:00:00Z"), "Close date": new Date("2026-08-30T00:00:00Z"),
      "Lost reason category": null, "Lost reason detail": null, Owner: "Owner Synthetic", "Contact email": "deal@synthetic.example", Source: "HubSpot",
    });
  });

  it("an exact deal compares clean on every column", () => {
    const r = compareDeals([pyDeal(row)], app);
    expect(r.compared).toBe(DEAL_COLS.length);
    expect([...r.mismatches]).toEqual([]);
  });

  it("emptying Amount, Stage or Deal ID (on the file side or in the app) is reported", () => {
    const blank = (col: string) => row.map((v, i) => (DEAL_COLS[i] === col ? null : v));
    expect([...compareDeals([pyDeal(blank("Amount USD"))], app).mismatches.keys()]).toEqual(["deal_amount_usd"]);
    expect([...compareDeals([pyDeal(blank("Stage (HubSpot)"))], app).mismatches.keys()]).toEqual(["deal_stage_hubspot"]);
    // A missing Deal ID pairs by the other keys and still differs: unpaired.
    expect([...compareDeals([pyDeal(blank("Deal ID"))], app).mismatches.keys()]).toEqual(["deal_unpaired"]);
    const appNoAmount: AppDeal[] = [{ ...app[0]!, fields: { ...FULL, amount_usd: null } }];
    expect([...compareDeals([pyDeal(row)], appNoAmount).mismatches.keys()]).toEqual(["deal_amount_usd"]);
    expect([...compareDeals([pyDeal(row), pyDeal(row)], app).mismatches.keys()].sort()).toEqual(["deal_count", "deal_unpaired"]);
  });
});
