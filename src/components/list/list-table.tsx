"use client";

// Accounts / Prospects table (SPEC §3.3, PLAN M5.4). Server-side pagination,
// sort and filters live in the URL; this component renders the page of rows,
// the sortable headers (↕ / ↑ / ↓) and the column filter icons, which open the
// same picker as the filter bar. The column picker changes the layout for this
// visit only: saving a personal column set is the write milestone (G4).
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { MultiSelect, type PickerOption } from "../filters/multi-select";
import { withParams } from "../links";
import { formatDay, formatInt, formatUsd } from "../ui/format";
import { Icon } from "../ui/icons";
import { ScrollX } from "../ui/scroll-x";
import { ariaSort, OutcomeText, StatusChip, TagList } from "../ui/primitives";

export type ListColumn = { id: string; label: string; sortable: boolean };
export type HeaderFilter = { param: string; label: string; options: PickerOption[]; selected: string[] };
type Row = Record<string, unknown> & { id: string };

type Props = {
  mode: "accounts" | "prospects";
  columns: ListColumn[];
  defaultColumns: string[];
  rows: Row[];
  sort: string;
  dir: "asc" | "desc";
  query: string;
  headerFilters: Record<string, HeaderFilter>;
  /** The filter controls; the Columns button joins them at the end of the row. */
  toolbar: ReactNode;
  /** Active filter chips, under the toolbar. */
  chips?: ReactNode;
};

/** Shorter header labels where the full name would widen the column (review design 3). */
const HEADER: Record<string, string> = { prospectCount: "Pros.", dealCount: "Deals", tags: "Tags", sizeBand: "Size", dealValueUsd: "Deal value" };
const RIGHT = new Set(["prospectCount", "dealCount", "dealValueUsd", "sourceCount"]);

const NUMERIC = new Set<string>(["prospectCount", "dealCount", "dealValueUsd", "sourceCount", "status", "outcome", "lastTouch", "firstTouch", "nextAction", "nextActionDue", "meetingDate"]);
const DATES = new Set(["firstTouch", "lastTouch", "nextActionDue", "meetingDate"]);

function text(v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  if (Array.isArray(v)) return v.length ? v.join("; ") : "—";
  return String(v);
}

function Cell({ id, row, mode, shown }: { id: string; row: Row; mode: Props["mode"]; shown: readonly string[] }) {
  const v = row[id];
  switch (id) {
    case "company":
      if (mode === "accounts") {
        return (
          <span className="block min-w-[150px]">
            <Link href={`/accounts/${row.id}`} className="font-medium text-forest hover:underline" title={text(v)}>
              {text(v)}
            </Link>
            {row.website && !shown.includes("website") ? <span className="block max-w-[180px] truncate text-2xs text-cool-gray" title={String(row.website)}>{String(row.website)}</span> : null}
          </span>
        );
      }
      return <span className="block min-w-[170px]">{text(v)}</span>;
    case "fullName":
      return (
        <span className="block min-w-[140px]">
          <Link href={`/accounts/${String(row.accountId)}?prospect=${row.id}`} className="font-medium text-forest hover:underline" title={text(v)}>
            {text(v)}
          </Link>
          {row.title && !shown.includes("title") ? <span className="block max-w-[180px] truncate text-2xs text-cool-gray" title={String(row.title)}>{String(row.title)}</span> : null}
        </span>
      );
    case "status":
      return <StatusChip status={(v as string) ?? null} />;
    case "outcome":
      return <OutcomeText outcome={(v as string) ?? null} />;
    case "tags":
      return <TagList tags={(v as { id: string; name: string }[]) ?? []} />;
    case "sizeBand":
      return v ? <span className="whitespace-nowrap">{String(v)}</span> : <span className="text-cool-gray">No data</span>;
    case "prospectCount":
    case "dealCount":
    case "sourceCount":
      return <span className="tabular-nums">{formatInt(v as number)}</span>;
    case "dealValueUsd":
      return <span className="tabular-nums">{formatUsd(v as string | null)}</span>;
    case "nextAction":
      return v ? (
        <span className="block min-w-[140px]">
          {String(v)}
          {row.nextActionDue ? <span className="block text-2xs text-cool-gray">due {formatDay(String(row.nextActionDue))}</span> : null}
        </span>
      ) : (
        <span className="text-cool-gray">—</span>
      );
    case "accountKey":
    case "prospectKey":
      return <span className="font-mono text-2xs">{text(v)}</span>;
    case "linkedin":
    case "linkedinCompany":
    case "website":
    case "directoryProfile":
      return <span className="block max-w-[140px] truncate" title={text(v)}>{text(v)}</span>;
    default:
      if (DATES.has(id)) return <span className="whitespace-nowrap">{v ? formatDay(String(v)) : <span className="text-cool-gray">No date</span>}</span>;
      return <span className="block max-w-[140px] truncate" title={text(v)}>{text(v)}</span>;
  }
}

