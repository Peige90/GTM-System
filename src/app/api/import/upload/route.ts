import { routeGuard } from "@/server/auth/guards";
import { serviceCtxFor } from "@/server/services/app-ctx";
import { stageUpload } from "@/server/services/ingest";
import { uploadRequestProblem } from "@/server/upload-guard";
import { isDomainError } from "@/domain/errors";

// Vercel Hobby maximum (src/server/import-limits.ts); literal because Next.js reads it statically.
export const maxDuration = 300;

/** Upload of a research file (admin): multipart field `file`, ≤ 4 MB, ≤ 5,000 rows (PLAN M3b stageUpload). */
export async function POST(request: Request): Promise<Response> {
  const actor = await routeGuard({ admin: true });
  if (actor instanceof Response) return actor;
  const problem = uploadRequestProblem(request.headers, process.env.BETTER_AUTH_URL);
  if (problem) return Response.json({ code: problem.code }, { status: problem.status });
  let file: File | null = null;
  try {
    const form = await request.formData();
    const f = form.get("file");
    file = f instanceof File ? f : null;
  } catch {
    file = null;
  }
  if (!file) return Response.json({ code: "VALIDATION" }, { status: 400 });
  try {
    const out = await stageUpload(serviceCtxFor(actor), { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) });
    return Response.json(out, { status: 201 });
  } catch (e) {
    if (isDomainError(e)) return Response.json({ code: e.code }, { status: e.code === "FORBIDDEN" ? 403 : 400 });
    throw e;
  }
}
