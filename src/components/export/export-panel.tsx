"use client";

// Export page (PLAN M6, Pen frame "Export"): the data export card (Everything,
// the list's current filter, or the rows picked on the list) and the recovery
// file card. The list hands its filter, search text and selection over in
// sessionStorage (handoff.ts: taken once, removed at once, 15 minutes at most,
// cleared at sign-out — never a URL); counts come from countScopeAction (POST)
// and the file from POST /api/export. Both are admin only on the server.
import Link from "@/components/app-link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { countScopeAction } from "@/server/actions/export";
import { formatInt } from "../ui/format";
import { Icon } from "../ui/icons";
import { Card, Eyebrow } from "../ui/primitives";
import { Button, ErrorText, type WriteError } from "../write/kit";
import { type ExportHandoff, holdHandoff, releaseHandoff, takeHandoff } from "./handoff";

type Counts = { accounts: number; prospects: number; deals: number };
type Scope = { type: "all" } | { type: "filter"; query: string; q?: string } | { type: "selected"; mode: "accounts" | "prospects"; ids: string[] };
type Choice = "all" | "filter" | "selected";
type Counted = Counts | "error" | undefined;

const ERRORS: Record<string, string> = {
  ORIGIN: "The export must come from this app.",
  VALIDATION: "The export request was not valid. Open the list and try again.",
  FORBIDDEN: "Only admins can export.",
  BUSY: "An export of yours is still being prepared. Try again when it has finished.",
  TOO_LARGE: "The selection is too large to send. Export the filter instead.",
};

const plural = (n: number, one: string) => `${formatInt(n)} ${n === 1 ? one : `${one}s`}`;
const countsText = (c: Counts) => `${plural(c.accounts, "account")} · ${plural(c.prospects, "prospect")} · ${plural(c.deals, "deal")}`;
const noSubscribe = () => () => undefined;

function scopeOf(c: Choice, handoff: ExportHandoff | null): Scope | null {
  if (c === "all") return { type: "all" };
  if (!handoff) return null;
  if (c === "filter") return { type: "filter", query: handoff.query, ...(handoff.q ? { q: handoff.q } : {}) };
  return handoff.ids.length ? { type: "selected", mode: handoff.mode, ids: handoff.ids } : null;
}

type Downloaded = { error: WriteError } | { longCells: number };

