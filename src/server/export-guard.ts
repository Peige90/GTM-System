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

/**
 * The body as text, read with a running byte count: null as soon as it passes
 * MAX_EXPORT_BODY_BYTES, whatever Content-Length said (a lying header cannot make
 * the route buffer more).
 */
export async function readCappedBody(request: Request, max: number = MAX_EXPORT_BODY_BYTES): Promise<string | null> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) {
      await reader.cancel();
      return null;
    }
    parts.push(value);
  }
  const all = new Uint8Array(n);
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.byteLength;
  }
  return new TextDecoder().decode(all);
}
