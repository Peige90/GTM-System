"use client";

// Goals (PLAN M5.9, AC-23), admin: click a target or an actual to change it;
// an empty actual removes the admin's override (the counted value applies
// again). Mark as final turns the year's draft goals final. goal_audit keeps
// every change.
import { useState, type ReactNode } from "react";
import { markFinalAction, setActualAction, setTargetAction } from "@/server/actions/goals";
import { Button, ErrorText, useWrite } from "../write/kit";

type Key = { period: string; metric: "calls" | "qualified_leads" | "revenue" | "pipeline" };

export function GoalValue({ goal, field, value, display, label }: { goal: Key; field: "target" | "actual"; value: number | null; display: ReactNode; label: string }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value === null ? "" : String(value));
  const w = useWrite();
  const save = () => {
    const t = draft.trim().replace(/[, ]/g, "");
    if (field === "target" && t === "") return setEditing(false);
    const n = t === "" ? null : Number(t);
    if (n !== null && (!Number.isFinite(n) || n < 0)) return w.setError({ message: "Enter a number of 0 or more." });
    w.run(() => (field === "target" ? setTargetAction(goal, n) : setActualAction(goal, n)), () => setEditing(false));
  };
  if (!editing) {
    return (
      <button type="button" onClick={() => (setDraft(value === null ? "" : String(value)), setEditing(true))} className="rounded-md px-1 tabular-nums hover:bg-mint hover:underline" aria-label={`Edit ${label}`} data-testid={`goal-${goal.metric}-${field}-${goal.period}`}>
        {display}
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
          if (e.key === "Escape") setEditing(false);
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

export function MarkFinal({ keys }: { keys: Key[] }) {
  const w = useWrite();
  if (!keys.length) return null;
  return (
    <span className="inline-flex flex-col items-end gap-1">
      <Button tone="primary" disabled={w.pending} onClick={() => w.run(() => markFinalAction(keys))} data-testid="goals-final">
        Mark as final
      </Button>
      <ErrorText error={w.error} />
    </span>
  );
}
