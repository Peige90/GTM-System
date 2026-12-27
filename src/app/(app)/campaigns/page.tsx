// Campaigns (SPEC §3.9, PLAN M5.8, Pen frame "Campaigns"): every campaign by
// time with the same numbers as the dashboard's campaign results. Click a
// campaign to open the dashboard with it selected. Admins create campaigns and
// edit their run dates (services/campaigns, campaign_audit).
import { CampaignDatesButton, NewCampaignButton } from "@/components/admin/campaign-admin";
import { CampaignTable } from "@/components/dashboard/campaign-table";
import { withParams } from "@/components/links";
import { PageHeader, Segmented } from "@/components/ui/primitives";
import { CampaignResultsQuery, DashboardFilter } from "@/domain/filters";
import { requireUser } from "@/server/auth/guards";
import { campaignResults, listCampaigns, type CampaignState } from "@/server/queries/campaigns";
import { readCtx } from "@/server/queries/context";

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[v.length - 1] : v);
const STATES: (CampaignState | "all")[] = ["all", "running", "upcoming", "done", "legacy"];
const STATE_LABEL: Record<CampaignState | "all", string> = { all: "All", running: "Running", upcoming: "Upcoming", done: "Ended", legacy: "Legacy tags" };

export default async function CampaignsPage({ searchParams }: PageProps<"/campaigns">) {
  const actor = await requireUser();
  const ctx = readCtx(actor);
  const sp = await searchParams;
  const parsed = CampaignResultsQuery.safeParse({ count: one(sp.count), sort: one(sp.sort) ?? "campaign", dir: one(sp.dir) });
  const q = parsed.success ? parsed.data : CampaignResultsQuery.parse({ sort: "campaign" });
  const state = STATES.find((s) => s === one(sp.state)) ?? "all";
  const query = new URLSearchParams(Object.entries(sp).flatMap(([k, v]) => (v === undefined ? [] : (Array.isArray(v) ? v : [v]).map((x) => [k, x] as [string, string])))).toString();
  const isAdmin = actor.role === "admin";
  const [results, campaigns] = await Promise.all([
    campaignResults(ctx, { selection: "all", dim: "campaign", count: q.count, sort: q.sort, dir: q.dir }, DashboardFilter.parse({})),
    isAdmin ? listCampaigns(ctx) : Promise.resolve([]),
  ]);
  const byId = new Map(campaigns.map((c) => [c.id, c]));
  const rows = state === "all" ? results.rows : results.rows.filter((r) => r.campaign?.state === state);
  const counts = Object.fromEntries(STATES.map((s) => [s, s === "all" ? results.rows.length : results.rows.filter((r) => r.campaign?.state === s).length]));

  return (
    <div className="space-y-5" data-testid="campaigns">
      <PageHeader title="Campaigns" aside={isAdmin ? <NewCampaignButton /> : undefined}>
        Each campaign is a tag with run dates. Meetings and QL are counted when they happen inside the run: from the start (or when a record was tagged, if later) to 30 days after the end. Legacy tags have no dates and count by current status.
      </PageHeader>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Segmented items={STATES.map((s) => ({ label: `${STATE_LABEL[s]} ${counts[s]}`, href: withParams(query, { state: s === "all" ? undefined : s }, "/campaigns"), active: state === s }))} />
        <Segmented
          items={[
            { label: "Count accounts", href: withParams(query, { count: undefined }, "/campaigns"), active: q.count === "account" },
            { label: "Count prospects", href: withParams(query, { count: "prospect" }, "/campaigns"), active: q.count === "prospect" },
          ]}
        />
      </div>
      <div className="rounded-2xl border border-line bg-white p-4">
        <CampaignTable
          results={{ ...results, rows }}
          sort={q}
          sortHref={(s) => withParams(query, { sort: s.sort, dir: s.dir }, "/campaigns")}
          nameHref={(r) => (r.kind === "campaign" ? `/?campaign=${r.key}` : undefined)}
          rowAction={isAdmin ? (r) => (byId.get(r.key) ? <CampaignDatesButton campaign={byId.get(r.key)!} /> : null) : undefined}
        />
      </div>
    </div>
  );
}
