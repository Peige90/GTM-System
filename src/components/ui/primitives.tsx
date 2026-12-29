// Presentational building blocks in the CV design tokens (SPEC §5, src/app/tokens.css).
import Link from "@/components/app-link";
import type { ReactNode } from "react";

/** SPEC §5 radius: dashboard cards 28px (`card`), panels 16px (`panel`). */
export function Card({ children, className = "", radius = "panel", ...rest }: { children: ReactNode; className?: string; radius?: "card" | "panel"; "data-testid"?: string }) {
  return (
    <section {...rest} className={`${radius === "card" ? "rounded-card" : "rounded-2xl"} border border-line bg-white ${className}`}>
      {children}
    </section>
  );
}

/** aria-sort of a sortable column header cell. */
export function ariaSort(active: boolean, dir: "asc" | "desc"): "ascending" | "descending" | "none" {
  return active ? (dir === "asc" ? "ascending" : "descending") : "none";
}

export function Eyebrow({ children, className = "text-cool-gray" }: { children: ReactNode; className?: string }) {
  return <p className={`eyebrow ${className}`}>{children}</p>;
}

export function PageHeader({ eyebrow, title, children, aside }: { eyebrow?: string; title: ReactNode; children?: ReactNode; aside?: ReactNode }) {
  return (
    <header className="mb-6 flex items-end justify-between gap-4">
      <div className="min-w-0">
        {eyebrow && <Eyebrow className="text-leaf-soft">{eyebrow}</Eyebrow>}
        <h1 className="text-heading leading-tight">{title}</h1>
        {children && <div className="mt-1 text-meta text-cool-gray">{children}</div>}
      </div>
      {aside && <div className="shrink-0">{aside}</div>}
    </header>
  );
}

const STATUS_STYLE: Record<string, string> = {
  Target: "bg-admin-bg text-cool-gray border-line",
  Outreach: "bg-amber-bg text-amber border-amber-bg",
  Meeting: "bg-mint text-leaf-soft border-mint-line",
  "Qualified Lead": "bg-forest text-neon border-forest",
};

/** Status chip colours from SPEC §5: Target cool-gray, Outreach amber, Meeting leaf-soft, QL neon on forest. */
export function StatusChip({ status }: { status: string | null }) {
  if (!status) return <span className="text-cool-gray">—</span>;
  return (
    <span data-status={status} className={`inline-flex items-center whitespace-nowrap rounded-lg border px-2 py-0.5 text-2xs font-semibold ${STATUS_STYLE[status] ?? STATUS_STYLE.Target}`}>
      {status}
    </span>
  );
}

const OUTCOME_STYLE: Record<string, string> = { Won: "text-leaf", Lost: "text-danger", Disqualified: "text-danger" };
export function OutcomeText({ outcome }: { outcome: string | null }) {
  return <span className={OUTCOME_STYLE[outcome ?? ""] ?? "text-body"}>{outcome ?? "—"}</span>;
}

export function TagChip({ children, href, title }: { children: ReactNode; href?: string; title?: string }) {
  const cls = "inline-block max-w-[150px] truncate whitespace-nowrap rounded-lg border border-mint-line bg-mint px-2 py-0.5 text-2xs font-medium text-leaf";
  return href ? (
    <Link href={href} className={`${cls} hover:underline`} title={title}>
      {children}
    </Link>
  ) : (
    <span className={cls} title={title}>
      {children}
    </span>
  );
}

export function TagList({ tags, max = 1, empty = "—" }: { tags: { id: string; name: string }[]; max?: number; empty?: string | null }) {
  if (tags.length === 0) return empty ? <span className="text-cool-gray">{empty}</span> : null;
  return (
    <span className="inline-flex min-w-0 flex-nowrap items-center gap-1 whitespace-nowrap">
      {tags.slice(0, max).map((t) => (
        <TagChip key={t.id} title={t.name}>{t.name}</TagChip>
      ))}
      {tags.length > max && (
        <span className="shrink-0 text-2xs text-cool-gray" title={tags.slice(max).map((t) => t.name).join(", ")}>
          +{tags.length - max}
        </span>
      )}
    </span>
  );
}

export function Badge({ children, tone = "neon" }: { children: ReactNode; tone?: "neon" | "amber" | "gray" | "danger" }) {
  const tones = {
    neon: "bg-neon text-forest",
    amber: "bg-amber-bg text-amber",
    gray: "bg-admin-bg text-cool-gray",
    danger: "bg-danger-bg text-danger",
  };
  return <span className={`inline-flex min-w-6 items-center justify-center rounded-lg px-1.5 py-0.5 text-2xs font-semibold ${tones[tone]}`}>{children}</span>;
}

