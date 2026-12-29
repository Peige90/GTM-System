// Account detail (SPEC §3.4, PLAN M5.5, Pen frame "Account Detail"). Tabs
// Prospects / Deals / Timeline; a side panel with the selected prospect's own
// timeline, or the account's research fields. Admins edit in place (locks,
// D13 merge dialog), change status / outcome / next action, tag, and add, edit
// or delete notes and research; viewers get the same page read-only (no write
// control is rendered for them; the actions refuse them too, P-4).
import Link from "@/components/app-link";
import { notFound } from "next/navigation";
import { EVENT_LABEL, TimelineList } from "@/components/detail/timeline-list";
import { Markdown } from "@/components/detail/markdown";
import { withParams } from "@/components/links";
import { formatDay, formatInt, formatUsd, initials } from "@/components/ui/format";
import { Icon } from "@/components/ui/icons";
import { Card, Eyebrow, OutcomeText, Pagination, Segmented, StatusChip, TagList } from "@/components/ui/primitives";
import { AddEntryButton } from "@/components/write/notes";
import { InlineField, LockMark, NextActionField, OutcomeField, StatusMenu } from "@/components/write/record";
import { RecordTags } from "@/components/write/tags";
import { DetailProspectsQuery } from "@/domain/filters";
import { EVENT_TYPES, type EventType } from "@/domain/timeline";
import { BUSINESS_LINES, SIZE_BANDS, STATUSES } from "@/domain/vocab";
import { requireUser } from "@/server/auth/guards";
import { readCtx } from "@/server/queries/context";
import { accountDeals, accountProspects, getAccount, timeline, timelineTypeCounts } from "@/server/queries/detail";
import { allTags } from "@/server/queries/meta";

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

  const canEdit = actor.role === "admin";
  const [prospects, deals, typeCounts, tagOptions] = await Promise.all([
    accountProspects(ctx, id, prospectQuery),
    accountDeals(ctx, id),
    timelineTypeCounts(ctx, id),
    canEdit ? allTags(ctx) : Promise.resolve([]),
  ]);
  const locked = (f: string) => account.lockedFields.includes(f);
  const accountMerge = { label: account.company ?? account.accountKey, prospects: account.prospectCount, tags: account.tags.length };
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
          <div className="flex flex-wrap items-start gap-3">
            <div className="rounded-2xl border border-mint-line bg-mint px-4 py-2" data-testid="status-chip">
              <span className="inline-flex items-center gap-1">
                <StatusMenu entity="account" id={account.id} status={account.status} current={account.ownStatus} canEdit={canEdit} label="Account's own status" />
                <LockMark entity="account" id={account.id} field="own_status" locked={locked("own_status")} canEdit={canEdit} label="Status" />
              </span>
              <p className="mt-1 text-2xs text-leaf">
                {statusFrom ? `from prospect ${statusFrom} · account's own: ${account.ownStatus}` : "the account's own status"}
              </p>
            </div>
            {canEdit && (
              <>
                <AddEntryButton accountId={account.id} />
                <Link href="/import" className="inline-flex items-center gap-1.5 rounded-xl bg-neon px-3.5 py-2 text-meta font-semibold text-forest hover:brightness-95">
                  <Icon name="import" size={15} /> Import
                </Link>
              </>
            )}
          </div>
        </div>
        {/* At xl: Owner, Business line, Outcome, Last touch, Next action (double width), Sources; Owner keeps room for a name on one line. */}
        <dl className="mt-5 grid grid-cols-3 gap-4 border-t border-line pt-4 text-meta xl:grid-cols-[minmax(10rem,1.3fr)_1fr_1fr_1fr_2fr_minmax(6rem,0.8fr)]">
          <InlineField entity="account" id={account.id} field="owner_pic" label="Owner" value={account.ownerPic} locked={locked("owner_pic")} canEdit={canEdit} />
          <InlineField entity="account" id={account.id} field="business_line" label="Business line" value={account.businessLine} options={BUSINESS_LINES} locked={locked("business_line")} canEdit={canEdit} />
          <OutcomeField entity="account" id={account.id} outcome={account.outcome} locked={locked("outcome")} canEdit={canEdit} display={<OutcomeText outcome={account.outcome} />} />
          <div>
            <dt className="eyebrow flex items-center gap-1 text-cool-gray">
              Last touch <LockMark entity="account" id={account.id} field="own_last_touch" locked={locked("own_last_touch")} canEdit={canEdit} label="Last touch" />
            </dt>
            <dd className="mt-1 text-forest">{formatDay(account.lastTouch)}</dd>
          </div>
          <NextActionField entity="account" id={account.id} text={account.nextAction} due={account.nextActionDue} locked={locked("next_action")} canEdit={canEdit} today={ctx.today} />
          <div>
            <dt className="eyebrow text-cool-gray">Sources</dt>
            <dd className="mt-1 text-forest">{account.sources.length ? `${account.sources.length} source${account.sources.length > 1 ? "s" : ""}` : "—"}</dd>
          </div>
        </dl>
        {canEdit && (
          <details className="mt-4 rounded-xl border border-line px-4 py-2" data-testid="account-details">
            <summary className="cursor-pointer text-meta font-semibold text-forest">Company details</summary>
            <dl className="grid grid-cols-2 gap-4 py-3 text-meta lg:grid-cols-4">
              {(
                [
                  ["company", "Company", account.company],
                  ["website", "Website", account.website],
                  ["country", "Country", account.country],
                  ["region", "Region", account.region],
                  ["city", "City", account.city],
                  ["industry", "Industry", account.industry],
                  ["segment", "Segment", account.segment],
                  ["account_type", "Account type", account.accountType],
                  ["linkedin_company", "LinkedIn (company)", account.linkedinCompany],
                  ["priority_tier", "Priority / Tier", account.priorityTier],
                  ["fit_score", "Fit score (1-5)", account.fitScore],
                  ["channel_lead_source", "Channel / Lead source", account.channelLeadSource],
                ] as const
              ).map(([field, label, value]) => (
                <InlineField key={field} entity="account" id={account.id} field={field} label={label} value={value} locked={locked(field)} canEdit merge={accountMerge} />
              ))}
              <InlineField entity="account" id={account.id} field="size_band" label="Size band" value={account.sizeBand} options={SIZE_BANDS} locked={locked("size_band")} canEdit />
            </dl>
            <p className="pb-2 text-2xs text-cool-gray">Website, Company and Country make the account key: a change that gives this account another one&apos;s key asks before merging.</p>
          </details>
        )}
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Eyebrow>Campaign tags</Eyebrow>
          <RecordTags entity="account" id={account.id} tags={account.tags} allTags={tagOptions} canEdit={canEdit} />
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
              <TimelineList items={events.items} tz={ctx.tz} canEdit={canEdit} />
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
              {canEdit ? (
                <div className="mb-4 space-y-3" data-testid="prospect-edit">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusMenu entity="prospect" id={selected.id} status={selected.status} canEdit />
                    <LockMark entity="prospect" id={selected.id} field="status" locked={selected.lockedFields.includes("status")} canEdit label="Status" />
                    <RecordTags entity="prospect" id={selected.id} tags={selected.tags} allTags={tagOptions} canEdit />
                  </div>
                  <dl className="grid grid-cols-2 gap-3 text-meta">
                    {(
                      [
                        ["full_name", "Full name", selected.fullName],
                        ["title", "Title", selected.title],
                        ["email", "Email", selected.email],
                        ["phone", "Phone", selected.phone],
                        ["linkedin", "LinkedIn", selected.linkedin],
                        ["buying_role", "Buying role", selected.buyingRole],
                        ["seniority", "Seniority", selected.seniority],
                        ["owner_pic", "Owner", selected.ownerPic],
                      ] as const
                    ).map(([field, label, value]) => (
                      <InlineField
                        key={field}
                        entity="prospect"
                        id={selected.id}
                        field={field}
                        label={label}
                        value={value}
                        locked={selected.lockedFields.includes(field)}
                        canEdit
                        className="min-w-0"
                        merge={{ label: selected.fullName ?? selected.prospectKey, tags: selected.tags.length }}
                      />
                    ))}
                    <OutcomeField entity="prospect" id={selected.id} outcome={selected.outcome} locked={selected.lockedFields.includes("outcome")} canEdit display={null} />
                    <NextActionField entity="prospect" id={selected.id} text={selected.nextAction} due={selected.nextActionDue} locked={selected.lockedFields.includes("next_action")} canEdit today={ctx.today} />
                  </dl>
                  <AddEntryButton accountId={account.id} prospectId={selected.id} label="Add note to this person" />
                </div>
              ) : (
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
              )}
              <TimelineList items={personEvents.items} tz={ctx.tz} showPerson={false} canEdit={canEdit} />
              {personEvents.total > personEvents.items.length && <p className="mt-3 text-2xs text-cool-gray">Showing the latest {personEvents.items.length} of {personEvents.total}.</p>}
            </>
          ) : (
            <div className="space-y-4">
              <p className="text-2xs text-cool-gray">Select a prospect to see their own timeline.</p>
              {(
                [
                  ["why_now_signal", "Why now / Signal", account.whyNowSignal],
                  ["outreach_angle", "Outreach angle", account.outreachAngle],
                  ["notes", "Notes", account.notes],
                ] as const
              ).map(([field, label, val]) =>
                canEdit ? (
                  <dl key={field}>
                    <InlineField entity="account" id={account.id} field={field} label={label} value={val} kind="long" locked={locked(field)} canEdit display={val ? <Markdown>{val}</Markdown> : undefined} />
                  </dl>
                ) : (
                  <div key={label}>
                    <Eyebrow>{label}</Eyebrow>
                    {val ? <Markdown>{val}</Markdown> : <p className="text-meta text-cool-gray">—</p>}
                  </div>
                ),
              )}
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