async function download(body: unknown): Promise<Downloaded> {
  const res = await fetch("/api/export", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
  if (!res) return { error: { message: "The export failed. Try again." } };
  if (res.status !== 200) {
    const code = ((await res.json().catch(() => null)) as { code?: string } | null)?.code ?? "";
    return { error: { message: ERRORS[code] ?? (res.status === 401 ? "Your session ended. Sign in again." : res.status === 403 ? ERRORS.FORBIDDEN! : "The export failed. Try again."), code } };
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "gtm-export.xlsx";
  const longCells = Number(res.headers.get("x-export-long-cells") ?? 0) || 0;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return { longCells };
}

function Row({ title, detail, wide = true }: { title: string; detail: React.ReactNode; wide?: boolean }) {
  return (
    <div className="flex items-start gap-3 rounded-xl bg-admin-bg px-3 py-2.5 text-meta">
      <span className={`${wide ? "w-28 xl:w-40" : "w-20 xl:w-28"} shrink-0 font-semibold text-forest`}>{title}</span>
      <span className="min-w-0 flex-1 text-cool-gray [overflow-wrap:anywhere]">{detail}</span>
    </div>
  );
}

type Props = { everything: Counts; reviews: { pending: number; decided: number }; columns: { accounts: number; prospects: number; deals: number } };

export function ExportPanel(props: Props) {
  // sessionStorage exists only in the browser: the server render (and hydration) shows "Everything" alone.
  const handoff = useSyncExternalStore(noSubscribe, takeHandoff, () => null);
  useEffect(() => {
    holdHandoff();
    return releaseHandoff;
  }, []);
  // A new handoff starts a fresh panel: picked option, counts and messages reset (D2).
  return <Panel key={handoff?.savedAt ?? "none"} handoff={handoff} {...props} />;
}

function Panel({ handoff, everything, reviews, columns }: Props & { handoff: ExportHandoff | null }) {
  const router = useRouter();
  const [picked, setPicked] = useState<Choice | null>(null);
  const [counted, setCounted] = useState<{ filter: Counted; selected: Counted }>({ filter: undefined, selected: undefined });
  const [busy, setBusy] = useState<"data" | "recovery" | null>(null);
  const busyRef = useRef(false);
  const [error, setError] = useState<{ kind: "data" | "recovery"; e: WriteError } | null>(null);
  const [status, setStatus] = useState("");

  const enabled: Record<Choice, boolean> = { all: true, filter: handoff !== null, selected: (handoff?.ids.length ?? 0) > 0 };
  const fallback: Choice = enabled.selected ? "selected" : enabled.filter ? "filter" : "all";
  // A picked option that is not available (any more) falls back (D2).
  const choice: Choice = picked && enabled[picked] ? picked : fallback;
  const countsOf = (c: Choice): Counted => (c === "all" ? everything : counted[c]);

  const count = useCallback(
    (c: "filter" | "selected") => {
      const scope = scopeOf(c, handoff);
      if (!scope) return;
      countScopeAction(scope)
        .then((r) => setCounted((x) => ({ ...x, [c]: r.ok ? r.data : "error" })))
        .catch(() => setCounted((x) => ({ ...x, [c]: "error" })));
    },
    [handoff],
  );
  useEffect(() => {
    count("filter");
    count("selected");
  }, [count]);
  const retry = (c: "filter" | "selected") => {
    setCounted((x) => ({ ...x, [c]: undefined }));
    count(c);
  };

  const mode = handoff?.mode ?? "accounts";
  const unit = choice !== "all" && mode === "prospects" ? "prospect" : "account";
  const current = countsOf(choice);
  // Never "Download 0 accounts" while counting or after a failed count (D1).
  const label = current === undefined ? "Counting…" : current === "error" ? "Download (.xlsx)" : `Download ${plural(unit === "prospect" ? current.prospects : current.accounts, unit)} (.xlsx)`;

  const pick = (c: Choice) => {
    setPicked(c);
    setStatus("");
    setError(null);
  };

  const run = async (kind: "data" | "recovery") => {
    if (busyRef.current) return;
    const scope = scopeOf(choice, handoff);
    if (kind === "data" && (!scope || current === undefined)) return;
    busyRef.current = true;
    setBusy(kind);
    setError(null);
    setStatus("Preparing the file…");
    const out = await download(kind === "data" ? { kind, scope } : { kind });
    busyRef.current = false;
    setBusy(null);
    if ("error" in out) {
      setStatus("");
      return setError({ kind, e: out.error });
    }
    const what = kind === "data" ? `Downloaded ${current && current !== "error" ? plural(unit === "prospect" ? current.prospects : current.accounts, unit) : "the export"}.` : "Downloaded the recovery file.";
    setStatus(out.longCells ? `${what} ${plural(out.longCells, "cell")} longer than Excel shows (32,767 characters): Excel cuts them when it opens the file.` : what);
    router.refresh();
  };

  const countDetail = (c: "filter" | "selected") => {
    const v = counted[c];
    if (v === undefined) return "Counting…";
    if (v === "error")
      return (
        <>
          Could not count.{" "}
          <button type="button" onClick={() => retry(c)} className="font-medium text-leaf underline" data-testid={`export-retry-${c}`}>
            Retry
          </button>
        </>
      );
    return countsText(v);
  };
  const listName = mode === "prospects" ? "the Prospects list" : "the Accounts list";
  const accountsList = (
    <Link href="/accounts" className="font-medium text-leaf hover:underline">
      Accounts list
    </Link>
  );
  const filterDetail = handoff ? (
    <>
      {countDetail("filter")} · from {listName}
      {handoff.q ? ` · Search: “${handoff.q}”` : ""}
      {handoff.labels.length ? ` · ${handoff.labels.join(" · ")}` : handoff.q ? "" : " · no filter"}
    </>
  ) : (
    <>Filter the {accountsList}, then choose Export there.</>
  );
  const selectedDetail = handoff?.ids.length ? (
    <>
      {plural(handoff.ids.length, mode === "accounts" ? "account" : "prospect")} picked on {listName} · {countDetail("selected")}
    </>
  ) : (
    <>Select rows on the {accountsList}, then choose Export there.</>
  );

  const option = (c: Choice, title: string, detail: React.ReactNode) => (
    <label
      key={c}
      className={`flex items-start gap-3 rounded-xl px-3 py-2.5 text-meta ${choice === c ? "bg-mint ring-1 ring-mint-line" : "bg-admin-bg"} ${enabled[c] ? "cursor-pointer" : ""}`}
      data-testid={`export-scope-${c}`}
    >
      <input type="radio" name="export-scope" value={c} checked={choice === c} disabled={!enabled[c]} onChange={() => pick(c)} className={`mt-0.5 accent-[var(--color-leaf)] ${enabled[c] ? "" : "opacity-50"}`} />
      <span className={`w-28 shrink-0 font-semibold xl:w-36 ${enabled[c] ? "text-forest" : "text-cool-gray"}`}>{title}</span>
      <span className="min-w-0 flex-1 text-cool-gray [overflow-wrap:anywhere]">{detail}</span>
    </label>
  );

  return (
    <div>
      {/* Always in the page (live region); takes no room while empty. */}
      <p role="status" aria-live="polite" className="text-meta text-leaf [&:not(:empty)]:mb-3" data-testid="export-status">
        {status}
      </p>
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <Card className="space-y-4 p-5" data-testid="export-data">
          <div>
            <Eyebrow className="text-leaf">For daily use</Eyebrow>
            <h2 className="mt-2 text-row-title font-semibold text-forest">Data export</h2>
            <p className="mt-2 text-meta text-cool-gray">
              Accounts, Prospects and Deals with the same column names and order as today&apos;s Excel. Account Status is the computed status; prospect tags go in an extra last column &quot;Campaign / List&quot;.
            </p>
          </div>
          <fieldset className="space-y-2">
            <legend className="pb-2 text-meta font-semibold text-forest">What to export</legend>
            {option("all", "Everything", countsText(everything))}
            {option("filter", "Current filter", filterDetail)}
            {option("selected", "Selected rows", selectedDetail)}
          </fieldset>
          <div className="space-y-2">
            <p className="text-meta font-semibold text-forest">Sheets</p>
            <Row title="Accounts" detail={`${columns.accounts} columns, incl. Key phụ (đã gộp)`} />
            <Row title="Prospects" detail={`${columns.prospects} columns + Campaign / List`} />
            <Row title="Deals" detail={`${columns.deals} columns, read-only from HubSpot`} />
          </div>
          <Button tone="primary" aria-disabled={busy !== null || current === undefined} onClick={() => current !== undefined && run("data")} className="aria-disabled:cursor-not-allowed aria-disabled:opacity-60" data-testid="export-data-button">
            <Icon name="export" size={15} />
            {busy === "data" ? "Preparing the file…" : label}
          </Button>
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
            <Row wide={false} title="1. Rename" detail="GTM_Prospect_Database.xlsx" />
            <Row wide={false} title="2. Folder" detail="Put it in a folder with an empty Inbox/ folder" />
            <Row wide={false} title="3. Run" detail={<><code className="font-mono text-2xs">python3 tools/gtm_merge.py --root=&lt;folder&gt;</code> · rebuilds README, Lists, Dashboard</>} />
          </div>
          <div className="rounded-xl bg-amber-bg px-3.5 py-2.5 text-meta">
            <p className="font-semibold text-amber">Not in the file</p>
            <p className="mt-1 text-cool-gray">Timeline beyond History and Notes, research sources, prospect aliases, locked fields and app users.</p>
          </div>
          <Button aria-disabled={busy !== null} onClick={() => run("recovery")} className="aria-disabled:cursor-not-allowed aria-disabled:opacity-60" data-testid="export-recovery-button">
            {busy === "recovery" ? "Preparing the file…" : "Download recovery file"}
          </Button>
          <ErrorText error={error?.kind === "recovery" ? error.e : null} />
        </Card>
      </div>
    </div>
  );
}