/** A dashboard number that opens the list with exactly these records. */
export function NumberLink({ href, value, className = "", label }: { href: string; value: string | number; className?: string; label?: string }) {
  return (
    <Link href={href} className={`tabular-nums hover:underline ${className}`} aria-label={label} data-drill={href}>
      {value}
    </Link>
  );
}

export function Progress({ value, max }: { value: number | null; max: number | null }) {
  const pct = value === null || !max ? 0 : Math.min(100, Math.round((value / max) * 100));
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-admin-bg" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
      <div className="h-full rounded-full bg-neon" style={{ width: `${pct}%` }} />
    </div>
  );
}

export function Notice({ tone = "amber", title, children }: { tone?: "amber" | "danger" | "mint"; title?: ReactNode; children?: ReactNode }) {
  const tones = {
    amber: "border-amber-bg bg-amber-bg text-amber",
    danger: "border-danger-line bg-danger-bg text-danger",
    mint: "border-mint-line bg-mint text-leaf",
  };
  return (
    <div role={tone === "danger" ? "alert" : "status"} className={`rounded-xl border px-4 py-3 text-meta ${tones[tone]}`}>
      {title && <p className="font-semibold">{title}</p>}
      {children && <div className={title ? "mt-0.5 text-body" : ""}>{children}</div>}
    </div>
  );
}

export function Segmented({ items }: { items: { label: ReactNode; href: string; active: boolean; testId?: string }[] }) {
  return (
    <div className="inline-flex rounded-xl bg-admin-bg p-1 text-meta">
      {items.map((i) => (
        <Link
          key={i.href}
          href={i.href}
          data-testid={i.testId}
          aria-current={i.active ? "true" : undefined}
          className={`rounded-lg px-3 py-1 font-medium ${i.active ? "bg-white text-forest shadow-[0_1px_2px_rgba(0,30,43,0.08)]" : "text-cool-gray hover:text-forest"}`}
        >
          {i.label}
        </Link>
      ))}
    </div>
  );
}

export function Pagination({ page, pageSize, total, hrefFor }: { page: number; pageSize: number; total: number; hrefFor: (page: number) => string }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return null;
  const shown = [...new Set([1, page - 1, page, page + 1, pages].filter((p) => p >= 1 && p <= pages))].sort((a, b) => a - b);
  return (
    <nav aria-label="Pagination" className="flex items-center gap-1 text-meta">
      {page > 1 && (
        <Link href={hrefFor(page - 1)} className="rounded-lg px-2 py-1 text-forest hover:bg-admin-bg" aria-label="Previous page">
          ‹
        </Link>
      )}
      {shown.map((p, i) => (
        <span key={p} className="flex items-center">
          {i > 0 && shown[i - 1]! < p - 1 && <span className="px-1 text-cool-gray">…</span>}
          <Link href={hrefFor(p)} aria-current={p === page ? "page" : undefined} className={`min-w-7 rounded-lg px-2 py-1 text-center ${p === page ? "bg-forest text-white" : "text-forest hover:bg-admin-bg"}`}>
            {p}
          </Link>
        </span>
      ))}
      {page < pages && (
        <Link href={hrefFor(page + 1)} className="rounded-lg px-2 py-1 text-forest hover:bg-admin-bg" aria-label="Next page">
          ›
        </Link>
      )}
    </nav>
  );
}

/** Column header that sorts (SPEC §3.3): arrow on the active column, ↕ on the others. */
export function SortHeader({ label, href, active, dir, align = "left" }: { label: string; href?: string; active?: boolean; dir?: "asc" | "desc"; align?: "left" | "right" }) {
  const arrow = active ? (dir === "asc" ? "↑" : "↓") : "↕";
  const content = (
    <>
      {label}
      {href && <span aria-hidden className={active ? "text-forest" : "text-cool-gray/60"}>{arrow}</span>}
    </>
  );
  const cls = `eyebrow inline-flex items-center gap-1 ${align === "right" ? "justify-end" : ""} ${active ? "text-forest" : "text-cool-gray"}`;
  return href ? (
    <Link href={href} className={`${cls} hover:text-forest`}>
      {content}
    </Link>
  ) : (
    <span className={cls}>{content}</span>
  );
}

/** Next sort state when a header is clicked: same column flips, a new column starts descending for numbers and ascending for text. */
export function nextSort(current: { sort: string; dir: "asc" | "desc" }, column: string, numeric = false): { sort: string; dir: "asc" | "desc" } {
  if (current.sort === column) return { sort: column, dir: current.dir === "asc" ? "desc" : "asc" };
  return { sort: column, dir: numeric ? "desc" : "asc" };
}
