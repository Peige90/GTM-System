// Accounts & Prospects list (SPEC §3.3, PLAN M5.4, Pen frame "Accounts List").
// Mode, filters and sort are the URL (both ways): every picker pushes a URL,
// this page parses it with the shared codec and queries with the same filter
// the dashboard counted. The free-text search is not in the URL (user decision
// 26/12): SearchableList runs it through a Server Action. Each user's column
// layout is saved (AC-18). Admins select rows for bulk tag, get the Import
// button, and export the list (filter + search) or the selected rows (M6, G5).
import Link from "@/components/app-link";
import { MultiSelect } from "@/components/filters/multi-select";
import type { HeaderFilter } from "@/components/list/list-table";
import { SearchableList } from "@/components/list/searchable-list";
import { withParams } from "@/components/links";
import { formatInt } from "@/components/ui/format";
import { Icon } from "@/components/ui/icons";
import { Notice, Segmented } from "@/components/ui/primitives";
import { ACCOUNT_COLUMNS, DEFAULT_ACCOUNT_COLUMNS, DEFAULT_PROSPECT_COLUMNS, PROSPECT_COLUMNS, type AccountFilter, type ProspectFilter } from "@/domain/filters";
import { parseListState } from "@/domain/url";
import { requireUser } from "@/server/auth/guards";
import { countAccounts, searchAccounts } from "@/server/queries/accounts";
import { readCtx } from "@/server/queries/context";
import { allTags, filterOptions, type FilterOptions, type Option } from "@/server/queries/meta";
import { savedColumns } from "@/server/queries/preferences";
import { countProspects, searchProspects } from "@/server/queries/prospects";

type Chip = { label: string; remove: string };

const METRIC_LABEL = { inCampaign: "in campaign", contacted: "contacted", meetings: "meetings", ql: "QL" } as const;

function chips(f: AccountFilter | ProspectFilter, query: string, o: FilterOptions): Chip[] {
  const out: Chip[] = [];
  const remove = (key: string, value?: string) => {
    if (value === undefined) return withParams(query, { [key]: undefined, page: undefined }, "/accounts");
    const rest = new URLSearchParams(query).getAll(key).filter((v) => v !== value);
    return withParams(query, { [key]: rest, page: undefined }, "/accounts");
  };
  const name = (opts: Option[], v: string) => (v === "none" ? "(empty)" : (opts.find((x) => x.value === v)?.label ?? v));
  const lists: [keyof AccountFilter & keyof ProspectFilter | "segment" | "seniority", string, Option[]][] = [
    ["tags", "Tag", o.tags],
    ["country", "Country", o.country],
    ["region", "Region", o.region],
    ["industry", "Industry", o.industry],
    ["segment", "Segment", o.segment],
    ["sizeBand", "Size", o.sizeBand],
    ["status", "Status", o.status],
    ["outcome", "Outcome", o.outcome],
    ["businessLine", "Business line", o.businessLine],
    ["seniority", "Seniority", o.seniority],
  ];
  for (const [key, label, opts] of lists) {
    const values = (f as Record<string, unknown>)[key] as string[] | undefined;
    for (const v of values ?? []) out.push({ label: `${label}: ${key === "sizeBand" && v === "none" ? "No data" : name(opts, v)}`, remove: remove(key, v) });
  }
  const flags: [string, string][] = [
    ["noProspects", "No prospects"],
    ["missingIndustry", "Missing industry"],
    ["todo", "Follow up now"],
    ["dormant", "Dormant"],
    ["overdue", "Next action overdue"],
    ["dueToday", "Next action due today"],
    ["followUp", "Meeting/QL untouched 31–90 days"],
    ["contacted", "Contacted (Outreach or later)"],
  ];
  const rec = f as Record<string, unknown>;
  for (const [key, label] of flags) if (rec[key]) out.push({ label, remove: remove(key) });
  if (rec.dataFlag) out.push({ label: `Data flag: ${String(rec.dataFlag)}`, remove: remove("dataFlag") });
  if (rec.lastTouchBucket) {
    const b = String(rec.lastTouchBucket);
    out.push({ label: b === "none" ? "No last touch" : b === "180+" ? "Last touch 180+ days ago" : "Last touch 90–180 days ago", remove: remove("lastTouchBucket") });
  }
  if (rec.researchWithinDays) out.push({ label: `Research in the last ${String(rec.researchWithinDays)} days`, remove: remove("researchWithinDays") });
  if (f.campaignResult) {
    const t = f.campaignResult.tagId;
    const campaign = t === "all" ? "All campaigns" : t === "running" ? "Running campaigns" : (o.campaigns.find((c) => c.id === t)?.name ?? "Campaign");
    out.push({ label: `${campaign} · ${METRIC_LABEL[f.campaignResult.metric]}`, remove: remove("cr") });
  }
  return out;
}

