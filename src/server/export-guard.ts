// Request checks of POST /api/export (G5), before the body is read, like the
// upload route (G3 security review): the app's own Origin (a cross-site form
// cannot trigger an export), a JSON body with a declared Content-Length within
// MAX_EXPORT_BODY_BYTES. The body itself is parsed with ExportRequest (Zod). Pure.
import { MAX_EXPORT_BODY_BYTES } from "./import-limits";
import { isOwnOrigin } from "./upload-guard";

export type ExportProblem = { status: 403 | 411 | 413 | 415; code: "ORIGIN" | "LENGTH_REQUIRED" | "TOO_LARGE" | "CONTENT_TYPE" };

export function exportRequestProblem(headers: Headers, appUrl: string | undefined): ExportProblem | null {
  if (!isOwnOrigin(headers, appUrl)) return { status: 403, code: "ORIGIN" };
  if (!/^application\/json(\s*;|$)/i.test(headers.get("content-type") ?? "")) return { status: 415, code: "CONTENT_TYPE" };
  const raw = headers.get("content-length");
  if (raw === null || !/^\d{1,12}$/.test(raw)) return { status: 411, code: "LENGTH_REQUIRED" };
  if (Number(raw) > MAX_EXPORT_BODY_BYTES) return { status: 413, code: "TOO_LARGE" };
  return null;
}
