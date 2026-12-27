import { ZodError } from "zod";
import { isDomainError } from "@/domain/errors";
import { routeGuard } from "@/server/auth/guards";
import { exportRequestProblem, readCappedBody } from "@/server/export-guard";
import { ExportRequest, exportData } from "@/server/io/export";
import { exportRecovery } from "@/server/io/recovery";
import { serviceCtxFor } from "@/server/services/app-ctx";

// Vercel Hobby maximum (src/server/import-limits.ts EXPORT_MAX_DURATION_S); literal because Next.js reads it statically.
export const maxDuration = 300;

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/**
 * Export (PLAN M6, admin only). JSON body (ExportRequest): `{ kind: "data", scope }`
 * — everything, the list's filter and search text, or selected ids, all in the
 * body, never in the URL — or `{ kind: "recovery" }` (whole database). Answers the
 * .xlsx with a dated file name (no data in headers), never cached.
 */
export async function POST(request: Request): Promise<Response> {
  const actor = await routeGuard({ admin: true });
  if (actor instanceof Response) return actor;
  const problem = exportRequestProblem(request.headers, process.env.BETTER_AUTH_URL);
  if (problem) return Response.json({ code: problem.code }, { status: problem.status });
  const raw = await readCappedBody(request);
  if (raw === null) return Response.json({ code: "TOO_LARGE" }, { status: 413 });
  let body: ExportRequest;
  try {
    body = ExportRequest.parse(JSON.parse(raw));
  } catch {
    return Response.json({ code: "VALIDATION" }, { status: 400 });
  }
  try {
    const ctx = serviceCtxFor(actor);
    const file = body.kind === "data" ? await exportData(ctx, body.scope) : await exportRecovery(ctx);
    return new Response(file.bytes as BodyInit, {
      status: 200,
      headers: {
        "content-type": XLSX,
        "content-disposition": `attachment; filename="${file.fileName}"`,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "x-export-accounts": String(file.counts.accounts),
        "x-export-prospects": String(file.counts.prospects),
        "x-export-deals": String(file.counts.deals),
        "x-export-long-cells": String(file.longCells),
      },
    });
  } catch (e) {
    if (e instanceof ZodError) return Response.json({ code: "VALIDATION" }, { status: 400 });
    if (isDomainError(e)) return Response.json({ code: e.code }, { status: e.code === "FORBIDDEN" ? 403 : e.code === "BUSY" ? 429 : 400 });
    throw e;
  }
}
