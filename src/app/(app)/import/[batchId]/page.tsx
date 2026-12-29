// One import batch (PLAN M5.6, Pen frame "Import Preview"): the wizard from the
// column mapping to the commit, or the committed / failed batch's summary.
// Preview and commit run in this page's function (import#previewAction,
// import#commitAction), so it carries the import maxDuration.
import Link from "@/components/app-link";
import { notFound } from "next/navigation";
import { ImportWizard } from "@/components/import/wizard";
import { formatInstant, formatInt } from "@/components/ui/format";
import { Notice, PageHeader } from "@/components/ui/primitives";
import { ALIASES } from "@/domain/aliases";
import { requireAdmin } from "@/server/auth/guards";
import { readCtx } from "@/server/queries/context";
import { importBatch } from "@/server/queries/imports";
import { allTags } from "@/server/queries/meta";

// Vercel Hobby maximum for every import entry point (src/server/import-limits.ts); literal because Next.js reads it statically.
export const maxDuration = 300;

export default async function ImportBatchPage({ params }: PageProps<"/import/[batchId]">) {
  const actor = await requireAdmin();
  const ctx = readCtx(actor);
  const { batchId } = await params;
  const [batch, tags] = await Promise.all([importBatch(ctx, batchId), allTags(ctx)]);
  if (!batch) notFound();
  const columns = batch.tables.reduce((n, t) => n + t.headers.length, 0);
  return (
    <div className="space-y-5" data-testid="import-batch-page">
      <nav className="text-meta text-cool-gray" aria-label="Breadcrumb">
        <Link href="/import" className="font-medium text-leaf hover:underline">
          Import
        </Link>{" "}
        / {batch.fileName}
      </nav>
      <PageHeader title={`Import · ${batch.fileName ?? ""}`}>
        Uploaded{batch.createdByName ? ` by ${batch.createdByName}` : ""} {formatInstant(batch.createdAt, ctx.tz, { time: true })} · {formatInt(batch.rowsRead)} rows
        {columns ? ` · ${formatInt(columns)} columns` : ""}
      </PageHeader>
      {batch.status === "expired" ? (
        <Notice title="This import expired.">Staged rows are deleted 24 hours after the upload. Upload the file again.</Notice>
      ) : (
        <ImportWizard batch={batch} tags={tags} fields={[...new Set(ALIASES.map(([f]) => f))]} />
      )}
    </div>
  );
}
