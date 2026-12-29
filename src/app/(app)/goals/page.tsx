// Goals (SPEC §3.8, PLAN M5.9, Pen frame "Goals"), admin only: click a target or
// an actual to edit it, "Mark as final" ends the draft (services/goals, goal_audit).
import Link from "@/components/app-link";
import { GoalValue, MarkFinal } from "@/components/admin/goal-editor";
import { formatInstant, formatInt, formatUsdShort, shortMonth } from "@/components/ui/format";
import { Badge, Card, Eyebrow, Notice, PageHeader } from "@/components/ui/primitives";
import { requireAdmin } from "@/server/auth/guards";
import { readCtx } from "@/server/queries/context";
import { GOAL_YEARS, goalTable, isGoalYear, type GoalCell } from "@/server/queries/goals";

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[v.length - 1] : v);

type Metric = "calls" | "qualified_leads" | "revenue";

function Pair({ cell, money, period, metric, label }: { cell: GoalCell; money?: boolean; period: string; metric: Metric; label: string }) {
  const f = money ? formatUsdShort : formatInt;
  return (
    <>
      <td className="px-3 py-2 text-right tabular-nums text-cool-gray">
        <GoalValue goal={{ period, metric }} field="target" value={cell.target} display={cell.target === null ? "—" : f(cell.target)} label={`${label} target, ${shortMonth(period)}`} />
      </td>
      <td className="px-3 py-2 text-right tabular-nums text-forest">
        <GoalValue goal={{ period, metric }} field="actual" value={cell.overridden || money ? cell.actual : null} display={cell.actual === null ? "—" : f(cell.actual)} label={`${label} actual, ${shortMonth(period)}`} />
        {cell.overridden && !money && <span className="ml-1 text-2xs text-amber" title={`Counted: ${cell.auto ?? "—"}`}>edited</span>}
      </td>
    </>
  );
}

export default async function GoalsPage({ searchParams }: PageProps<"/goals">) {
  const actor = await requireAdmin();
  const ctx = readCtx(actor);
  const sp = await searchParams;
  const y = one(sp.year);
  const year = y && isGoalYear(y) ? y : ctx.today.slice(0, 4);
  const t = await goalTable(ctx, year);
  const draft = t.months.some((m) => m.calls.isDraft || m.qualifiedLeads.isDraft || m.revenue.isDraft) || t.pipeline.isDraft;
  const draftKeys = [
    ...t.months.flatMap((m) =>
      (
        [
          ["calls", m.calls],
          ["qualified_leads", m.qualifiedLeads],
          ["revenue", m.revenue],
        ] as const
      )
        .filter(([, c]) => c.isDraft && c.target !== null)
        .map(([metric]) => ({ period: m.month, metric })),
    ),
    ...(t.pipeline.isDraft && t.pipeline.target !== null ? [{ period: year, metric: "pipeline" as const }] : []),
  ];

  return (
    <div className="space-y-5" data-testid="goals">
      <PageHeader
        title={`Goals · ${year}`}
        aside={
          draft ? (
            <span className="flex items-center gap-3">
              <Badge tone="amber">draft targets</Badge>
              <MarkFinal keys={draftKeys} year={year} />
            </span>
          ) : undefined
        }
      >
        Calls and qualified leads are counted from the timeline (first Meeting / first Qualified Lead of a prospect, not migration, not imports). Revenue and pipeline are entered by an admin.
        <span className="ml-2">
          {Number(year) > GOAL_YEARS.min && (
            <Link href={`/goals?year=${Number(year) - 1}`} className="text-leaf hover:underline">
              ← {Number(year) - 1}
            </Link>
          )}{" "}
          {Number(year) < GOAL_YEARS.max && (
            <Link href={`/goals?year=${Number(year) + 1}`} className="text-leaf hover:underline">
              {Number(year) + 1} →
            </Link>
          )}
        </span>
      </PageHeader>
      <Card className="overflow-x-auto p-2">
        <table className="w-full text-meta" data-testid="goals-table">
          <thead>
            <tr className="text-left">
              <th className="px-3 py-2"><Eyebrow>Month</Eyebrow></th>
              {["Calls · target", "Calls · actual", "Qualified leads · target", "Qualified leads · actual", "Revenue · target", "Revenue · actual"].map((h) => (
                <th key={h} className="px-3 py-2 text-right">
                  <Eyebrow>{h}</Eyebrow>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {t.months.map((m) => (
              <tr key={m.month} className="border-t border-line">
                <td className="px-3 py-2 font-medium text-forest">{shortMonth(m.month)}</td>
                <Pair cell={m.calls} period={m.month} metric="calls" label="Calls" />
                <Pair cell={m.qualifiedLeads} period={m.month} metric="qualified_leads" label="Qualified leads" />
                <Pair cell={m.revenue} period={m.month} metric="revenue" label="Revenue" money />
              </tr>
            ))}
            <tr className="border-t border-line bg-admin-bg font-semibold text-forest">
              <td className="px-3 py-2">Total {year}</td>
              <td className="px-3 py-2 text-right tabular-nums">{formatInt(t.totals.calls.target)}</td>
              <td className="px-3 py-2 text-right tabular-nums">{formatInt(t.totals.calls.actual)}</td>
              <td className="px-3 py-2 text-right tabular-nums">{formatInt(t.totals.qualifiedLeads.target)}</td>
              <td className="px-3 py-2 text-right tabular-nums">{formatInt(t.totals.qualifiedLeads.actual)}</td>
              <td className="px-3 py-2 text-right tabular-nums">{formatUsdShort(t.totals.revenue.target)}</td>
              <td className="px-3 py-2 text-right tabular-nums">{t.totals.revenue.actual === null ? "—" : formatUsdShort(t.totals.revenue.actual)}</td>
            </tr>
          </tbody>
        </table>
      </Card>
      <Card className="flex items-center justify-between p-5" data-testid="goals-pipeline">
        <div>
          <p className="font-semibold text-forest">Pipeline target</p>
          <p className="text-2xs text-cool-gray">Entered by an admin until HubSpot is synced. Click a value to change it.</p>
        </div>
        <p className="font-serif text-heading text-forest">
          <GoalValue goal={{ period: year, metric: "pipeline" }} field="actual" value={t.pipeline.actual} display={formatUsdShort(t.pipeline.actual)} label="Pipeline, entered value" /> /{" "}
          <GoalValue goal={{ period: year, metric: "pipeline" }} field="target" value={t.pipeline.target} display={formatUsdShort(t.pipeline.target)} label="Pipeline target" />
        </p>
      </Card>
      {t.unlinkedQl.length > 0 && (
        <Notice title="QL without a person">
          {t.unlinkedQl.map((u) => u.company ?? "?").join(", ")}: the account reached Qualified Lead with no prospect at Qualified Lead. Not counted until a person is linked.
        </Notice>
      )}
      <Card className="p-5">
        <h2 className="font-sans text-ui font-semibold text-forest">Edit history</h2>
        <ul className="mt-2 divide-y divide-line text-meta">
          {t.history.map((h, i) => (
            <li key={i} className="flex justify-between gap-3 py-2">
              <span>
                {h.period} · {h.metric} · {h.field}: {h.oldValue ?? "—"} → <span className="text-forest">{h.newValue ?? "—"}</span>
              </span>
              <span className="text-2xs text-cool-gray">
                {h.actor} · {formatInstant(h.at, ctx.tz, { time: true })}
              </span>
            </li>
          ))}
          {t.history.length === 0 && <li className="py-3 text-cool-gray">No edits yet.</li>}
        </ul>
      </Card>
    </div>
  );
}
