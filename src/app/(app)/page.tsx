// Dashboard (SPEC §3.2, PLAN M5.3, Pen frames "Dashboard" / "Dashboard · Viewer").
// Same page for admins and viewers; it has no write controls. Sections in SPEC
// order: goals strip, campaign selector, filter bar, Action required today,
// Follow up now + New research, Accounts by status + Dormant, Campaign results.
import Link from "@/components/app-link";
import { CampaignTable, campaignPeriod } from "@/components/dashboard/campaign-table";
import { CampaignSelector } from "@/components/filters/campaign-selector";
import { MultiSelect } from "@/components/filters/multi-select";
import { accountsHref, prospectsHref, withParams } from "@/components/links";
import { formatDay, formatInstant, formatInt, formatUsdShort, monthName } from "@/components/ui/format";
import { Icon } from "@/components/ui/icons";
import { Badge, Card, Eyebrow, Notice, NumberLink, Progress, Segmented, StatusChip, TagList } from "@/components/ui/primitives";
import { CampaignResultsQuery, TodoQuery } from "@/domain/filters";
import { dashboardFilterUrl } from "@/domain/url";
import { requireUser } from "@/server/auth/guards";
import { campaignResults } from "@/server/queries/campaigns";
import { readCtx } from "@/server/queries/context";
import { actionQueue, dashboardScope, dormant, funnel, researchSignals, todo, RESEARCH_DAYS } from "@/server/queries/dashboard";
import { goalProgress, type GoalCell } from "@/server/queries/goals";
import { filterOptions } from "@/server/queries/meta";

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[v.length - 1] : v);

function greeting(tz: string): string {
  const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", hourCycle: "h23" }).format(new Date()));
  return hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
}

function GoalCard({ title, cell, money, caption, captionTitle, testId }: { title: string; cell: GoalCell; money?: boolean; caption: React.ReactNode; captionTitle?: string; testId: string }) {
  const fmt = money ? formatUsdShort : formatInt;
  return (
    <Card radius="card" className="p-4" data-testid={testId}>
      <p className="text-meta text-cool-gray">{title}</p>
      <p className="mt-2 flex items-baseline gap-1.5">
        <span className="font-serif text-heading leading-none text-forest">{cell.actual === null ? "—" : fmt(cell.actual)}</span>
        <span className="text-meta text-cool-gray">/ {cell.target === null ? "no target" : fmt(cell.target)}</span>
      </p>
      <div className="mt-3">
        <Progress value={cell.actual} max={cell.target} />
      </div>
      <div className="mt-2 line-clamp-2 text-2xs text-cool-gray" title={captionTitle}>
        {caption}
      </div>
    </Card>
  );
}

