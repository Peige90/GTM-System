// Account detail, read-only (SPEC §3.4, PLAN M5.5, Pen frame "Account Detail").
// Tabs Prospects / Deals / Timeline; a side panel with the selected prospect's
// own timeline, or the account's research fields. Editing, notes and import
// come with the write milestone (G4).
import Link from "next/link";
import { notFound } from "next/navigation";
import { EVENT_LABEL, TimelineList } from "@/components/detail/timeline-list";
import { Markdown } from "@/components/detail/markdown";
import { withParams } from "@/components/links";
import { formatDay, formatInt, formatUsd, initials } from "@/components/ui/format";
import { Icon } from "@/components/ui/icons";
import { Card, Eyebrow, OutcomeText, Pagination, Segmented, StatusChip, TagChip, TagList } from "@/components/ui/primitives";
import { DetailProspectsQuery } from "@/domain/filters";
import { EVENT_TYPES, type EventType } from "@/domain/timeline";
import { STATUSES } from "@/domain/vocab";
import { requireUser } from "@/server/auth/guards";
import { readCtx } from "@/server/queries/context";
import { accountDeals, accountProspects, getAccount, timeline, timelineTypeCounts } from "@/server/queries/detail";

const all = (v: string | string[] | undefined) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
const one = (v: string | string[] | undefined) => all(v).at(-1);

