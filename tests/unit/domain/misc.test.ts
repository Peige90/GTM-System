import { describe, expect, it } from "vitest";
import { emptyChangeSet } from "@/domain/changeset";
import * as engine from "@/domain/engine";
import { DomainError, ERROR_CODES, isDomainError } from "@/domain/errors";
import { ACCOUNT_FIELDS, ACC_COLS, DEAL_COLS, DEAL_FIELDS, PRO_COLS, PROSPECT_FIELDS } from "@/domain/fields";
import { composeResearchBody, normalizeResearchContent, researchContentHash } from "@/domain/research";
import { fixedClock } from "@/domain/time";

describe("fields", () => {
  it("every workbook column is stored or deliberately derived (PLAN §3.3)", () => {
    const accDerived = ["Key phụ (đã gộp)", "Campaign / List", "# Prospects", "# Deals", "Deal value USD", "History (dữ liệu khác nhau)", "# Sources"];
    expect([...ACCOUNT_FIELDS.map((f) => f.excel), ...accDerived].sort()).toEqual([...ACC_COLS].sort());
    const proDerived = ["Account key", "Company", "Segment", "Country", "Industry", "Business line", "History (dữ liệu khác nhau)"];
    expect([...PROSPECT_FIELDS.map((f) => f.excel), ...proDerived].sort()).toEqual([...PRO_COLS].sort());
    expect([...DEAL_FIELDS.map((f) => f.excel), "Account key", "Company"].sort()).toEqual([...DEAL_COLS].sort());
  });
});

describe("errors", () => {
  it("codes are their own names; DomainError carries safe details", () => {
    for (const [k, v] of Object.entries(ERROR_CODES)) expect(k).toBe(v);
    const e = new DomainError("KEY_COLLISION", "collision", { withId: "x" });
    expect(isDomainError(e, "KEY_COLLISION")).toBe(true);
    expect(isDomainError(e, "STALE")).toBe(false);
    expect(isDomainError(new Error("x"))).toBe(false);
  });
});

describe("engine signatures (port landed in G2)", () => {
  const ctx = {
    snapshot: { dataVersion: 0, accounts: [], prospects: [], accountAliases: [], prospectAliases: [], reviews: [], conflicts: [], researchHashes: [] },
    sourceLabel: "Import: x.csv",
    clock: fixedClock("2027-01-01T00:00:00Z"),
    timeZone: "Asia/Ho_Chi_Minh",
    mode: "standard" as const,
  };
  it("entry points run on an empty snapshot; an app export goes through ingestAppExport, not ingest_file (D9)", () => {
    expect(engine.ingestRecords([], {}, ctx)).toEqual(emptyChangeSet());
    expect(engine.finalize(ctx)).toEqual(emptyChangeSet());
    expect(engine.checkInvariants(ctx.snapshot).ok).toBe(true);
    for (const c of [() => engine.mergeRecords("account", "a", "b", null, ctx), () => engine.editFields("account", "a", {}, {}, ctx)]) {
      try {
        c();
        throw new Error("expected NOT_FOUND");
      } catch (e) {
        expect(isDomainError(e, "NOT_FOUND")).toBe(true);
      }
    }
    expect(() => engine.ingestRecords([], {}, { ...ctx, mode: "app-export" })).toThrow(DomainError);
    expect(engine.ingestAppExport([], ctx)).toEqual(emptyChangeSet());
  });
});

describe("research content (D15)", () => {
  it("composes only mapped research cells and hashes normalized content", () => {
    expect(composeResearchBody({ why_now_signal: null, outreach_angle: " ", notes: null })).toBeNull();
    const body = composeResearchBody({ why_now_signal: "Raised a round", outreach_angle: null, notes: "Hiring" })!;
    expect(body).toBe("**Why now / Signal:** Raised a round\n\n**Notes:** Hiring");
    expect(researchContentHash(body)).toBe(researchContentHash(`  ${body.replace(/ /g, "  ")}\n`));
    expect(researchContentHash(body)).not.toBe(researchContentHash(body.toLowerCase()));
    expect(normalizeResearchContent("Café")).toBe("Café");
  });
});
