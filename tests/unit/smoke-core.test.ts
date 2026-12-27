// smoke:prod pure parts (G6): the G5 verdict (every step < 150 s ⇒ PASS, else LOWER-CAP with a smaller
// rerun) and the synthetic app-export file (detected as an app export, exact row count, under 4 MB at the cap).
import { describe, expect, it } from "vitest";
import { isAppExport } from "@/domain/engine/index";
import { readTableRows } from "@/domain/reader";
import { IMPORT_ENGINE_BUDGET_MS, MAX_APP_EXPORT_ROWS, MAX_UPLOAD_BYTES } from "@/server/import-limits";
import { probeVerdict, syntheticAppExport } from "../../scripts/lib/smoke-core";

describe("probeVerdict (G5 condition)", () => {
  it("PASS when every step is under half of maxDuration", () => {
    expect(IMPORT_ENGINE_BUDGET_MS).toBe(150_000);
    expect(probeVerdict({ stageMs: 1_100, previewMs: 105_700, commitMs: 99_800 }, 20_000)).toMatchObject({ verdict: "PASS" });
  });
  it("LOWER-CAP when a step reaches 150 s, with a rerun size no larger than 10,000", () => {
    const v = probeVerdict({ stageMs: 2_000, previewMs: 200_000, commitMs: 120_000 }, 20_000);
    expect(v.verdict).toBe("LOWER-CAP");
    expect(v.detail).toMatch(/slowest step 200 s ≥ 150 s at 20000 rows: rerun with --rows 10000 /);
    expect(probeVerdict({ stageMs: 0, previewMs: 150_000, commitMs: 0 }, 20_000).verdict).toBe("LOWER-CAP");
    expect(probeVerdict({ stageMs: 0, previewMs: 600_000, commitMs: 0 }, 20_000).detail).toMatch(/--rows 5000 /);
  });
});

describe("syntheticAppExport", () => {
  it("is read back as an app export with exactly the asked Accounts + Prospects rows", async () => {
    const bytes = await syntheticAppExport(7);
    const tables = await readTableRows(bytes, "perf-probe-app-export.xlsx");
    expect(isAppExport(tables)).toBe(true);
    const rows = Object.fromEntries(tables.map((t) => [t.sheet, t.body.length]));
    expect(rows.Accounts! + rows.Prospects!).toBe(7);
    expect(rows.Deals ?? 0).toBe(0);
  });
  it("stays under the 4 MB upload cap at 20,000 rows", async () => {
    const bytes = await syntheticAppExport(MAX_APP_EXPORT_ROWS);
    expect(bytes.byteLength).toBeLessThan(MAX_UPLOAD_BYTES);
  }, 60_000);
});
