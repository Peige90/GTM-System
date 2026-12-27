// Request checks of the import upload route (G3 security review), before the
// body is read: a declared Content-Length (no unbounded chunked body) within the
// 4 MB limit plus multipart overhead, and an Origin equal to the app's own
// (BETTER_AUTH_URL) — a cross-site form post cannot stage a file. Pure.
import { MAX_UPLOAD_BYTES } from "./import-limits";

export const MULTIPART_OVERHEAD = 64 * 1024;

export type UploadProblem = { status: 403 | 411 | 413; code: "ORIGIN" | "LENGTH_REQUIRED" | "IMPORT_TOO_LARGE" };

/** The request's Origin is the app's own (BETTER_AUTH_URL); false when either is missing or unparsable. Also used by the export route. */
export function isOwnOrigin(headers: Headers, appUrl: string | undefined): boolean {
  let own: string | null = null;
  try {
    own = appUrl ? new URL(appUrl).origin : null;
  } catch {
    own = null;
  }
  return own !== null && headers.get("origin") === own;
}

export function uploadRequestProblem(headers: Headers, appUrl: string | undefined): UploadProblem | null {
  if (!isOwnOrigin(headers, appUrl)) return { status: 403, code: "ORIGIN" };
  const raw = headers.get("content-length");
  if (raw === null || !/^\d{1,12}$/.test(raw)) return { status: 411, code: "LENGTH_REQUIRED" };
  if (Number(raw) > MAX_UPLOAD_BYTES + MULTIPART_OVERHEAD) return { status: 413, code: "IMPORT_TOO_LARGE" };
  return null;
}
