"use client";

// Goals (PLAN M5.9, AC-23), admin: click a target or an actual to change it;
// an empty actual removes the admin's override (the counted value applies
// again). Mark as final turns the year's draft goals final. goal_audit keeps
// every change.
import { useRef, useState, type ReactNode } from "react";
import { Icon } from "../ui/icons";
import { markFinalAction, setActualAction, setTargetAction } from "@/server/actions/goals";
import { Button, Confirm, ErrorText, useWrite } from "../write/kit";

type Key = { period: string; metric: "calls" | "qualified_leads" | "revenue" | "pipeline" };

export function GoalValue({ goal, field, value, display, label }: { goal: Key; field: "target" | "actual"; value: number | null; display: ReactNode; label: string }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value === null ? "" : String(value));
  // Escape cancels: the blur that follows must not save.
  const cancelled = useRef(false);
  const w = useWrite();
  const save = () => {
    if (cancelled.current) return;
    const t = draft.trim().replace(/[, ]/g, "");
    const n = t === "" ? null : Number(t);
    // Unchanged (or an empty target): nothing to write.
    if (n === value || (field === "target" && n === null)) return setEditing(false);
    if (n !== null && (!Number.isFinite(n) || n < 0)) return w.setError({ message: "Enter a number of 0 or more." });
    w.run(() => (field === "target" ? setTargetAction(goal, n) : setActualAction(goal, n)), () => setEditing(false));
  };
  if (!editing) {
    return (
      <button
        type="button"
        onClick={() => {
          cancelled.current = false;
          setDraft(value === null ? "" : String(value));
          setEditing(true);
        }}
        className="group inline-flex items-center gap-1 rounded-md px-1 tabular-nums hover:bg-mint"
        aria-label={`Edit ${label}`}
        data-testid={`goal-${goal.metric}-${field}-${goal.period}`}
      >
        <span>{display}</span>
        <Icon name="edit" size={11} className="text-cool-gray opacity-40 group-hover:opacity-100" />
      </button>
    );
  }
  return (
    <span className="inline-flex flex-col items-end gap-1">
      <input
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") save();
          if (e.key === "Escape") {
            cancelled.current = true;
            setEditing(false);
          }
        }}
        onBlur={() => !w.pending && save()}
        inputMode="decimal"
        className="w-24 rounded-lg border border-leaf-soft px-2 py-0.5 text-right text-meta outline-none ring-2 ring-mint-line"
        aria-label={label}
        autoFocus
      />
      <ErrorText error={w.error} />
    </span>
  );
}

export function MarkFinal({ keys, year }: { keys: Key[]; year: string }) {
  const [ask, setAsk] = useState(false);
  const w = useWrite();
  if (!keys.length) return null;
  return (
    <span className="inline-flex flex-col items-end gap-1">
      <Button tone="primary" disabled={w.pending} onClick={() => setAsk(true)} data-testid="goals-final">
        Mark as final
      </Button>
      <ErrorText error={w.error} />
      {ask && (
        <Confirm title={`Mark the ${year} goals as final?`} confirmLabel="Mark as final" pending={w.pending} error={w.error} onCancel={() => setAsk(false)} onConfirm={() => w.run(() => markFinalAction(keys), () => setAsk(false))}>
          <p>
            {keys.length} draft goal{keys.length === 1 ? "" : "s"} of {year} become final: the dashboard stops calling them draft. You can still change a target later; every change stays in the edit history.
          </p>
        </Confirm>
      )}
    </span>
  );
}
