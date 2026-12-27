// Upload route request checks (G3 security review).
import { describe, expect, it } from "vitest";
import { uploadRequestProblem } from "@/server/upload-guard";

const app = "https://gtm.example.test";
const h = (o: Record<string, string>) => new Headers(o);

describe("uploadRequestProblem", () => {
  it("needs the app's own Origin and a Content-Length within the limit", () => {
    expect(uploadRequestProblem(h({ origin: app, "content-length": "1000" }), app)).toBeNull();
    expect(uploadRequestProblem(h({ "content-length": "1000" }), app)).toEqual({ status: 403, code: "ORIGIN" });
    expect(uploadRequestProblem(h({ origin: "https://evil.test", "content-length": "1000" }), app)).toEqual({ status: 403, code: "ORIGIN" });
    expect(uploadRequestProblem(h({ origin: app, "content-length": "1000" }), undefined)).toEqual({ status: 403, code: "ORIGIN" });
    expect(uploadRequestProblem(h({ origin: app }), app)).toEqual({ status: 411, code: "LENGTH_REQUIRED" });
    expect(uploadRequestProblem(h({ origin: app, "content-length": "abc" }), app)).toEqual({ status: 411, code: "LENGTH_REQUIRED" });
    expect(uploadRequestProblem(h({ origin: app, "content-length": String(5 * 1024 * 1024) }), app)).toEqual({ status: 413, code: "IMPORT_TOO_LARGE" });
  });
});

describe("exportRequestProblem (G5)", () => {
  it("needs the app's own Origin, a JSON body and a Content-Length within the limit", async () => {
    const { exportRequestProblem } = await import("@/server/export-guard");
    const ok = { origin: app, "content-type": "application/json", "content-length": "40" };
    expect(exportRequestProblem(h(ok), app)).toBeNull();
    expect(exportRequestProblem(h({ ...ok, "content-type": "application/json; charset=utf-8" }), app)).toBeNull();
    expect(exportRequestProblem(h({ ...ok, origin: "https://evil.test" }), app)).toEqual({ status: 403, code: "ORIGIN" });
    expect(exportRequestProblem(h({ "content-type": "application/json", "content-length": "40" }), app)).toEqual({ status: 403, code: "ORIGIN" });
    expect(exportRequestProblem(h({ ...ok, "content-type": "application/x-www-form-urlencoded" }), app)).toEqual({ status: 415, code: "CONTENT_TYPE" });
    expect(exportRequestProblem(h({ origin: app, "content-type": "application/json" }), app)).toEqual({ status: 411, code: "LENGTH_REQUIRED" });
    expect(exportRequestProblem(h({ ...ok, "content-length": String(300 * 1024) }), app)).toEqual({ status: 413, code: "TOO_LARGE" });
  });
});
