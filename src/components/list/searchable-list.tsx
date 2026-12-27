"use client";

// The Accounts / Prospects list with its free-text search (user decision 26/12):
// filters, sort and page live in the URL (server-rendered), the search text does
// not — it stays in this component's state and runs through searchListAction (a
// POST), so a person's name never lands in a URL or the request log. A search
// survives filter and sort changes on the list (same component instance); a new
// visit to the list (a dashboard drill-down, a reload) starts without one, so a
// drill-down's count always equals the list's total.
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useRef, useState, useTransition } from "react";
import { searchListAction } from "@/server/actions/list";
import { EXPORT_HANDOFF, type ExportHandoff } from "../export/export-panel";
import { withParams } from "../links";
import { formatInt } from "../ui/format";
import { Icon } from "../ui/icons";
import { Notice, Pagination } from "../ui/primitives";
import { BulkTagBar, type TagOption } from "../write/tags";
import { ListTable, type HeaderFilter, type ListColumn } from "./list-table";

type Row = Record<string, unknown> & { id: string };
type PageData = { rows: Row[]; total: number; page: number; pageSize: number };

type Props = {
  mode: "accounts" | "prospects";
  columns: ListColumn[];
  defaultColumns: string[];
  initial: PageData;
  sort: string;
  dir: "asc" | "desc";
  query: string;
  headerFilters: Record<string, HeaderFilter>;
  filters: ReactNode;
  chips?: ReactNode;
  placeholder: string;
  sortLabel: string;
  /** The page's default layout (the column picker's reset). */
  resetColumns: string[];
  /** Admin: select rows for bulk tag (PLAN M5.4); the tags offered by the picker. */
  bulk?: { tags: TagOption[] };
  /** Admin: the active filter chips, handed to the Export page with the filter, search text and selection (PLAN M6). */
  exportLabels?: string[];
};

export function SearchableList(p: Props) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  const [qPage, setQPage] = useState(1);
  const [found, setFound] = useState<PageData | null>(null);
  const [failed, setFailed] = useState(false);
  const [pending, start] = useTransition();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seq = useRef(0);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  // A new list (filters, sort, page, search) starts with nothing selected.
  const listKey = `${p.query}|${q}|${qPage}`;
  const [selectedFor, setSelectedFor] = useState(listKey);
  if (selectedFor !== listKey) {
    setSelectedFor(listKey);
    setSelected(new Set());
  }

  useEffect(() => {
    if (!q) return;
    const mine = ++seq.current;
    start(async () => {
      const r = await searchListAction({ query: p.query, q, page: qPage }).catch(() => null);
      if (mine !== seq.current) return;
      if (r && r.ok) {
        setFound(r.data as unknown as PageData);
        setFailed(false);
      } else setFailed(true);
    });
  }, [q, qPage, p.query]);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const apply = (v: string) => {
    const next = v.trim();
    setQPage(1);
    if (!next) {
      seq.current++;
      setFound(null);
      setFailed(false);
    }
    setQ(next);
  };
  const data = q && found ? found : p.initial;
  // The Export page reads this from sessionStorage: the search text never goes into a URL (user decision 26/12).
  const openExport = () => {
    const h: ExportHandoff = { mode: p.mode, query: p.query, q, labels: p.exportLabels ?? [], ids: [...selected] };
    try {
      sessionStorage.setItem(EXPORT_HANDOFF, JSON.stringify(h));
    } catch {
      // Storage full or blocked: the Export page then offers Everything only.
    }
    router.push("/export");
  };
  const first = (data.page - 1) * data.pageSize + 1;
  const last = first + data.rows.length - 1;

  const search = (
    <label className="relative block w-72">
      <span className="sr-only">Search</span>
      <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-cool-gray">
        <Icon name="search" size={16} />
      </span>
      <input
        type="search"
        value={text}
        maxLength={200}
        placeholder={p.placeholder}
        data-testid="list-search"
        aria-busy={pending}
        onChange={(e) => {
          setText(e.target.value);
          if (timer.current) clearTimeout(timer.current);
          const v = e.target.value;
          timer.current = setTimeout(() => apply(v), 400);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            if (timer.current) clearTimeout(timer.current);
            apply(text);
          }
        }}
        className="w-full rounded-xl border border-line bg-white py-2 pl-9 pr-3 text-meta text-forest outline-none placeholder:text-cool-gray focus:border-leaf-soft focus:ring-2 focus:ring-mint-line"
      />
    </label>
  );

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3 pb-2">
        <p className="flex items-baseline gap-3">
          <span className="font-serif text-title leading-none text-leaf" data-testid="list-total">
            {formatInt(data.total)}
          </span>
          <span className="text-meta text-cool-gray">
            {p.mode === "accounts" ? "accounts" : "prospects"} match{q ? " the search" : ""}
          </span>
        </p>
        {p.exportLabels && (
          <button type="button" onClick={openExport} className="inline-flex items-center gap-1.5 rounded-xl border border-line bg-white px-3.5 py-2 text-meta font-semibold text-forest hover:border-leaf-soft" data-testid="list-export">
            <Icon name="export" size={15} /> {selected.size ? `Export ${formatInt(selected.size)} selected` : "Export this list"}
          </button>
        )}
      </div>
      {failed && (
        <Notice tone="danger" title="The search could not run.">
          Try again, or clear the search box.
        </Notice>
      )}
      <ListTable
        bulkBar={p.bulk ? <BulkTagBar mode={p.mode} ids={[...selected]} allTags={p.bulk.tags} onDone={() => undefined} /> : undefined}
        resetColumns={p.resetColumns}
        selection={
          p.bulk
            ? {
                selected,
                toggle: (id) => setSelected((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set([...s, id]))),
                toggleAll: (ids, on) => setSelected((s) => (on ? new Set([...s, ...ids]) : new Set([...s].filter((x) => !ids.includes(x))))),
              }
            : undefined
        }
        mode={p.mode}
        columns={p.columns}
        defaultColumns={p.defaultColumns}
        rows={data.rows}
        sort={p.sort}
        dir={p.dir}
        query={p.query}
        headerFilters={p.headerFilters}
        toolbar={
          <>
            {search}
            {p.filters}
          </>
        }
        chips={p.chips}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-2xs text-cool-gray">
          {data.total ? `Rows ${formatInt(first)}–${formatInt(last)} of ${formatInt(data.total)}` : "No rows"} · {p.sortLabel}
        </p>
        {q ? (
          <nav aria-label="Pagination" className="flex items-center gap-2 text-meta" data-testid="search-pagination">
            <button type="button" disabled={data.page <= 1} onClick={() => setQPage(data.page - 1)} className="rounded-lg px-2 py-1 text-forest disabled:text-cool-gray" aria-label="Previous page">
              ‹
            </button>
            <span className="tabular-nums text-cool-gray">
              {data.page} / {Math.max(1, Math.ceil(data.total / data.pageSize))}
            </span>
            <button type="button" disabled={data.page * data.pageSize >= data.total} onClick={() => setQPage(data.page + 1)} className="rounded-lg px-2 py-1 text-forest disabled:text-cool-gray" aria-label="Next page">
              ›
            </button>
          </nav>
        ) : (
          <Pagination page={data.page} pageSize={data.pageSize} total={data.total} hrefFor={(n) => withParams(p.query, { page: n === 1 ? undefined : String(n) }, "/accounts")} />
        )}
      </div>
    </>
  );
}