export default async function DashboardPage({ searchParams }: PageProps<"/">) {
  const actor = await requireUser();
  const ctx = readCtx(actor);
  const sp = await searchParams;
  const parsed = dashboardFilterUrl.parse(sp);
  const df = parsed.success ? parsed.data : dashboardFilterUrl.parse({}).data!;
  const todoQ = TodoQuery.safeParse({ kind: one(sp.tk), sort: one(sp.ts), dir: one(sp.td) });
  const tq = todoQ.success ? todoQ.data : TodoQuery.parse({});
  const crQ = CampaignResultsQuery.safeParse({ dim: one(sp.cdim), count: one(sp.ccount), sort: one(sp.csort), dir: one(sp.cdir) });
  const cq = crQ.success ? crQ.data : CampaignResultsQuery.parse({});
  const query = new URLSearchParams(Object.entries(sp).flatMap(([k, v]) => (v === undefined ? [] : (Array.isArray(v) ? v : [v]).map((x) => [k, x] as [string, string])))).toString();

  const scope = await dashboardScope(ctx, df);
  const [goals, queue, followUp, research, byStatus, dormantN, results, options] = await Promise.all([
    goalProgress(ctx),
    actionQueue(ctx, scope),
    todo(ctx, scope, tq),
    researchSignals(ctx, scope),
    funnel(ctx, scope),
    dormant(ctx, scope),
    campaignResults(ctx, { selection: scope.selection, ...cq }, df),
    filterOptions(ctx),
  ]);

  const selected = scope.selection === "all" || scope.selection === "running" ? null : options.campaigns.find((c) => c.id === scope.selection);
  const choices = [
    ...(scope.running.length ? [{ value: "running", label: `Running campaigns (${scope.running.length})` }] : []),
    { value: "all", label: "All campaigns" },
    ...options.campaigns.map((c) => ({ value: c.id, label: `${c.name} · ${campaignPeriod({ campaign: c })}` })),
  ];
  const qlNames = goals.qualifiedLeads.pairs.map((p) => `${p.company ?? "?"} · ${p.person ?? "?"}`).join(", ");
  const draft = goals.calls.isDraft || goals.qualifiedLeads.isDraft || goals.revenue.isDraft || goals.pipeline.isDraft;
  const tone = (alert: boolean, n: number) => (n === 0 ? "text-cool-gray" : alert ? "text-amber" : "text-forest");
  const pct = (n: number) => (byStatus.total.count ? `${Math.round((n / byStatus.total.count) * 100)}%` : "—");
  const scopeLabel = scope.selection === "all" ? "in scope" : "in this campaign";
  const bar = (param: string, label: string, opts: { value: string; label: string; count: number | null }[], sel: string[], hint?: string) => (
    <MultiSelect label={label} param={param} options={opts} selected={sel} basePath="/" query={query} reset={[]} hint={hint} />
  );

  return (
    <div className="space-y-6" data-testid="dashboard">
      <header className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-title tracking-[-1px]">
            {greeting(ctx.tz)}, {actor.name.split(" ")[0]}
          </h1>
          <p className="mt-1 text-meta text-cool-gray">{formatDay(ctx.today)}</p>
        </div>
        {actor.role === "admin" && (
          <Link href="/export" className="inline-flex items-center gap-1.5 rounded-xl border border-line bg-white px-3.5 py-2 text-meta font-semibold text-forest hover:border-leaf-soft" data-testid="dashboard-export">
            <Icon name="export" size={15} /> Export
          </Link>
        )}
      </header>
      {!parsed.success && <Notice tone="danger" title="Some filters in the address were not valid and were ignored." />}

      {/* 0. This month's goals: not filtered, not by campaign */}
      <section aria-labelledby="goals-title">
        <div className="mb-2 flex items-center gap-3">
          <h2 id="goals-title" className="font-sans text-ui font-semibold text-forest">
            This month&apos;s goals · {monthName(goals.month)}
          </h2>
          {draft && <Badge tone="amber">draft targets</Badge>}
          <span className="text-2xs text-cool-gray">not affected by the filter</span>
        </div>
        <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
          <GoalCard testId="goal-calls" title="Calls this month" cell={goals.calls} caption={goals.calls.overridden ? "Entered by an admin" : "Prospects met for the first time"} />
          <GoalCard
            testId="goal-ql"
            title="Qualified leads this month"
            cell={goals.qualifiedLeads}
            caption={qlNames || "Company · Person pairs that reached QL"}
            captionTitle={qlNames || undefined}
          />
          <GoalCard testId="goal-revenue" title={`Revenue ${goals.revenue.year}`} cell={goals.revenue} money caption="Year to date vs full-year target" />
          <GoalCard testId="goal-pipeline" title="Pipeline" cell={goals.pipeline} money caption={goals.pipeline.enteredFor ? `Last entered value (${goals.pipeline.enteredFor})` : "Not entered yet"} />
        </div>
        {goals.unlinkedQl.length > 0 && (
          <div className="mt-3">
            <Notice title="QL without a person">
              {goals.unlinkedQl.map((u) => u.company ?? "?").join(", ")} reached Qualified Lead this month with no prospect at Qualified Lead, so it is not counted. Link the person who owns the need.
            </Notice>
          </div>
        )}
      </section>

      {/* Campaign selector */}
      <section data-testid="campaign-bar" className="on-dark flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-2xl bg-sidebar px-5 py-3 text-white" aria-label="Campaign">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <Eyebrow className="text-white/70">Campaign</Eyebrow>
          <CampaignSelector value={scope.selection} choices={choices} query={query} />
          {selected && <span className="text-meta text-white/75">{campaignPeriod({ campaign: selected })}</span>}
        </div>
        <p className="text-2xs text-white/75">
          {scope.running.length ? (
            <>
              Running:{" "}
              {scope.running.map((c, i) => (
                <span key={c.id}>
                  {i > 0 && " · "}
                  <Link href={withParams(query, { campaign: c.id }, "/")} className="hover:underline">
                    {c.name}
                  </Link>
                </span>
              ))}
              {" · "}
            </>
          ) : (
            "No campaign is running today · "
          )}
          <Link href={withParams(query, { campaign: "all" }, "/")} className="hover:underline">
            All campaigns
          </Link>
        </p>
      </section>

      {/* Shared filter bar */}
      <div className="flex flex-wrap items-center gap-2" data-testid="dashboard-filters">
        <span className="text-meta text-cool-gray">Filter</span>
        {bar("tags", "Tags", [...options.tags, { value: "none", label: "(no tag)", count: options.untagged }], df.tags, "Matches the account or any of its prospects")}
        {bar("country", "Country", [...options.country, { value: "none", label: "(no country)", count: null }], df.country)}
        {bar("region", "Region", options.region, df.region)}
        {bar("industry", "Industry", options.industry, df.industry)}
        {bar("businessLine", "Business line", options.businessLine, df.businessLine)}
        {(df.tags.length || df.country.length || df.region.length || df.industry.length || df.businessLine.length) > 0 && (
          <Link href={withParams(query, { tags: undefined, country: undefined, region: undefined, industry: undefined, businessLine: undefined }, "/")} className="text-meta font-medium text-leaf hover:underline">
            Clear all
          </Link>
        )}
      </div>

      {/* a. Action required today */}
      <section aria-labelledby="actions-title">
        <h2 id="actions-title" className="mb-2 font-sans text-ui font-semibold text-forest">
          Action required today <span className="ml-1 text-2xs font-normal text-cool-gray">click a number to open the list</span>
        </h2>
        <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
          {(
            [
              ["Overdue", queue.overdue, "next action past due", true],
              ["Due today", queue.dueToday, "next action due today", true],
              ["Need follow-up", queue.followUp, "Meeting or QL, 31–90 days", false],
            ] as const
          ).map(([title, cell, caption, alert]) => (
            // Amber only when there is something to do (review design 7).
            <Card radius="card" key={title} className="p-4" data-testid={`action-${title}`}>
              <p className="text-meta text-cool-gray">{title}</p>
              <p className="mt-2 font-serif text-heading leading-none">
                <NumberLink href={accountsHref(cell.accounts.filter)} value={formatInt(cell.accounts.count)} label={`${title} accounts`} className={tone(alert, cell.accounts.count)} />
                <span className="mx-1.5 text-cool-gray">·</span>
                <NumberLink href={prospectsHref(cell.prospects.filter)} value={formatInt(cell.prospects.count)} label={`${title} prospects`} className={tone(alert, cell.prospects.count)} />
              </p>
              <p className="mt-2 text-2xs text-cool-gray">accounts · prospects · {caption}</p>
            </Card>
          ))}
          <Card radius="card" className="p-4" data-testid="action-research">
            <p className="text-meta text-cool-gray">New research, not contacted</p>
            <p className="mt-2 font-serif text-heading leading-none text-leaf-soft">
              <NumberLink href={accountsHref(queue.newResearch.accounts.filter)} value={formatInt(queue.newResearch.accounts.count)} label="New research accounts" />
            </p>
            <p className="mt-2 text-2xs text-cool-gray">accounts with research in the last {RESEARCH_DAYS} days, still Target</p>
          </Card>
        </div>
      </section>

      {/* b. Follow up now + c. New research */}
      <div className="grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Card radius="card" className="p-5" data-testid="follow-up">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-sans text-ui font-semibold text-forest">
              Follow up now <Badge tone="gray">{formatInt(followUp.counts.all)}</Badge>
            </h2>
            <span className="text-2xs text-cool-gray">Due next actions, plus Meeting or QL untouched 31–90 days</span>
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <Segmented
              items={(
                [
                  ["all", `All ${formatInt(followUp.counts.all)}`],
                  ["account", `Accounts ${formatInt(followUp.counts.account)}`],
                  ["prospect", `Prospects ${formatInt(followUp.counts.prospect)}`],
                ] as const
              ).map(([k, label]) => ({ label, href: withParams(query, { tk: k === "all" ? undefined : k }, "/"), active: tq.kind === k }))}
            />
            <Segmented
              items={(
                [
                  ["priority", "Priority (overdue first)", "asc"],
                  ["lastTouch", "Last touch", "asc"],
                  ["name", "Name", "asc"],
                ] as const
              ).map(([k, label, dir]) => ({
                label: tq.sort === k ? `${label} ${tq.dir === "asc" ? "↑" : "↓"}` : label,
                href: withParams(query, { ts: k === "priority" ? undefined : k, td: tq.sort === k ? (tq.dir === "asc" ? "desc" : "asc") : dir === "asc" ? undefined : dir }, "/"),
                active: tq.sort === k,
              }))}
            />
          </div>
          <ul className="mt-3 divide-y divide-line">
            {followUp.rows.map((r) => (
              <li key={`${r.kind}:${r.id}`} className="grid grid-cols-[72px_minmax(0,1fr)_auto_110px] items-center gap-3 py-2.5" data-testid="todo-row">
                <span className="text-2xs text-cool-gray">{r.kind === "account" ? "Account" : "Prospect"}</span>
                <span className="min-w-0">
                  <Link
                    href={r.kind === "account" ? `/accounts/${r.accountId}` : `/accounts/${r.accountId}?prospect=${r.id}`}
                    className="block truncate font-medium text-forest hover:underline"
                    title={[r.name, r.kind === "prospect" ? r.detail : null].filter(Boolean).join(" · ")}
                  >
                    {r.name ?? "(no name)"}
                    {r.kind === "prospect" && r.detail ? <span className="font-normal text-body"> · {r.detail}</span> : null}
                  </Link>
                  <span className="flex items-center gap-1.5 text-2xs text-cool-gray">
                    {r.country ?? "No country"} <TagList tags={r.tags} empty={null} />
                  </span>
                </span>
                <StatusChip status={r.status} />
                <span className={`text-right text-meta ${r.priority < 2 ? "text-amber" : "text-cool-gray"}`}>{r.label}</span>
              </li>
            ))}
            {followUp.rows.length === 0 && <li className="py-6 text-center text-meta text-cool-gray">Nothing to follow up.</li>}
          </ul>
          <p className="mt-3 text-2xs text-cool-gray">
            {followUp.counts[tq.kind] > followUp.rows.length ? `Showing the first ${followUp.rows.length}. ` : ""}
            Full lists:{" "}
            <NumberLink href={accountsHref(followUp.drill.accounts.filter)} value={formatInt(followUp.drill.accounts.count)} className="font-medium text-leaf" label="Follow up now accounts" /> accounts ·{" "}
            <NumberLink href={prospectsHref(followUp.drill.prospects.filter)} value={formatInt(followUp.drill.prospects.count)} className="font-medium text-leaf" label="Follow up now prospects" /> prospects
          </p>
        </Card>

        <Card radius="card" className="p-5" data-testid="research">
          <h2 className="font-sans text-ui font-semibold text-forest">New research · last {RESEARCH_DAYS} days</h2>
          <p className="mt-3 flex items-baseline gap-2">
            <span className="font-serif text-[40px] leading-none text-leaf-soft">
              <NumberLink href={accountsHref(research.total.filter)} value={formatInt(research.total.count)} label="Accounts with new research" />
            </span>
            <span className="text-2xs text-cool-gray">
              accounts with new research ·{" "}
              <NumberLink href={accountsHref(research.stillTarget.filter)} value={formatInt(research.stillTarget.count)} className="text-forest" label="Still in Target" /> still in Target
            </span>
          </p>
          <Eyebrow className="mt-4 text-cool-gray">By campaign</Eyebrow>
          <ul className="mt-1 space-y-1 text-meta">
            {research.byTag.map((t) => (
              <li key={t.tag.id} className="flex justify-between gap-2">
                <span className="truncate">{t.tag.name}</span>
                <NumberLink href={accountsHref(t.drill.filter)} value={formatInt(t.drill.count)} className="font-medium text-forest" />
              </li>
            ))}
            {research.byTag.length === 0 && <li className="text-cool-gray">—</li>}
          </ul>
          <Eyebrow className="mt-4 text-cool-gray">By country</Eyebrow>
          <ul className="mt-1 space-y-1 text-meta">
            {research.byCountry.map((c) => (
              <li key={c.country ?? "none"} className="flex justify-between gap-2">
                <span className="truncate">{c.country ?? "(no country)"}</span>
                <NumberLink href={accountsHref(c.drill.filter)} value={formatInt(c.drill.count)} className="font-medium text-forest" />
              </li>
            ))}
            {research.byCountry.length === 0 && <li className="text-cool-gray">—</li>}
          </ul>
          <Eyebrow className="mt-4 text-cool-gray">Latest</Eyebrow>
          <ul className="mt-1 space-y-2">
            {research.latest.map((r) => (
              <li key={r.eventId} className="text-meta">
                <Link href={`/accounts/${r.accountId}?tab=timeline&research=1`} className="font-medium text-forest hover:underline">
                  {r.company ?? "(no name)"} · {formatInstant(r.at, ctx.tz, { short: true })}
                </Link>
                <p className="text-2xs text-cool-gray">
                  {r.sourceLabel} · {r.excerpt}
                </p>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      {/* d. Accounts by status + e. Dormant */}
      <div className="grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Card radius="card" className="p-5" data-testid="funnel">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-sans text-ui font-semibold text-forest">Accounts by status</h2>
            <span className="text-2xs text-cool-gray">
              <NumberLink href={accountsHref(byStatus.total.filter)} value={formatInt(byStatus.total.count)} /> of {formatInt(byStatus.all)} {scopeLabel} · click a number to open the list
            </span>
          </div>
          <div className="mt-4 grid grid-cols-4 divide-x divide-line">
            {byStatus.byStatus.map((s) => (
              <div key={s.status} className="px-4 first:pl-0">
                <Eyebrow>{s.status}</Eyebrow>
                <p className="mt-2 font-serif text-[40px] leading-none text-forest">
                  <NumberLink href={accountsHref(s.drill.filter)} value={formatInt(s.drill.count)} label={`${s.status} accounts`} />
                </p>
                <div className="mt-3 w-4/5">
                  <Progress value={s.drill.count} max={byStatus.total.count} />
                </div>
                <p className="mt-2 text-2xs text-cool-gray">{pct(s.drill.count)} of scope</p>
              </div>
            ))}
          </div>
          <p className="mt-4 text-2xs text-cool-gray">
            Outcome ·{" "}
            {byStatus.byOutcome.map((o, i) => (
              <span key={o.outcome}>
                {i > 0 && " · "}
                {o.outcome} <NumberLink href={accountsHref(o.drill.filter)} value={formatInt(o.drill.count)} className="text-forest" />
              </span>
            ))}
          </p>
        </Card>
        <Card radius="card" className="p-5" data-testid="dormant">
          <h2 className="font-sans text-ui font-semibold text-forest">Dormant</h2>
          <p className={`mt-3 font-serif text-[40px] leading-none ${tone(true, dormantN.total.count)}`}>
            <NumberLink href={accountsHref(dormantN.total.filter)} value={formatInt(dormantN.total.count)} label="Dormant accounts" />
          </p>
          <p className="mt-3 text-2xs text-cool-gray">Outreach or above, outcome not closed, no touch for 90+ days or no date.</p>
          <ul className="mt-3 space-y-2 text-meta">
            {dormantN.buckets.map((b) => (
              <li key={b.bucket} className="grid grid-cols-[96px_minmax(0,1fr)_40px] items-center gap-2">
                <span>{b.bucket === "90-180" ? "90–180 days" : b.bucket === "180+" ? "180+ days" : "No last touch"}</span>
                <Progress value={b.drill.count} max={dormantN.total.count} />
                <NumberLink href={accountsHref(b.drill.filter)} value={formatInt(b.drill.count)} className="text-right font-medium text-forest" />
              </li>
            ))}
          </ul>
        </Card>
      </div>

      {/* f. Campaign results */}
      <Card radius="card" className="p-5" data-testid="campaign-results">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-sans text-ui font-semibold text-forest">Campaign results · counted inside each run</h2>
          <div className="flex gap-2">
            <Segmented
              items={[
                { label: "Campaign", href: withParams(query, { cdim: undefined }, "/"), active: cq.dim === "campaign" },
                { label: "Country", href: withParams(query, { cdim: "country" }, "/"), active: cq.dim === "country" },
              ]}
            />
            <Segmented
              items={[
                { label: "Count accounts", href: withParams(query, { ccount: undefined }, "/"), active: cq.count === "account" },
                { label: "Count prospects", href: withParams(query, { ccount: "prospect" }, "/"), active: cq.count === "prospect" },
              ]}
            />
          </div>
        </div>
        <CampaignTable
          results={results}
          sort={cq}
          sortHref={(s) => withParams(query, { csort: s.sort, cdir: s.dir }, "/")}
          highlight={(r) => r.campaign?.state === "running" ? scope.selection === "running" || scope.selection === r.key : scope.selection === r.key}
        />
      </Card>
    </div>
  );
}
