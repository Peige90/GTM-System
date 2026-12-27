"use client";

// Export page (PLAN M6, Pen frame "Export"): the data export card (Everything,
// the list's current filter, or the rows picked on the list) and the recovery
// file card. The list hands its filter, search text and selection over in
// sessionStorage (never in a URL: the search text is a person's name at times,
// user decision 26/12); counts come from countScopeAction (POST) and the file
// from POST /api/export. Both are admin only on the server.
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { countScopeAction } from "@/server/actions/export";
import { formatInt } from "../ui/format";
import { Icon } from "../ui/icons";
import { Card, Eyebrow } from "../ui/primitives";
import { Button, ErrorText, type WriteError } from "../write/kit";

/** What the list hands over (sessionStorage key EXPORT_HANDOFF). */
export type ExportHandoff = { mode: "accounts" | "prospects"; query: string; q: string; labels: string[]; ids: string[] };
export const EXPORT_HANDOFF = "gtm.export-handoff";

type Counts = { accounts: number; prospects: number; deals: number };
type Scope = { type: "all" } | { type: "filter"; query: string; q?: string } | { type: "selected"; mode: "accounts" | "prospects"; ids: string[] };
type Choice = "all" | "filter" | "selected";

const ERRORS: Record<string, string> = {
  ORIGIN: "The export must come from this app.",
  VALIDATION: "The export request was not valid. Open the list and try again.",
  FORBIDDEN: "Only admins can export.",
};

const plural = (n: number, one: string) => `${formatInt(n)} ${n === 1 ? one : `${one}s`}`;
const countsText = (c: Counts) => `${plural(c.accounts, "account")} · ${plural(c.prospects, "prospect")} · ${plural(c.deals, "deal")}`;

function parseHandoff(raw: string | null): ExportHandoff | null {
  try {
    if (!raw) return null;
    const h = JSON.parse(raw) as Partial<ExportHandoff>;
    if ((h.mode !== "accounts" && h.mode !== "prospects") || typeof h.query !== "string") return null;
    return { mode: h.mode, query: h.query, q: typeof h.q === "string" ? h.q : "", labels: Array.isArray(h.labels) ? h.labels.filter((x) => typeof x === "string") : [], ids: Array.isArray(h.ids) ? h.ids.filter((x) => typeof x === "string") : [] };
  } catch {
    return null;
  }
}

function scopeOf(c: Choice, handoff: ExportHandoff | null): Scope | null {
  if (c === "all") return { type: "all" };
  if (!handoff) return null;
  if (c === "filter") return { type: "filter", query: handoff.query, ...(handoff.q ? { q: handoff.q } : {}) };
  return handoff.ids.length ? { type: "selected", mode: handoff.mode, ids: handoff.ids } : null;
}

const noSubscribe = () => () => undefined;

