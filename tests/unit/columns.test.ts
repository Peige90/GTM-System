// AC-18 layout storage (src/domain/columns.ts): visible ids in order, hidden ones
// as `!id`; on read, unknown ids drop and columns added since the save appear.
import { describe, expect, it } from "vitest";
import { resolveSavedColumns, storedColumns } from "@/domain/columns";

describe("saved column layouts", () => {
  it("round-trips the visible order and keeps hidden columns hidden", () => {
    const known = ["company", "country", "status", "tags"];
    const stored = storedColumns(known, ["status", "company"]);
    expect(stored).toEqual(["status", "company", "!country", "!tags"]);
    expect(resolveSavedColumns(known, stored)).toEqual(["status", "company"]);
  });

  it("drops ids that no longer exist and appends columns added since the save", () => {
    expect(resolveSavedColumns(["company", "status", "newCol"], ["status", "gone", "company", "!old"])).toEqual(["status", "company", "newCol"]);
  });

  it("nothing left visible → null (the page's defaults)", () => {
    expect(resolveSavedColumns(["company"], ["!company", "gone"])).toBeNull();
  });
});
