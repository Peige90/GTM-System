// PLAN §1 / M0.7: tests/oracle/vendor/gtm_merge.py is a byte copy of the pinned
// PY source. CI also runs `sha256sum -c` in the python-oracle job.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/** PLAN §1 "Phiên bản nguồn được ghim": Consolidated Database/tools/gtm_merge.py. */
const PINNED_GTM_MERGE_SHA256 = "c77d8675a11a1e00f68bb31ef41b99e08d8694c0b325fe7bef5434447e388cde";
const ORACLE = path.resolve(import.meta.dirname, "../oracle");

describe("vendored oracle", () => {
  it("gtm_merge.py is byte-identical to the source pinned in PLAN §1", () => {
    const sha = createHash("sha256").update(readFileSync(path.join(ORACLE, "vendor/gtm_merge.py"))).digest("hex");
    expect(sha).toBe(PINNED_GTM_MERGE_SHA256);
    expect(readFileSync(path.join(ORACLE, "vendor/SHA256SUMS"), "utf8")).toBe(`${PINNED_GTM_MERGE_SHA256}  gtm_merge.py\n`);
  });

  it("the oracle runtime is pinned: Python 3.9, openpyxl and its dependency with hashes", () => {
    expect(readFileSync(path.join(ORACLE, ".python-version"), "utf8").trim()).toBe("3.9");
    const req = readFileSync(path.join(ORACLE, "requirements.txt"), "utf8");
    expect(req).toMatch(/^openpyxl==\d+\.\d+\.\d+ \\$/m);
    expect(req).toMatch(/^et-xmlfile==\d+\.\d+\.\d+ \\$/m);
    expect(req.match(/--hash=sha256:[0-9a-f]{64}/g)?.length).toBeGreaterThanOrEqual(2);
  });
});