export default async function AccountsPage({ searchParams }: PageProps<"/accounts">) {
  const actor = await requireUser();
  const ctx = readCtx(actor);
  const sp = await searchParams;
  const query = new URLSearchParams(Object.entries(sp).flatMap(([k, v]) => (v === undefined ? [] : (Array.isArray(v) ? v : [v]).map((x) => [k, x] as [string, string])))).toString();
  const state = parseListState(sp);
  if (!state.success) {
    return (
      <div className="max-w-xl space-y-4">
        <Notice tone="danger" title="This list address has filters the app does not understand.">
          The link may be old or edited by hand.
        </Notice>
        <Link href="/accounts" className="font-medium text-leaf hover:underline">
          Open the full account list
        </Link>
      </div>
    );
  }
  const { mode, filter } = state.data;
  const isAccounts = mode === "accounts";
  const isAdmin = actor.role === "admin";
  const [page, options, accountsTotal, prospectsTotal, saved, tags] = await Promise.all([
    isAccounts ? searchAccounts(ctx, filter as AccountFilter) : searchProspects(ctx, filter as ProspectFilter),
    filterOptions(ctx, mode),
    countAccounts(ctx, {}),
    countProspects(ctx, {}),
    savedColumns(ctx, mode),
    isAdmin ? allTags(ctx) : Promise.resolve([]),
  ]);
  const f = filter as AccountFilter & ProspectFilter;
  const tagOptions = [...options.tags, { value: "none", label: "(no tag)", count: options.untagged }];
  const countryOptions = [...options.country, { value: "none", label: "(no country)", count: null }];
  const sizeOptions = [...options.sizeBand, { value: "none", label: "No data", count: null }];
  const tagHint = isAccounts ? "Matches the account or any of its prospects" : "Matches the prospect or its account";
  const header: Record<string, HeaderFilter> = {
    tags: { param: "tags", label: "Tags", options: tagOptions, selected: f.tags },
    country: { param: "country", label: "Country", options: countryOptions, selected: f.country },
    status: { param: "status", label: "Status", options: options.status, selected: f.status },
    outcome: { param: "outcome", label: "Outcome", options: options.outcome, selected: f.outcome },
    ...(isAccounts
      ? {
          industry: { param: "industry", label: "Industry", options: options.industry, selected: f.industry },
          sizeBand: { param: "sizeBand", label: "Size band", options: sizeOptions, selected: f.sizeBand },
        }
      : { seniority: { param: "seniority", label: "Seniority", options: options.seniority, selected: f.seniority } }),
  };
  const active = chips(filter, query, options);
  const bar = (param: string, label: string, opts: Option[], sel: string[], hint?: string) => (
    <MultiSelect key={param} label={label} param={param} options={opts} selected={sel} basePath="/accounts" query={query} hint={hint} />
  );
  const columns = (isAccounts ? ACCOUNT_COLUMNS : PROSPECT_COLUMNS).map((c) => ({ id: c.id, label: c.label, sortable: c.sortable }));
  // Website sits under the company and title under the name (as in the Pen frame), so the table fits (review design 3).
  const defaults = isAccounts ? DEFAULT_ACCOUNT_COLUMNS.filter((c) => c !== "website") : DEFAULT_PROSPECT_COLUMNS.filter((c) => c !== "title");

  return (
    <div className="space-y-4" data-testid={`list-${mode}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Segmented
          items={[
            { label: <>Accounts <span className="tabular-nums">{formatInt(accountsTotal)}</span></>, href: "/accounts", active: isAccounts, testId: "mode-accounts" },
            { label: <>Prospects <span className="tabular-nums">{formatInt(prospectsTotal)}</span></>, href: "/accounts?mode=prospects", active: !isAccounts, testId: "mode-prospects" },
          ]}
        />
        {isAdmin && (
          <Link href="/import" className="inline-flex items-center gap-1.5 rounded-xl bg-neon px-3.5 py-2 text-meta font-semibold text-forest hover:brightness-95" data-testid="list-import">
            <Icon name="import" size={15} /> Import
          </Link>
        )}
      </div>
      <SearchableList
        key={mode}
        mode={mode}
        columns={columns}
        defaultColumns={saved ?? defaults}
        resetColumns={defaults}
        bulk={isAdmin ? { tags } : undefined}
        exportLabels={isAdmin ? active.map((c) => c.label) : undefined}
        initial={page as unknown as { rows: (Record<string, unknown> & { id: string })[]; total: number; page: number; pageSize: number }}
        sort={filter.sort}
        dir={filter.dir}
        query={query}
        headerFilters={header}
        placeholder={isAccounts ? "Company, website or key" : "Name, email, title or company"}
        sortLabel={`sorted by ${columns.find((c) => c.id === filter.sort)?.label.toLowerCase()} (${filter.dir === "asc" ? "ascending" : "descending"}), then ${isAccounts ? "company" : "name"}`}
        filters={
          <>
            {bar("tags", "Tags", tagOptions, f.tags, tagHint)}
            {bar("country", "Country", countryOptions, f.country)}
            {bar("industry", "Industry", options.industry, f.industry)}
            {bar("sizeBand", "Size band", sizeOptions, f.sizeBand)}
            {bar("status", "Status", options.status, f.status)}
            {bar("outcome", "Outcome", options.outcome, f.outcome)}
            {!isAccounts && bar("seniority", "Seniority", options.seniority, f.seniority)}
            {bar("businessLine", "Business line", options.businessLine, f.businessLine)}
          </>
        }
        chips={
          active.length > 0 && (
            <div className="flex flex-wrap items-center gap-2" data-testid="filter-chips">
              {active.map((c) => (
                <Link key={c.label} href={c.remove} className="inline-flex items-center gap-1 rounded-lg border border-mint-line bg-mint px-2 py-1 text-2xs font-medium text-leaf hover:bg-mint-line" aria-label={`Remove filter ${c.label}`}>
                  {c.label} <Icon name="close" size={12} />
                </Link>
              ))}
              <Link href={isAccounts ? "/accounts" : "/accounts?mode=prospects"} className="text-meta font-medium text-leaf hover:underline">
                Clear all
              </Link>
            </div>
          )
        }
      />
    </div>
  );
}
