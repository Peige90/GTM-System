"use client";

// Import wizard (PLAN M5.6, Pen frame "Import Preview"): upload → map columns
// (with "ignore") → source label + campaign tag → preview (counts, research
// entries D15, skipped rows D14) → commit → summary. The preview is computed at
// a data_version; if anything is written before the commit, the commit stores a
// new summary and returns it instead of writing (P-3): the wizard shows the new
// numbers and asks again.
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { commitAction, discardAction, previewAction } from "@/server/actions/import";
import type { BatchDetail } from "@/server/queries/imports";
import type { ImportSummary } from "@/server/services/ingest";
import { formatInt } from "../ui/format";
import { Icon } from "../ui/icons";
import { Card, Notice } from "../ui/primitives";
import { Button, ErrorText, Field, inputClass, useWrite } from "../write/kit";

export const FIELD_LABEL: Record<string, string> = {
  company: "Company",
  website: "Website",
  company_linkedin: "LinkedIn (company)",
  country: "Country",
  city: "City",
  location: "Location",
  industry: "Industry",
  segment: "Segment",
  employees: "Employees",
  revenue: "Revenue",
  account_type: "Account type",
  business_line: "Business line",
  priority: "Priority / Tier",
  fit: "Fit score",
  signal: "Why now / Signal",
  angle: "Outreach angle",
  next: "Next action",
  full_name: "Full name",
  first_name: "First name",
  last_name: "Last name",
  title: "Title",
  email: "Email",
  phone: "Phone",
  linkedin: "LinkedIn",
  status: "Status",
  owner: "Owner / PIC",
  notes: "Notes",
  source: "Source",
  last_touch: "Last touch",
};

export const SKIP_REASON: Record<string, string> = {
  missing_company: "No company name",
  unknown_account: "The account in this row was not found",
  account_mismatch: "The person belongs to another account",
  missing_person: "No name, LinkedIn or email for a new person",
};

type Step = "map" | "source" | "preview" | "done";
const STEPS: [Step | "upload", string][] = [
  ["upload", "Upload"],
  ["map", "Map columns"],
  ["source", "Source & tag"],
  ["preview", "Preview"],
  ["done", "Done"],
];

function Stepper({ step }: { step: Step }) {
  const at = STEPS.findIndex(([s]) => s === step);
  return (
    <ol className="flex flex-wrap items-center gap-2 text-2xs font-semibold" data-testid="import-steps">
      {STEPS.map(([s, label], i) => (
        <li key={s} className="flex items-center gap-2">
          {i > 0 && <span className="h-px w-6 bg-line" aria-hidden />}
          <span aria-current={i === at ? "step" : undefined} className={`inline-flex items-center gap-1 rounded-full px-3 py-1 ${i < at ? "bg-mint text-leaf" : i === at ? "bg-forest text-white" : "bg-admin-bg text-cool-gray"}`}>
            {i < at ? <Icon name="check" size={12} /> : <span>{i + 1}</span>} {label}
          </span>
        </li>
      ))}
    </ol>
  );
}

function SummaryCards({ s }: { s: ImportSummary }) {
  const cards: [string, number, string, string, boolean][] = [
    ["New accounts", s.accountsNew, `+ ${formatInt(s.prospectsNew)} new prospects`, "new", false],
    ["Matched existing", s.accountsMatched, `${formatInt(s.prospectsMatched)} prospects matched`, "matched", false],
    ["Need review", s.reviewsNew, "similar records kept separate until you decide", "reviews", true],
    ["Research entries", s.researchNew, s.mode === "app-export" ? "none for an app export (D9)" : "timeline items; repeats are skipped", "research", false],
    ["Skipped rows", s.skippedRows.length, "see the list of skipped rows", "skipped", true],
  ];
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-5" data-testid="import-summary">
      {cards.map(([label, n, sub, id, warn]) => (
        <Card key={id} className="p-4" data-testid={`sum-${id}`}>
          <p className="text-2xs font-medium text-cool-gray">{label}</p>
          <p className={`mt-1 font-serif text-heading leading-none ${warn && n > 0 ? "text-amber" : "text-forest"}`}>{formatInt(n)}</p>
          <p className="mt-2 text-2xs text-cool-gray">{sub}</p>
        </Card>
      ))}
    </div>
  );
}

