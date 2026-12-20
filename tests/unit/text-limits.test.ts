import { describe, expect, it } from "vitest";
import { ChangeSet, emptyChangeSet } from "@/domain/changeset";
import { FieldValue, TEXT_MAX } from "@/domain/timeline";

// A long Notes cell (PY add_note keeps appending; an Excel cell holds 32,767 chars) must not
// fail validation in import, migration or the B′ wrapper (G0b review change 1).
describe("text limits", () => {
  const long = "n".repeat(40_000);

  it("accepts an Excel-max cell and more, up to TEXT_MAX", () => {
    expect(TEXT_MAX).toBeGreaterThanOrEqual(100_000);
    expect(FieldValue.safeParse("x".repeat(32_767)).success).toBe(true);
    expect(FieldValue.safeParse("x".repeat(TEXT_MAX)).success).toBe(true);
    expect(FieldValue.safeParse("x".repeat(TEXT_MAX + 1)).success).toBe(false);
  });

  it("lets a ChangeSet carry a 40k-character Notes value", () => {
    const cs = emptyChangeSet();
    cs.accounts.create.push({ ref: "tmp:acc:1", key: "synthetic|vn", seq: 0, fields: { notes: long }, lockedFields: [] });
    const r = ChangeSet.safeParse(cs);
    expect(r.success, r.success ? "" : JSON.stringify(r.error.issues.slice(0, 2))).toBe(true);
  });
});
