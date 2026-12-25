// Accounts & Prospects list (SPEC §3.3, PLAN M5.4, Pen frame "Accounts List").
// Mode, filters and sort are the URL (both ways): every picker pushes a URL,
// this page parses it with the shared codec and queries with the same filter
// the dashboard counted. Read-only: bulk tag, export and import arrive in G4.
import Link from "next/link";
import { MultiSelect } from "@/components/filters/multi-select";
import { SearchBox } from "@/components/filters/search-box";
import { ListTable, type HeaderFilter } from "@/components/list/list-table";
import { withParams } from "@/components/links";
import { formatInt } from "@/components/ui/format";
import { Icon } from "@/components/ui/icons";
import { Notice, Pagination, Segmented } from "@/components/ui/primitives";
import { ACCOUNT_COLUMNS, DEFAULT_ACCOUNT_COLUMNS, DEFAULT_PROSPECT_COLUMNS, PROSPECT_COLUMNS, type AccountFilter, type ProspectFilter } from "@/domain/filters";
import { parseListState } from "@/domain/url";
import { requireUser } from "@/server/auth/guards";
import { countAccounts, searchAccounts } from "@/server/queries/accounts";
import { readCtx } from "@/server/queries/context";
import { filterOptions, type FilterOptions, type Option } from "@/server/queries/meta";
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
  const [page, options, accountsTotal, prospectsTotal] = await Promise.all([
    isAccounts ? searchAccounts(ctx, filter as AccountFilter) : searchProspects(ctx, filter as ProspectFilter),
    filterOptions(ctx, mode),
    countAccounts(ctx, {}),
    countProspects(ctx, {}),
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
  const first = (page.page - 1) * page.pageSize + 1;
  const last = first + page.rows.length - 1;

  return (
    <div className="space-y-4" data-testid={`list-${mode}`}>
      <Segmented
        items={[
          { label: <>Accounts <span className="tabular-nums">{formatInt(accountsTotal)}</span></>, href: "/accounts", active: isAccounts, testId: "mode-accounts" },
          { label: <>Prospects <span className="tabular-nums">{formatInt(prospectsTotal)}</span></>, href: "/accounts?mode=prospects", active: !isAccounts, testId: "mode-prospects" },
        ]}
      />
      <div className="flex flex-wrap items-end justify-between gap-3 pb-2">
        <p className="flex items-baseline gap-3">
          <span className="font-serif text-title leading-none text-leaf" data-testid="list-total">
            {formatInt(page.total)}
          </span>
          <span className="text-meta text-cool-gray">{isAccounts ? "accounts" : "prospects"} match</span>
        </p>
      </div>
      <ListTable
        mode={mode}
        columns={columns}
        // Website sits under the company and title under the name (as in the Pen frame), so the table fits (review design 3).
        defaultColumns={isAccounts ? DEFAULT_ACCOUNT_COLUMNS.filter((c) => c !== "website") : DEFAULT_PROSPECT_COLUMNS.filter((c) => c !== "title")}
        rows={page.rows as unknown as (Record<string, unknown> & { id: string })[]}
        sort={filter.sort}
        dir={filter.dir}
        query={query}
        headerFilters={header}
        toolbar={
          <>
            <SearchBox key={f.q ?? ""} value={f.q ?? ""} basePath="/accounts" query={query} placeholder={isAccounts ? "Company, website or key" : "Name, email, title or company"} />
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
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-2xs text-cool-gray">
          {page.total ? `Rows ${formatInt(first)}–${formatInt(last)} of ${formatInt(page.total)}` : "No rows"} · sorted by {columns.find((c) => c.id === filter.sort)?.label.toLowerCase()} ({filter.dir === "asc" ? "ascending" : "descending"}), then{" "}
          {isAccounts ? "company" : "name"}
        </p>
        <Pagination page={page.page} pageSize={page.pageSize} total={page.total} hrefFor={(p) => withParams(query, { page: p === 1 ? undefined : String(p) }, "/accounts")} />
      </div>
    </div>
  );
}