function SkippedList({ rows, done = false }: { rows: { row: number; reason: string }[]; done?: boolean }) {
  const n = rows.length;
  const heading = n ? `${formatInt(n)} row${n === 1 ? "" : "s"} ${done ? (n === 1 ? "was" : "were") : "will be"} skipped` : done ? "No row was skipped" : "No row is skipped";
  return (
    <Card className="p-5" data-testid="skipped-rows">
      <h2 className="font-sans text-ui font-semibold text-forest">{heading}</h2>
      <ul className="mt-2 max-h-80 divide-y divide-line overflow-y-auto text-meta">
        {rows.slice(0, 200).map((r) => (
          <li key={r.row} className="flex gap-4 py-2">
            {/* Row numbers count the file's data rows from 1 (the header row is not counted). */}
            <span className="w-16 shrink-0 font-semibold text-forest">Row {formatInt(r.row + 1)}</span>
            <span className="text-body">{SKIP_REASON[r.reason] ?? r.reason}</span>
          </li>
        ))}
      </ul>
      {rows.length > 200 && <p className="mt-2 text-2xs text-cool-gray">+ {formatInt(rows.length - 200)} more{done ? "" : ", listed on this batch's page after the commit"}.</p>}
    </Card>
  );
}

/** The mapping the preview used, read-only (Pen frame "Import Preview"). */
function MappingSummary({ batch, mapping }: { batch: BatchDetail; mapping: Record<string, string>[] }) {
  return (
    <Card className="p-5" data-testid="import-mapping-summary">
      <h2 className="font-sans text-ui font-semibold text-forest">Column mapping</h2>
      {batch.tables.map((t, ti) => (
        <table key={ti} className="mt-2 w-full text-meta">
          <thead>
            <tr className="text-left">
              <th className="eyebrow py-1.5 text-cool-gray">{batch.tables.length > 1 ? `Sheet ${t.sheet}` : "File column"}</th>
              <th className="eyebrow py-1.5 text-cool-gray">Maps to</th>
              <th className="eyebrow py-1.5 text-cool-gray">Example value</th>
            </tr>
          </thead>
          <tbody>
            {t.headers.map((h, col) => {
              const f = mapping[ti]?.[String(col)];
              return (
                <tr key={col} className="border-t border-line">
                  <td className="py-1.5 pr-3 text-forest">{h || "(no header)"}</td>
                  <td className={`py-1.5 pr-3 ${f && f !== "ignore" ? "font-semibold text-forest" : "text-cool-gray"}`}>→ {f === "ignore" ? "Ignore" : f ? (FIELD_LABEL[f] ?? f) : "Notes"}</td>
                  <td className="max-w-[220px] truncate py-1.5 text-body" title={t.examples[col] ?? undefined}>
                    {t.examples[col] ?? "—"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ))}
    </Card>
  );
}

export function ImportWizard({ batch, tags, fields }: { batch: BatchDetail; tags: { id: string; name: string }[]; fields: string[] }) {
  const router = useRouter();
  const committed = batch.status === "committed";
  const appExport = batch.mode === "app-export";
  const [step, setStep] = useState<Step>(committed ? "done" : batch.previewSummary ? "preview" : appExport ? "source" : "map");
  const [mapping, setMapping] = useState<Record<string, string>[]>(() => batch.tables.map((t) => Object.fromEntries(t.mapping.map(([c, f]) => [String(c), f]))));
  const [source, setSource] = useState(batch.sourceLabel ?? "");
  const [tagId, setTagId] = useState(batch.tagId ?? "");
  const [summary, setSummary] = useState<ImportSummary | null>(batch.previewSummary);
  // Data written since the stored preview (page load): refresh the preview before a commit is offered.
  const [outdated, setOutdated] = useState(!committed && batch.previewDataVersion !== null && batch.previewDataVersion !== batch.currentDataVersion);
  // The commit itself found a newer state and returned the new summary (P-3): confirm again.
  const [stale, setStale] = useState(false);
  const notice = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (stale || outdated) notice.current?.scrollIntoView({ block: "center" });
  }, [stale, outdated]);
  const [result, setResult] = useState<{ researchCreated: number; researchSourcesAdded: number } | null>(null);
  const w = useWrite();

  const optsNow = () => ({
    // A column left on "Add to Notes" has no entry: the engine appends it to Notes like PY.
    mapping: appExport ? undefined : batch.tables.map((t, i) => t.headers.flatMap((_, col) => (mapping[i]![String(col)] ? [[col, mapping[i]![String(col)]!] as [number, string]] : []))),
    sourceLabel: source.trim() || undefined,
    tagId: tagId || null,
  });
  const runPreview = () =>
    w.run(() => previewAction(batch.id, optsNow()), (s) => {
      setSummary(s);
      setStale(false);
      setOutdated(false);
      setStep("preview");
    }, { refresh: false });
  const runCommit = () =>
    w.run(() => commitAction(batch.id, summary?.previewId), (r) => {
      if (r.kind === "stale") {
        setSummary(r.summary);
        setStale(true);
        return;
      }
      setSummary(r.summary);
      setResult({ researchCreated: r.researchCreated, researchSourcesAdded: r.researchSourcesAdded });
      setStep("done");
      router.refresh();
    }, { refresh: false });

  const runDiscard = () => w.run(() => discardAction(batch.id), () => router.push("/import"), { refresh: false });

  const rowsToWrite = summary ? summary.rows - summary.skippedRows.length : 0;
  // A field chosen for two columns of one sheet (the preview would refuse it): said before Next.
  const duplicates = [...new Set(mapping.flatMap((m) => Object.values(m).filter((f, i, all) => f && f !== "ignore" && all.indexOf(f) !== i)))];

  return (
    <div className="space-y-5" data-testid="import-wizard" data-step={step}>
      <Stepper step={step} />
      {batch.status === "failed" && step !== "done" && (
        <Notice tone="danger" title="The last commit of this import failed. Nothing was written.">
          Error code {batch.errorCode ?? "unknown"}. You can preview and commit again for 24 hours after the upload.
        </Notice>
      )}

      {step === "map" && (
        <Card className="p-5" data-testid="import-map">
          <h2 className="font-sans text-ui font-semibold text-forest">Column mapping</h2>
          <p className="mt-1 text-2xs text-cool-gray">Suggested from the column names. A column on “Add to Notes” is appended to Notes as “column: value”, as in the Excel workflow; “Ignore” leaves it out completely.</p>
          {batch.tables.map((t, ti) => (
            <div key={ti} className="mt-4">
              {batch.tables.length > 1 && <p className="eyebrow text-cool-gray">Sheet {t.sheet}</p>}
              <table className="mt-2 w-full text-meta">
                <thead>
                  <tr className="text-left">
                    <th className="eyebrow py-2 text-cool-gray">File column</th>
                    <th className="eyebrow py-2 text-cool-gray">Maps to</th>
                    <th className="eyebrow py-2 text-cool-gray">Example value</th>
                  </tr>
                </thead>
                <tbody>
                  {t.headers.map((h, col) => (
                    <tr key={col} className="border-t border-line">
                      <td className="py-2 pr-3 text-forest">{h || <span className="text-cool-gray">(no header)</span>}</td>
                      <td className="py-2 pr-3">
                        <select
                          aria-label={`Field for column ${h || col + 1}`}
                          value={mapping[ti]![String(col)] ?? ""}
                          onChange={(e) => setMapping((m) => m.map((x, i) => (i === ti ? { ...x, [String(col)]: e.target.value } : x)))}
                          className={`${inputClass} max-w-56 py-1`}
                        >
                          <option value="">Add to Notes</option>
                          <option value="ignore">Ignore</option>
                          {fields.map((f) => (
                            <option key={f} value={f}>
                              {FIELD_LABEL[f] ?? f}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="max-w-[260px] truncate py-2 text-body" title={t.examples[col] ?? undefined}>
                        {t.examples[col] ?? <span className="text-cool-gray">—</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
          <div className="mt-4 flex flex-wrap items-center justify-end gap-3">
            {duplicates.length > 0 && (
              <p role="alert" className="text-2xs font-medium text-danger" data-testid="import-duplicate-fields">
                Mapped twice: {duplicates.map((f) => FIELD_LABEL[f] ?? f).join(", ")}. Map each field from one column only.
              </p>
            )}
            {!mapping.some((m) => Object.values(m).includes("company")) && (
              <p role="alert" className="text-2xs font-medium text-amber" data-testid="import-no-company">
                No column maps to Company: every row would be skipped.
              </p>
            )}
            <Button tone="primary" onClick={() => setStep("source")} disabled={duplicates.length > 0} data-testid="import-next-source">
              Next: source &amp; tag
            </Button>
          </div>
        </Card>
      )}

      {step === "source" && (
        <Card className="space-y-4 p-5" data-testid="import-source">
          {appExport && (
            <Notice tone="mint" title="This file is an app export.">
              Its columns map one to one onto the same fields, matched by Account key and Prospect key. The Deals sheet is skipped and no research entry is made (D9).
            </Notice>
          )}
          <div className="grid gap-4 md:grid-cols-2">
            <Field label="Source label" hint="Shown on every timeline entry this import writes.">
              <input value={source} onChange={(e) => setSource(e.target.value)} maxLength={200} className={inputClass} data-testid="import-source-label" />
            </Field>
            <Field label="Campaign tag (optional)" hint="Put on every row's account, and on its person when the row has one.">
              <select value={tagId} onChange={(e) => setTagId(e.target.value)} className={inputClass} data-testid="import-tag">
                <option value="">No tag</option>
                {tags.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <ErrorText error={w.error} />
          <div className="flex justify-end gap-2">
            {!appExport && <Button onClick={() => setStep("map")}>Back to mapping</Button>}
            <Button tone="primary" onClick={runPreview} disabled={w.pending} data-testid="import-preview">
              {w.pending ? "Computing the preview…" : "Preview"}
            </Button>
          </div>
        </Card>
      )}

      {step === "preview" && summary && (
        <>
          {outdated && (
            <div ref={notice} role="alert" data-testid="import-outdated">
              <Notice title="Data changed since this preview.">
                Something was written after this preview was computed. Refresh the preview to see the numbers on the current data before committing.
                <div className="mt-2">
                  <Button tone="primary" size="sm" onClick={runPreview} disabled={w.pending} data-testid="import-refresh">
                    {w.pending ? "Refreshing…" : "Refresh preview"}
                  </Button>
                </div>
              </Notice>
            </div>
          )}
          {stale && (
            <div ref={notice} role="alert" data-testid="import-stale">
              <Notice title="Something was written since this preview.">The numbers below were computed again on the current data. Check them and commit again.</Notice>
            </div>
          )}
          <SummaryCards s={summary} />
          <div className="grid gap-5 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
            <Card className="p-5">
              <h2 className="font-sans text-ui font-semibold text-forest">
                {formatInt(summary.rows)} rows read · source “{source || batch.sourceLabel}”{tagId ? ` · tag ${tags.find((t) => t.id === tagId)?.name ?? ""}` : ""}
              </h2>
              <ul className="mt-3 space-y-1 text-meta text-body">
                <li>{formatInt(summary.accountUpdates)} existing accounts and {formatInt(summary.prospectUpdates)} prospects get new values.</li>
                <li>{formatInt(summary.conflicts)} values differ from a locked or kept value: they are recorded as conflicts, not written.</li>
                <li>{formatInt(summary.mergedAccounts + summary.mergedProspects)} records merge automatically because they share a key.</li>
              </ul>
            </Card>
            <SkippedList rows={summary.skippedRows} />
          </div>
          {!appExport && <MappingSummary batch={batch} mapping={mapping} />}
          <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
            <p className="flex items-center gap-2 text-meta text-body">
              <Icon name="lock" size={16} className="text-leaf" /> All or nothing: if any row fails, nothing is written. Locked fields stay as you set them.
            </p>
            <div className="flex gap-2">
              <Button onClick={runDiscard} disabled={w.pending} data-testid="import-discard">
                Discard
              </Button>
              <Button onClick={() => setStep(appExport ? "source" : "map")} disabled={w.pending}>
                {appExport ? "Back to source" : "Back to mapping"}
              </Button>
              <Button tone="primary" onClick={runCommit} disabled={w.pending || outdated} data-testid="import-commit">
                <Icon name="check" size={15} /> {w.pending ? "Committing…" : stale ? `Commit again, ${formatInt(rowsToWrite)} rows` : `Commit ${formatInt(rowsToWrite)} rows`}
              </Button>
            </div>
          </Card>
          <ErrorText error={w.error} />
        </>
      )}

      {step === "done" && (
        <>
          <Notice tone="mint" title="Import committed.">
            {result
              ? `${formatInt(result.researchCreated)} research entries created, ${formatInt(result.researchSourcesAdded)} new sources on existing entries.`
              : "These are the numbers written by the commit."}
          </Notice>
          {summary ? <SummaryCards s={summary} /> : null}
          <SkippedList rows={summary?.skippedRows ?? batch.skippedRows} done />
        </>
      )}
    </div>
  );
}
