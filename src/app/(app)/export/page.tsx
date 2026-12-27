// Export (PLAN M6, Pen frame "Export"), admin only: the data export (everything,
// the list's current filter, or the rows picked on the list) and the recovery
// file, plus the latest exports. Files come from POST /api/export.
import { ExportPanel } from "@/components/export/export-panel";
import { formatInstant } from "@/components/ui/format";
import { Card, PageHeader } from "@/components/ui/primitives";
import { ACC_COLS, DEAL_COLS, PRO_COLS } from "@/domain/fields";
import { requireAdmin } from "@/server/auth/guards";
import { readCtx } from "@/server/queries/context";
import { exportOverview, recentExports } from "@/server/queries/exports";

// Same Vercel Hobby maximum as the export route (src/server/import-limits.ts EXPORT_MAX_DURATION_S).
export const maxDuration = 300;

export default async function ExportPage() {
  const actor = await requireAdmin();
  const ctx = readCtx(actor);
  const [o, log] = await Promise.all([exportOverview(ctx), recentExports(ctx)]);
  return (
    <div className="space-y-5" data-testid="export">
      <PageHeader title="Export">Two kinds of file. Only admins can export; every export is logged with who and when.</PageHeader>
      <ExportPanel
        everything={{ accounts: o.accounts, prospects: o.prospects, deals: o.deals }}
        reviews={{ pending: o.reviewsPending, decided: o.reviewsDecided }}
        columns={{ accounts: ACC_COLS.length, prospects: PRO_COLS.length, deals: DEAL_COLS.length }}
      />
      <Card className="p-5" data-testid="export-log">
        <h2 className="text-row-title font-semibold text-forest">Recent exports</h2>
        <ul className="mt-3 space-y-2.5 text-meta">
          {log.map((r) => (
            <li key={r.id} className="flex gap-4" data-testid="export-log-row">
              <span className="w-32 shrink-0 text-cool-gray">{formatInstant(r.at, ctx.tz, { time: true })}</span>
              <span className="min-w-0 text-forest">
                {r.who} · {r.kind === "data" ? "data export" : "recovery file"}
                {r.label ? ` · ${r.label}` : ""}
              </span>
            </li>
          ))}
          {log.length === 0 && <li className="text-cool-gray">No exports yet.</li>}
        </ul>
      </Card>
    </div>
  );
}
