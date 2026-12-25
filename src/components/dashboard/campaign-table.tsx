// Campaign results table (SPEC §3.2f, §3.9): In campaign, Contacted, Meetings
// and QL with "% of contacted". Every number links to the list it counts.
import Link from "next/link";
import { listHref } from "../links";
import { formatDay, formatInt, formatPercent } from "../ui/format";
import { ariaSort, NumberLink, SortHeader, nextSort } from "../ui/primitives";
import type { CampaignResultRow, CampaignResults } from "@/server/queries/campaigns";

export function campaignPeriod(row: Pick<CampaignResultRow, "campaign">): string {
  const c = row.campaign;
  if (!c) return "";
  if (c.state === "legacy") return "legacy";
  const dates = `${formatDay(c.startDate, { short: true })} – ${c.endDate ? formatDay(c.endDate, { short: true }) : "open"}`;
  const state = c.state === "done" ? "ended" : c.state;
  return `${dates} · ${state}`;
}

type Props = {
  results: CampaignResults;
  sort: { sort: string; dir: "asc" | "desc" };
  /** href for a new sort state. */
  sortHref: (s: { sort: string; dir: "asc" | "desc" }) => string;
  /** Highlighted rows (the dashboard selection). */
  highlight?: (row: CampaignResultRow) => boolean;
  /** Campaign name link (Campaigns page: open the dashboard with that campaign). */
  nameHref?: (row: CampaignResultRow) => string | undefined;
};

const NUMBER_COLUMNS = [
  ["inCampaign", "In campaign"],
  ["contacted", "Contacted"],
  ["meetings", "Meetings"],
  ["meetingRate", "% of contacted"],
  ["ql", "Qualified leads"],
  ["qlRate", "% of contacted"],
] as const;

export function CampaignTable({ results, sort, sortHref, highlight, nameHref }: Props) {
  const mode = results.count;
  const cell = (row: CampaignResultRow, key: (typeof NUMBER_COLUMNS)[number][0]) => {
    if (key === "meetingRate" || key === "qlRate") return <span className="text-cool-gray">{formatPercent(row[key])}</span>;
    return <NumberLink href={listHref(mode, row.drill[key])} value={formatInt(row[key])} label={`${row.label} ${key}`} />;
  };
  const row = (r: CampaignResultRow, total = false) => {
    const href = nameHref?.(r);
    return (
      <tr key={r.key} data-testid={total ? "campaign-all-row" : "campaign-row"} className={`border-t border-line ${total ? "font-semibold text-forest" : ""} ${highlight?.(r) ? "bg-admin-bg" : ""}`}>
        <td className="py-2.5 pl-3 pr-2">
          {href ? (
            <Link href={href} className="font-medium text-forest hover:underline">
              {r.label}
            </Link>
          ) : (
            <span className={total ? "" : "font-medium text-forest"}>{r.label}</span>
          )}
          {r.kind === "campaign" && !r.legacy && <span className="ml-2 text-2xs text-cool-gray">{campaignPeriod(r)}</span>}
          {r.legacy && <span className="ml-2 rounded bg-admin-bg px-1.5 text-2xs text-cool-gray">legacy</span>}
          {r.campaign?.state === "upcoming" ? (
            <span className="ml-2 text-2xs text-cool-gray">not started</span>
          ) : (
            r.smallSample && !total && <span className="ml-2 text-2xs text-amber">small sample</span>
          )}
        </td>
        {NUMBER_COLUMNS.map(([k]) => (
          <td key={k} className="px-2 py-2.5 text-right tabular-nums">
            {cell(r, k)}
          </td>
        ))}
      </tr>
    );
  };
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-meta" data-testid="campaign-table">
        <thead>
          <tr>
            <th scope="col" aria-sort={ariaSort(sort.sort === "campaign", sort.dir)} className="py-2 pl-3 pr-2 text-left">
              <SortHeader label={results.dim === "country" ? "Country" : "Campaign · period"} href={sortHref(nextSort(sort, "campaign"))} active={sort.sort === "campaign"} dir={sort.dir} />
            </th>
            {NUMBER_COLUMNS.map(([k, label]) => (
              <th key={k} scope="col" aria-sort={ariaSort(sort.sort === k, sort.dir)} className="px-2 py-2 text-right">
                <SortHeader label={label} href={sortHref(nextSort(sort, k, true))} active={sort.sort === k} dir={sort.dir} align="right" />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {results.rows.map((r) => row(r))}
          {row(results.all, true)}
        </tbody>
      </table>
      <p className="mt-3 text-2xs text-cool-gray">
        In campaign = tagged into the campaign, not yet necessarily contacted. Contacted = reached Outreach or later before the run closed (30 days after the end). Percentages are of contacted. A record in two campaigns counts in both; the
        last row counts each record once. <span className="rounded bg-admin-bg px-1">legacy</span> = a tag without dates, counted by current status.
      </p>
    </div>
  );
}
