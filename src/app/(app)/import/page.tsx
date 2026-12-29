// Import (PLAN M5.6), admin only: upload a research file, then the batch list
// (failed batches included). The wizard continues on /import/[batchId].
import Link from "@/components/app-link";
import { UploadCard } from "@/components/import/upload";
import { formatInstant, formatInt } from "@/components/ui/format";
import { Badge, Card, PageHeader } from "@/components/ui/primitives";
import { requireAdmin } from "@/server/auth/guards";
import { readCtx } from "@/server/queries/context";
import { listBatches } from "@/server/queries/imports";

// Vercel Hobby maximum for every import entry point (src/server/import-limits.ts); literal because Next.js reads it statically.
export const maxDuration = 300;

const TONE = { staged: "amber", committed: "neon", failed: "danger", expired: "gray" } as const;

export default async function ImportPage() {
  const actor = await requireAdmin();
  const ctx = readCtx(actor);
  const batches = await listBatches(ctx);
  return (
    <div className="space-y-5" data-testid="import">
      <PageHeader title="Import">Add research from a spreadsheet. Matching follows the Excel workflow: domain, LinkedIn or email first, then name and country.</PageHeader>
      <UploadCard />
      <Card className="overflow-x-auto p-2" data-testid="import-batches">
        <table className="w-full text-meta">
          <thead>
            <tr className="text-left">
              {["File", "Status", "Uploaded", "Rows", "New accounts", "New prospects", "Reviews", "Skipped"].map((h, i) => (
                <th key={h} className={`eyebrow px-3 py-2 text-cool-gray ${i >= 3 ? "text-right" : ""}`}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {batches.map((b) => (
              <tr key={b.id} className="border-t border-line" data-testid="import-batch">
                <td className="px-3 py-2">
                  <Link href={`/import/${b.id}`} className="font-medium text-forest hover:underline">
                    {b.fileName ?? "(no name)"}
                  </Link>
                  <p className="text-2xs text-cool-gray">{b.sourceLabel ?? ""}</p>
                </td>
                <td className="px-3 py-2">
                  <Badge tone={TONE[b.status]}>{b.status}</Badge>
                  {b.errorCode && <span className="ml-2 font-mono text-2xs text-danger">{b.errorCode}</span>}
                </td>
                <td className="px-3 py-2 text-cool-gray">
                  {formatInstant(b.createdAt, ctx.tz, { time: true })}
                  {b.createdByName ? ` · ${b.createdByName}` : ""}
                </td>
                {[b.rowsRead, b.accountsNew, b.prospectsNew, b.reviewPairs, b.rowsSkipped].map((n, i) => (
                  <td key={i} className="px-3 py-2 text-right tabular-nums">
                    {b.status === "committed" || i === 0 ? formatInt(n) : "—"}
                  </td>
                ))}
              </tr>
            ))}
            {batches.length === 0 && (
              <tr>
                <td colSpan={8} className="px-3 py-6 text-center text-cool-gray">
                  No imports yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