export default async function AccountDetailPage({ params, searchParams }: PageProps<"/accounts/[id]">) {
  const actor = await requireUser();
  const ctx = readCtx(actor);
  const { id } = await params;
  const sp = await searchParams;
  const account = await getAccount(ctx, id);
  if (!account) notFound();
  const query = new URLSearchParams(Object.entries(sp).flatMap(([k, v]) => all(v).map((x) => [k, x] as [string, string]))).toString();
  const base = `/accounts/${id}`;
  const tab = one(sp.tab) === "deals" ? "deals" : one(sp.tab) === "timeline" ? "timeline" : "prospects";
  const pq = DetailProspectsQuery.safeParse({ status: all(sp.pstatus), sort: one(sp.psort), dir: one(sp.pdir) });
  const prospectQuery = pq.success ? pq.data : DetailProspectsQuery.parse({});
  const types = [...new Set(all(sp.type))].filter((t): t is EventType => (EVENT_TYPES as string[]).includes(t));
  const onlyResearch = one(sp.research) === "1";
  const tpage = Math.max(1, Math.min(10_000, Math.floor(Number(one(sp.tpage))) || 1));

  const [prospects, deals, typeCounts] = await Promise.all([accountProspects(ctx, id, prospectQuery), accountDeals(ctx, id), timelineTypeCounts(ctx, id)]);
  const selectedId = one(sp.prospect);
  const selected = prospects.rows.find((p) => p.id === selectedId) ?? null;
  const [events, personEvents] = await Promise.all([
    tab === "timeline" ? timeline(ctx, { accountId: id }, { types, onlyResearch, page: tpage }) : null,
    selected ? timeline(ctx, { accountId: id, prospectId: selected.id }, { onlyResearch: one(sp.presearch) === "1" }) : null,
  ]);
  const prospectTotal = Object.values(prospects.byStatus).reduce((s, n) => s + n, 0);
  const eventTotal = Object.values(typeCounts).reduce((s, n) => s + (n ?? 0), 0);
  const statusFrom = account.statusSource.kind === "prospect" ? account.statusSource.name : null;
  const subtitle = [account.website, [account.country, account.region].filter(Boolean).join(", "), [account.industry, account.segment].filter(Boolean).join(" / "), account.sizeBand ? `${account.sizeBand} staff` : null, account.accountType]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="space-y-5" data-testid="account-detail">
      <nav className="text-meta text-cool-gray" aria-label="Breadcrumb">
        <Link href="/accounts" className="font-medium text-leaf hover:underline">
          Accounts
        </Link>{" "}
        / {account.company ?? account.accountKey}
      </nav>

      <Card className="p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-4">
            <span className="flex size-14 items-center justify-center rounded-2xl bg-forest font-serif text-card-title text-white">{initials(account.company)}</span>
            <div>
              <h1 className="text-heading leading-tight">{account.company ?? "(no name)"}</h1>
              <p className="mt-1 text-meta text-body">{subtitle || "—"}</p>
              <p className="mt-1 font-mono text-2xs text-cool-gray">{account.accountKey}</p>
              {account.linkedinCompany && (
                <p className="mt-1 max-w-[520px] truncate text-2xs text-cool-gray" title={account.linkedinCompany}>
                  {account.linkedinCompany}
                </p>
              )}
            </div>
          </div>
          <div className="rounded-2xl border border-mint-line bg-mint px-4 py-2" data-testid="status-chip">
            <StatusChip status={account.status} />
            <p className="mt-1 text-2xs text-leaf">
              {statusFrom ? `from prospect ${statusFrom} · account's own: ${account.ownStatus}` : "the account's own status"}
            </p>
          </div>
        </div>
        <dl className="mt-5 grid grid-cols-3 gap-4 border-t border-line pt-4 text-meta xl:grid-cols-6">
          {(
            [
              ["Owner", account.ownerPic ?? "—", "owner_pic"],
              ["Business line", account.businessLine ?? "—", "business_line"],
              ["Outcome", <OutcomeText key="o" outcome={account.outcome} />, "outcome"],
              ["Last touch", formatDay(account.lastTouch), "own_last_touch"],
              ["Next action", account.nextAction ? `${account.nextAction}${account.nextActionDue ? ` · ${formatDay(account.nextActionDue)}` : ""}` : "—", "next_action"],
              ["Sources", account.sources.length ? `${account.sources.length} source${account.sources.length > 1 ? "s" : ""}` : "—", "sources"],
            ] as const
          ).map(([label, value, field]) => (
            <div key={label}>
              <dt className="eyebrow flex items-center gap-1 text-cool-gray">
                {label}
                {account.lockedFields.includes(field) && (
                  <span className="text-amber" title="Set by you: imports won't overwrite it">
                    <Icon name="lock" size={12} />
                  </span>
                )}
              </dt>
              <dd className="mt-1 text-forest">{value}</dd>
            </div>
          ))}
        </dl>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Eyebrow>Campaign tags</Eyebrow>
          {account.tags.length ? account.tags.map((t) => <TagChip key={t.id}>{t.name}</TagChip>) : <span className="text-meta text-cool-gray">none</span>}
        </div>
        {account.lockedFields.length > 0 && (
          <p className="mt-3 flex items-center gap-1.5 text-2xs text-cool-gray">
            <span className="text-amber">
              <Icon name="lock" size={12} />
            </span>
            {account.lockedFields.length} field{account.lockedFields.length > 1 ? "s" : ""} set by hand are locked: imports won&apos;t overwrite them. Different values from a source appear as conflicts in the timeline.
          </p>
        )}
      </Card>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <Card className="p-0">
          <div className="flex gap-6 border-b border-line px-5 pt-4" role="tablist">
            {(
              [
                ["prospects", `Prospects ${prospectTotal}`],
                ["deals", `Deals ${deals.length}`],
                ["timeline", `Timeline ${eventTotal}`],
              ] as const
            ).map(([k, label]) => (
              <Link
                key={k}
                role="tab"
                aria-selected={tab === k}
                href={withParams(query, { tab: k === "prospects" ? undefined : k, tpage: undefined }, base)}
                className={`-mb-px border-b-2 pb-3 text-ui font-medium ${tab === k ? "border-neon text-forest" : "border-transparent text-cool-gray hover:text-forest"}`}
              >
                {label}
              </Link>
            ))}
          </div>

          {tab === "prospects" && (
            <div className="p-5" data-testid="prospects-tab">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <Segmented
                  items={[
                    { label: `All ${prospectTotal}`, href: withParams(query, { pstatus: undefined }, base), active: prospectQuery.status.length === 0 },
                    ...STATUSES.filter((s) => prospects.byStatus[s]).map((s) => ({
                      label: `${s} ${prospects.byStatus[s]}`,
                      href: withParams(query, { pstatus: s }, base),
                      active: prospectQuery.status.length === 1 && prospectQuery.status[0] === s,
                    })),
                  ]}
                />
                <Segmented
                  items={(
                    [
                      ["status", "Status"],
                      ["lastTouch", "Last touch"],
                      ["name", "Name"],
                    ] as const
                  ).map(([k, label]) => {
                    const on = prospectQuery.sort === k;
                    const nextDir = on ? (prospectQuery.dir === "asc" ? "desc" : "asc") : k === "name" ? "asc" : "desc";
                    return { label: on ? `${label} ${prospectQuery.dir === "asc" ? "↑" : "↓"}` : `${label} ↕`, href: withParams(query, { psort: k, pdir: nextDir }, base), active: on };
                  })}
                />
              </div>
              <ul className="divide-y divide-line">
                {prospects.rows.map((p) => (
                  <li key={p.id}>
                    <Link
                      href={withParams(query, { prospect: p.id }, base)}
                      className={`grid grid-cols-[40px_minmax(0,1fr)_auto_80px] items-center gap-3 rounded-xl px-2 py-2.5 ${selected?.id === p.id ? "bg-mint" : "hover:bg-paper"}`}
                      data-testid="prospect-row"
                    >
                      <span className="flex size-9 items-center justify-center rounded-full bg-admin-bg text-2xs font-semibold text-forest">{initials(p.fullName)}</span>
                      <span className="min-w-0">
                        <span className="block truncate font-medium text-forest" title={p.fullName ?? undefined}>
                          {p.fullName ?? "(no name)"}
                        </span>
                        <span className="flex items-center gap-1 truncate text-2xs text-cool-gray">
                          {[p.title, p.seniority].filter(Boolean).join(" · ")} <TagList tags={p.tags} empty={null} />
                        </span>
                      </span>
                      <StatusChip status={p.status} />
                      <span className="text-right text-2xs text-cool-gray">{p.lastTouch ? formatDay(p.lastTouch, { short: true }) : "No touch"}</span>
                    </Link>
                  </li>
                ))}
                {prospects.rows.length === 0 && <li className="py-6 text-center text-meta text-cool-gray">No prospects{prospectQuery.status.length ? " with this status" : ""}.</li>}
              </ul>
            </div>
          )}

          {tab === "deals" && (
            <div className="p-5" data-testid="deals-tab">
              <Eyebrow>Deals · read-only from HubSpot</Eyebrow>
              <ul className="mt-2 divide-y divide-line">
                {deals.map((d) => (
                  <li key={d.id} className="flex items-start justify-between gap-4 py-3">
                    <div>
                      <p className="font-medium text-forest">{d.dealName ?? "(no name)"}</p>
                      <p className="text-2xs text-cool-gray">
                        {[d.stageHubspot, d.outcome, d.closeDate ? `close ${formatDay(d.closeDate)}` : null, d.dealId ?? "no Deal ID"].filter(Boolean).join(" · ")}
                      </p>
                    </div>
                    <span className="font-serif text-row-title text-forest">{formatUsd(d.amountUsd)}</span>
                  </li>
                ))}
                {deals.length === 0 && <li className="py-6 text-center text-meta text-cool-gray">No deals.</li>}
              </ul>
            </div>
          )}

          {tab === "timeline" && events && (
            <div className="p-5" data-testid="timeline-tab">
              <div className="mb-4 flex flex-wrap items-center gap-2">
                <Link
                  href={withParams(query, { research: onlyResearch ? undefined : "1", type: undefined, tpage: undefined }, base)}
                  className={`rounded-lg border px-2.5 py-1 text-2xs font-semibold ${onlyResearch ? "border-neon bg-mint text-leaf" : "border-line text-cool-gray hover:text-forest"}`}
                  data-testid="only-research"
                  aria-pressed={onlyResearch}
                >
                  Only research
                </Link>
                {EVENT_TYPES.filter((t) => typeCounts[t]).map((t) => {
                  const on = types.includes(t);
                  return (
                    <Link
                      key={t}
                      href={withParams(query, { type: on ? types.filter((x) => x !== t) : [...types, t], research: undefined, tpage: undefined }, base)}
                      className={`rounded-lg border px-2.5 py-1 text-2xs ${on ? "border-forest bg-forest text-white" : "border-line text-cool-gray hover:text-forest"}`}
                      aria-pressed={on}
                    >
                      {EVENT_LABEL[t]} {typeCounts[t]}
                    </Link>
                  );
                })}
              </div>
              <TimelineList items={events.items} tz={ctx.tz} />
              <div className="mt-4 flex items-center justify-between text-2xs text-cool-gray">
                <span>
                  {formatInt(events.total)} event{events.total === 1 ? "" : "s"}, newest first
                </span>
                <Pagination page={events.page} pageSize={events.pageSize} total={events.total} hrefFor={(p) => withParams(query, { tpage: p === 1 ? undefined : String(p) }, base)} />
              </div>
            </div>
          )}
        </Card>

        <Card className="p-5" data-testid="side-panel">
          {selected && personEvents ? (
            <>
              <div className="mb-4 flex items-center justify-between gap-2">
                <h2 className="font-sans text-row-title font-semibold text-forest">{selected.fullName ?? "(no name)"} · timeline</h2>
                <Segmented
                  items={[
                    { label: "All", href: withParams(query, { presearch: undefined }, base), active: one(sp.presearch) !== "1" },
                    { label: "Research only", href: withParams(query, { presearch: "1" }, base), active: one(sp.presearch) === "1" },
                  ]}
                />
              </div>
              <dl className="mb-4 grid grid-cols-2 gap-2 text-2xs">
                {(
                  [
                    ["Email", selected.email],
                    ["Phone", selected.phone],
                    ["LinkedIn", selected.linkedin],
                    ["Buying role", selected.buyingRole],
                    ["Outcome", selected.outcome],
                    ["Next action", selected.nextAction ? `${selected.nextAction}${selected.nextActionDue ? ` · ${formatDay(selected.nextActionDue)}` : ""}` : null],
                  ] as const
                ).map(([k, val]) => (
                  <div key={k}>
                    <dt className="eyebrow text-cool-gray">{k}</dt>
                    <dd className="truncate text-meta text-forest" title={val ?? undefined}>
                      {val ?? "—"}
                    </dd>
                  </div>
                ))}
              </dl>
              <TimelineList items={personEvents.items} tz={ctx.tz} showPerson={false} />
              {personEvents.total > personEvents.items.length && <p className="mt-3 text-2xs text-cool-gray">Showing the latest {personEvents.items.length} of {personEvents.total}.</p>}
            </>
          ) : (
            <div className="space-y-4">
              <p className="text-2xs text-cool-gray">Select a prospect to see their own timeline.</p>
              {(
                [
                  ["Why now / Signal", account.whyNowSignal],
                  ["Outreach angle", account.outreachAngle],
                  ["Notes", account.notes],
                ] as const
              ).map(([label, val]) => (
                <div key={label}>
                  <Eyebrow>{label}</Eyebrow>
                  {val ? <Markdown>{val}</Markdown> : <p className="text-meta text-cool-gray">—</p>}
                </div>
              ))}
              <div>
                <Eyebrow>Sources</Eyebrow>
                <ul className="mt-1 space-y-0.5 text-meta">{account.sources.length ? account.sources.map((s) => <li key={s}>{s}</li>) : <li className="text-cool-gray">—</li>}</ul>
              </div>
              <div>
                <Eyebrow>Data flag</Eyebrow>
                <p className="mt-1 text-meta">{account.dataFlags.length ? account.dataFlags.join(" · ") : "—"}</p>
              </div>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
