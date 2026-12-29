// Review & data (PLAN M5.7, SPEC §3.6, Pen frame "Review & data"), admin only:
// Data health on top (every number opens the list, AC-9), then the pending
// merge reviews one at a time, A and B side by side, Yes / No.
import Link from "@/components/app-link";
import { ReviewDecision } from "@/components/admin/review-decision";
import { accountsHref } from "@/components/links";
import { formatInstant, formatInt } from "@/components/ui/format";
import { Icon } from "@/components/ui/icons";
import { Card, NumberLink, PageHeader } from "@/components/ui/primitives";
import { DATA_FLAG_CONFLICT } from "@/domain/vocab";
import { requireAdmin } from "@/server/auth/guards";
import { readCtx } from "@/server/queries/context";
import { dataHealth } from "@/server/queries/dashboard";
import { pendingReview, type ReviewSide } from "@/server/queries/review";

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[v.length - 1] : v);

function Side({ title, side, other, testId }: { title: string; side: ReviewSide; other: ReviewSide; testId: string }) {
  const otherOf = new Map(other.rows);
  const name = side.rows[0]?.[1] ?? side.label;
  return (
    <Card className="overflow-hidden" data-testid={testId}>
      <div className="px-5 pb-4 pt-5">
        <p className="eyebrow text-leaf-soft">{title}</p>
        <h2 className="mt-1 font-serif text-card-title text-forest">{name}</h2>
        {!side.id && <p className="mt-1 text-2xs text-danger">This record no longer exists ({side.key}).</p>}
      </div>
      <dl className="divide-y divide-line border-t border-line text-meta">
        {side.rows.map(([k, v]) => (
          <div key={k} className={`grid grid-cols-[120px_minmax(0,1fr)] gap-3 px-5 py-2.5 ${(otherOf.get(k) ?? null) !== v ? "bg-amber-bg/50" : ""}`}>
            <dt className="text-cool-gray">{k}</dt>
            <dd className="break-words font-medium text-forest">{v ?? <span className="font-normal text-cool-gray">—</span>}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

export default async function ReviewPage({ searchParams }: PageProps<"/review">) {
  const actor = await requireAdmin();
  const ctx = readCtx(actor);
  const sp = await searchParams;
  const i = Math.max(0, Number(one(sp.i) ?? 0) || 0);
  const [health, pending] = await Promise.all([dataHealth(ctx), pendingReview(ctx, i)]);
  const conflicting = health.byDataFlag.find((f) => f.flag === DATA_FLAG_CONFLICT);
  const cards: [string, number, string, string][] = [
    ["No prospect", health.noProspects.count, accountsHref(health.noProspects.filter), "text-leaf"],
    ["Size band missing", health.missingSizeBand.count, accountsHref(health.missingSizeBand.filter), "text-amber"],
    ["Industry missing", health.missingIndustry.count, accountsHref(health.missingIndustry.filter), "text-leaf"],
    ["Conflicting sources", conflicting?.drill.count ?? 0, accountsHref(conflicting?.drill.filter ?? { dataFlag: DATA_FLAG_CONFLICT }), "text-leaf"],
  ];
  const r = pending.review;
  return (
    <div className="space-y-5" data-testid="review">
      <PageHeader
        title="Review & data"
        aside={
          pending.total > 1 ? (
            <div className="flex gap-2">
              <Link href={`/review?i=${Math.max(0, pending.index - 1)}`} aria-disabled={pending.index === 0} className={`inline-flex items-center gap-1 rounded-xl border border-line bg-white px-3.5 py-2 text-meta font-semibold text-forest ${pending.index === 0 ? "pointer-events-none opacity-50" : "hover:border-leaf-soft"}`}>
                ‹ Previous
              </Link>
              <Link href={`/review?i=${(pending.index + 1) % pending.total}`} className="inline-flex items-center gap-1 rounded-xl border border-line bg-white px-3.5 py-2 text-meta font-semibold text-forest hover:border-leaf-soft" data-testid="review-skip">
                Skip ›
              </Link>
            </div>
          ) : undefined
        }
      >
        {pending.total ? `${formatInt(pending.total)} waiting · ${formatInt(pending.index + 1)} of ${formatInt(pending.total)}${r ? ` · detected ${formatInstant(r.detectedAt, ctx.tz)}` : ""}` : "Nothing is waiting for review."}
      </PageHeader>
      <section data-testid="data-health">
        <h2 className="font-sans text-ui font-semibold text-forest">
          Data health <span className="ml-1 text-2xs font-normal text-cool-gray">click a number to open the list</span>
        </h2>
        <div className="mt-2 grid grid-cols-2 gap-3 lg:grid-cols-5">
          {cards.map(([label, n, href, tone]) => (
            <Card key={label} className="p-4">
              <p className="text-2xs text-cool-gray">{label}</p>
              <NumberLink href={href} value={formatInt(n)} className={`mt-1 block font-serif text-card-title ${tone}`} />
            </Card>
          ))}
          <Card className="p-4">
            <p className="text-2xs text-cool-gray">Merge reviews waiting</p>
            <p className="mt-1 font-serif text-card-title text-amber" data-testid="pending-reviews">
              {formatInt(health.pendingReviews)}
            </p>
          </Card>
        </div>
      </section>
      {r && (
        <section className="space-y-3" data-testid="merge-review">
          <h2 className="font-sans text-ui font-semibold text-forest">Merge review</h2>
          {r.reason && (
            <p className="flex items-center gap-2 rounded-xl bg-amber-bg px-4 py-2.5 text-meta text-amber">
              <Icon name="review" size={16} /> {r.reason}
            </p>
          )}
          <div className="grid gap-4 lg:grid-cols-2">
            <Side title="A · keeps its key" side={r.a} other={r.b} testId="review-a" />
            <Side title="B · would merge into A" side={r.b} other={r.a} testId="review-b" />
          </div>
          <p className="text-2xs text-cool-gray">
            <span className="mr-1 inline-block size-3 rounded-sm border border-line bg-amber-bg/50 align-middle" aria-hidden /> Highlighted = the two records differ in this field.
          </p>
          <ReviewDecision key={r.id} reviewId={r.id} kind={r.kind} aName={r.a.rows[0]?.[1] ?? r.a.label} bName={r.b.rows[0]?.[1] ?? r.b.label} />
        </section>
      )}
    </div>
  );
}