export function ListTable({ mode, columns, defaultColumns, rows, sort, dir, query, headerFilters, toolbar, chips }: Props) {
  const [visible, setVisible] = useState<string[]>(defaultColumns);
  const [picker, setPicker] = useState(false);
  const byId = new Map(columns.map((c) => [c.id, c]));
  const shown = visible.map((id) => byId.get(id)!).filter(Boolean);
  const sortHref = (id: string) => {
    const next = sort === id ? (dir === "asc" ? "desc" : "asc") : NUMERIC.has(id) ? "desc" : "asc";
    return withParams(query, { sort: id, dir: next, page: undefined }, "/accounts");
  };
  const move = (id: string, delta: number) =>
    setVisible((v) => {
      const i = v.indexOf(id);
      const j = i + delta;
      if (i < 0 || j < 0 || j >= v.length) return v;
      const out = [...v];
      [out[i], out[j]] = [out[j]!, out[i]!];
      return out;
    });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2" data-testid="list-filters">
        {toolbar}
      <div className="relative ml-auto">
        <button
          type="button"
          onClick={() => setPicker((p) => !p)}
          aria-expanded={picker}
          data-testid="column-picker"
          className="inline-flex items-center gap-2 rounded-xl border border-line bg-white px-3 py-1.5 text-meta font-medium text-forest hover:border-leaf-soft"
        >
          <Icon name="columns" size={16} /> Columns
        </button>
        {picker && (
          <div className="absolute right-0 z-30 mt-2 w-80 rounded-2xl border border-line bg-white p-3 shadow-[0_8px_24px_rgba(0,30,43,0.12)]">
            <p className="text-2xs text-cool-gray">Show, hide and reorder columns for this visit. Saving your own layout comes with the next release.</p>
            <ul className="mt-2 max-h-80 overflow-y-auto">
              {[...visible, ...columns.map((c) => c.id).filter((id) => !visible.includes(id))].map((id) => {
                const on = visible.includes(id);
                return (
                  <li key={id} className="flex items-center gap-2 py-1 text-meta">
                    <input
                      type="checkbox"
                      checked={on}
                      disabled={on && visible.length === 1}
                      onChange={() => setVisible((v) => (on ? v.filter((x) => x !== id) : [...v, id]))}
                      className="accent-neon"
                      aria-label={`Show ${byId.get(id)?.label}`}
                    />
                    <span className="flex-1">{byId.get(id)?.label}</span>
                    {on && (
                      <>
                        <button type="button" onClick={() => move(id, -1)} className="px-1 text-cool-gray hover:text-forest" aria-label={`Move ${byId.get(id)?.label} left`}>
                          ↑
                        </button>
                        <button type="button" onClick={() => move(id, 1)} className="px-1 text-cool-gray hover:text-forest" aria-label={`Move ${byId.get(id)?.label} right`}>
                          ↓
                        </button>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
      </div>
      {chips}
      <ScrollX className="rounded-2xl border border-line bg-white" testId="list-scroll">
        <table className="w-full text-meta" data-testid="list-table">
          <thead className="bg-admin-bg">
            <tr>
              {shown.map((c) => {
                const f = headerFilters[c.id];
                const active = sort === c.id;
                return (
                  <th
                    key={c.id}
                    scope="col"
                    aria-sort={c.sortable ? ariaSort(active, dir) : undefined}
                    className={`whitespace-nowrap bg-admin-bg px-2 py-2.5 first:sticky first:left-0 first:z-10 first:pl-4 ${RIGHT.has(c.id) ? "text-right" : "text-left"}`}
                  >
                    <span className={`inline-flex items-center gap-1 ${RIGHT.has(c.id) ? "flex-row-reverse" : ""}`}>
                      {c.sortable ? (
                        <Link href={sortHref(c.id)} className={`eyebrow inline-flex items-center gap-1 hover:text-forest ${active ? "text-forest" : "text-cool-gray"}`} data-testid={`sort-${c.id}`}>
                          {HEADER[c.id] ?? c.label}
                          <span aria-hidden className={active ? "text-forest" : "text-cool-gray/50"}>
                            {active ? (dir === "asc" ? "↑" : "↓") : "↕"}
                          </span>
                        </Link>
                      ) : (
                        <span className="eyebrow text-cool-gray">{HEADER[c.id] ?? c.label}</span>
                      )}
                      {f && <MultiSelect variant="icon" label={f.label} param={f.param} options={f.options} selected={f.selected} basePath="/accounts" query={query} />}
                    </span>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="group border-t border-line align-top" data-testid="list-row">
                {shown.map((c) => (
                  <td key={c.id} className={`bg-white px-2 py-2.5 group-hover:bg-paper first:sticky first:left-0 first:z-10 first:pl-4 first:shadow-[1px_0_0_var(--color-line)] ${RIGHT.has(c.id) ? "text-right" : ""}`}>
                    <Cell id={c.id} row={r} mode={mode} shown={visible} />
                  </td>
                ))}
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={shown.length} className="px-3 py-10 text-center text-cool-gray">
                  No {mode} match these filters.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </ScrollX>
    </div>
  );
}