async function download(body: unknown): Promise<WriteError | null> {
  const res = await fetch("/api/export", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
  if (!res) return { message: "The export failed. Try again." };
  if (res.status !== 200) {
    const code = ((await res.json().catch(() => null)) as { code?: string } | null)?.code ?? "";
    return { message: ERRORS[code] ?? (res.status === 401 ? "Your session ended. Sign in again." : res.status === 403 ? ERRORS.FORBIDDEN! : "The export failed. Try again."), code };
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "gtm-export.xlsx";
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return null;
}

function Row({ title, detail, children }: { title: string; detail: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3 rounded-xl bg-admin-bg px-3 py-2.5 text-meta">
      {children}
      <span className="w-28 shrink-0 font-semibold text-forest xl:w-40">{title}</span>
      <span className="min-w-0 flex-1 text-cool-gray [overflow-wrap:anywhere]">{detail}</span>
    </div>
  );
}

export function ExportPanel({ everything, reviews, columns }: { everything: Counts; reviews: { pending: number; decided: number }; columns: { accounts: number; prospects: number; deals: number } }) {
  const router = useRouter();
  // sessionStorage exists only in the browser: the server render (and hydration) shows "Everything" alone.
  const raw = useSyncExternalStore(noSubscribe, () => sessionStorage.getItem(EXPORT_HANDOFF), () => null);
  const handoff = useMemo(() => parseHandoff(raw), [raw]);
  const [picked, setChoice] = useState<Choice | null>(null);
  const choice: Choice = picked ?? (handoff ? (handoff.ids.length ? "selected" : "filter") : "all");
  const [counts, setCounts] = useState<Partial<Record<Choice, Counts | "error">>>({ all: everything });
  const [busy, setBusy] = useState<"data" | "recovery" | null>(null);
  const [error, setError] = useState<{ kind: "data" | "recovery"; e: WriteError } | null>(null);
  const [done, setDone] = useState<{ kind: "data" | "recovery"; text: string } | null>(null);

  useEffect(() => {
    let live = true;
    for (const c of ["filter", "selected"] as const) {
      const scope = scopeOf(c, handoff);
      if (!scope) continue;
      countScopeAction(scope)
        .then((r) => live && setCounts((x) => ({ ...x, [c]: r.ok ? r.data : "error" })))
        .catch(() => live && setCounts((x) => ({ ...x, [c]: "error" })));
    }
    return () => {
      live = false;
    };
  }, [handoff]);

  const current = counts[choice];
  const n = current && current !== "error" ? current : null;
  const what = handoff?.mode === "prospects" && choice !== "all" ? plural(n?.prospects ?? 0, "prospect") : plural(n?.accounts ?? 0, "account");

  const run = async (kind: "data" | "recovery") => {
    const scope = scopeOf(choice, handoff);
    if (kind === "data" && !scope) return;
    setBusy(kind);
    setError(null);
    setDone(null);
    const e = await download(kind === "data" ? { kind, scope } : { kind });
    setBusy(null);
    if (e) return setError({ kind, e });
    setDone({ kind, text: kind === "data" ? `Downloaded ${what}.` : "Downloaded the recovery file." });
    router.refresh();
  };

  const filterDetail = handoff ? (
    <>
      {counts.filter === "error" ? "Could not count" : counts.filter ? plural(handoff.mode === "accounts" ? counts.filter.accounts : counts.filter.prospects, handoff.mode === "accounts" ? "account" : "prospect") : "Counting…"}
      {handoff.q ? ` · Search: “${handoff.q}”` : ""}
      {handoff.labels.length ? ` · ${handoff.labels.join(" · ")}` : handoff.q ? "" : " · no filter"}
    </>
  ) : (
    "Open the Accounts list, filter it, then choose Export there."
  );
  const selectedDetail = handoff?.ids.length ? `${plural(handoff.ids.length, handoff.mode === "accounts" ? "account" : "prospect")} picked on the list` : "Select rows on the Accounts list, then choose Export there.";

  const option = (c: Choice, title: string, detail: React.ReactNode, enabled: boolean) => (
    <label
      key={c}
      className={`flex items-start gap-3 rounded-xl px-3 py-2.5 text-meta ${choice === c ? "bg-mint ring-1 ring-mint-line" : "bg-admin-bg"} ${enabled ? "cursor-pointer" : "cursor-not-allowed opacity-70"}`}
      data-testid={`export-scope-${c}`}
    >
      <input type="radio" name="export-scope" value={c} checked={choice === c} disabled={!enabled} onChange={() => setChoice(c)} className="mt-0.5 accent-[var(--color-leaf)]" />
      <span className="w-28 shrink-0 font-semibold text-forest xl:w-36">{title}</span>
      <span className="min-w-0 flex-1 text-cool-gray [overflow-wrap:anywhere]">{detail}</span>
    </label>
  );

  return (
    <div className="grid items-start gap-5 lg:grid-cols-2">
      <Card className="space-y-4 p-5" data-testid="export-data">
        <div>
          <Eyebrow className="text-neon">For daily use</Eyebrow>
          <h2 className="mt-2 text-row-title font-semibold text-forest">Data export</h2>
          <p className="mt-2 text-meta text-cool-gray">
            Accounts, Prospects and Deals with the same column names and order as today&apos;s Excel. Account Status is the computed status; prospect tags go in an extra last column &quot;Campaign / List&quot;.
          </p>
        </div>
        <fieldset className="space-y-2">
          <legend className="pb-2 text-meta font-semibold text-forest">What to export</legend>
          {option("all", "Everything", countsText(everything), true)}
          {option("filter", "Current filter", filterDetail, handoff !== null)}
          {option("selected", "Selected rows", selectedDetail, (handoff?.ids.length ?? 0) > 0)}
        </fieldset>
        <div className="space-y-2">
          <p className="text-meta font-semibold text-forest">Sheets</p>
          <Row title="Accounts" detail={`${columns.accounts} columns, incl. Key phụ (đã gộp)`} />
          <Row title="Prospects" detail={`${columns.prospects} columns + Campaign / List`} />
          <Row title="Deals" detail={`${columns.deals} columns, read-only from HubSpot`} />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button tone="primary" onClick={() => run("data")} disabled={busy !== null || !n} data-testid="export-data-button">
            <Icon name="export" size={15} />
            {busy === "data" ? "Preparing the file…" : `Download ${what} (.xlsx)`}
          </Button>
          {done?.kind === "data" && (
            <span role="status" className="text-meta text-leaf">
              {done.text}
            </span>
          )}
        </div>
        <ErrorText error={error?.kind === "data" ? error.e : null} />
      </Card>

      <Card className="space-y-4 p-5" data-testid="export-recovery">
        <div>
          <Eyebrow className="text-amber">To go back to Excel</Eyebrow>
          <h2 className="mt-2 text-row-title font-semibold text-forest">Recovery file</h2>
          <p className="mt-2 text-meta text-cool-gray">Everything gtm_merge.py reads, so the old Excel workflow keeps working. Always the whole database.</p>
        </div>
        <div>
          <p className="text-meta font-semibold text-forest">Six sheets</p>
          <p className="mt-2 text-meta text-forest">
            Accounts · Prospects · Deals · Cần kiểm tra ({formatInt(reviews.pending)} waiting, {formatInt(reviews.decided)} decided) · Lịch sử gộp · Sources
          </p>
        </div>
        <div className="space-y-2">
          <p className="text-meta font-semibold text-forest">How to use it</p>
          <Row title="1. Rename" detail="GTM_Prospect_Database.xlsx" />
          <Row title="2. Folder" detail="Put it in a folder with an empty Inbox/ folder" />
          <Row title="3. Run" detail={<><code className="font-mono text-2xs">python3 tools/gtm_merge.py --root=&lt;folder&gt;</code> · rebuilds README, Lists, Dashboard</>} />
        </div>
        <div className="rounded-xl bg-amber-bg px-3.5 py-2.5 text-meta">
          <p className="font-semibold text-amber">Not in the file</p>
          <p className="mt-1 text-cool-gray">Timeline beyond History and Notes, research sources, prospect aliases, locked fields and app users.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={() => run("recovery")} disabled={busy !== null} data-testid="export-recovery-button">
            {busy === "recovery" ? "Preparing the file…" : "Download recovery file"}
          </Button>
          {done?.kind === "recovery" && (
            <span role="status" className="text-meta text-leaf">
              {done.text}
            </span>
          )}
        </div>
        <ErrorText error={error?.kind === "recovery" ? error.e : null} />
      </Card>
    </div>
  );
}
