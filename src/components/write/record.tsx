"use client";

// Record edits on the detail page (PLAN M5.5, D13, §3.4 locked fields): inline
// fields, the lock with its Unlock button, status / outcome / next action, and
// the two-step merge dialog when an edit gives the record another one's key.
// Step 1 writes nothing and returns the collision; step 2 sends the same patch
// with the collision's data_version; STALE re-runs step 1 and shows the new state.
import { usePathname, useRouter } from "next/navigation";
import { useRef, useState, type ReactNode } from "react";
import {
  setNextActionAction as accountNextAction,
  setOutcomeAction as accountOutcome,
  setStatusAction as accountStatus,
  unlockFieldAction as accountUnlock,
  updateFieldsAction as accountUpdate,
} from "@/server/actions/accounts";
import {
  setNextActionAction as prospectNextAction,
  setOutcomeAction as prospectOutcome,
  setStatusAction as prospectStatus,
  unlockFieldAction as prospectUnlock,
  updateFieldsAction as prospectUpdate,
} from "@/server/actions/prospects";
import type { CollisionView } from "@/server/queries/detail";
import { OUTCOMES, STATUSES } from "@/domain/vocab";
import { formatDay } from "../ui/format";
import { Icon } from "../ui/icons";
import { StatusChip } from "../ui/primitives";
import { Button, Dialog, EditIcon, ErrorText, inputClass, useDismiss, useFocusOnClose, useWrite } from "./kit";

export type Entity = "account" | "prospect";

const ACTIONS = {
  account: { update: accountUpdate, status: accountStatus, outcome: accountOutcome, next: accountNextAction, unlock: accountUnlock },
  prospect: { update: prospectUpdate, status: prospectStatus, outcome: prospectOutcome, next: prospectNextAction, unlock: prospectUnlock },
} as const;

type UpdateData = { kind: "updated"; dataVersion: number; mergedInto: string | null } | CollisionView;

/** What the merge dialog says moves with the record being edited (D13 step 2). */
export type MergeInfo = { label: string; prospects?: number; tags: number };

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** The lock mark of a field set by hand; admins get an Unlock button next to it. */
export function LockMark({ entity, id, field, locked, canEdit, label }: { entity: Entity; id: string; field: string; locked: boolean; canEdit: boolean; label: string }) {
  const w = useWrite();
  if (!locked) return null;
  return (
    <span className="inline-flex items-center gap-1">
      <span className="text-amber" title="Set by hand: imports won't overwrite it" data-testid={`lock-${field}`}>
        <Icon name="lock" size={12} />
      </span>
      {canEdit && (
        <button
          type="button"
          disabled={w.pending}
          onClick={() => w.run(() => ACTIONS[entity].unlock(id, field))}
          className="text-2xs font-semibold normal-case tracking-normal text-leaf hover:underline"
          aria-label={`Unlock ${label}`}
        >
          Unlock
        </button>
      )}
      <ErrorText error={w.error} />
    </span>
  );
}

/** D13 step 2: confirm the merge the edit implies, or cancel (nothing was written). */
function MergeDialog({
  entity,
  id,
  patch,
  fieldLabel,
  info,
  collision,
  onClose,
  onDone,
}: {
  entity: Entity;
  id: string;
  patch: Record<string, string | null>;
  fieldLabel: string;
  info: MergeInfo;
  collision: CollisionView;
  onClose: () => void;
  onDone: (d: UpdateData) => void;
}) {
  const [c, setC] = useState(collision);
  const [note, setNote] = useState<string | null>(null);
  const w = useWrite();
  const confirm = () =>
    w.run(
      () => ACTIONS[entity].update(id, patch, { confirmMergeWith: c.record?.id, confirmProspectMerges: c.prospects.map((p) => p.id), expectedDataVersion: c.dataVersion }),
      (d) => onDone(d as UpdateData),
      {
        refresh: false,
        onError: (e) => {
          if (e.code !== "STALE") return false;
          // Something was written since step 1: run step 1 again and show what the edit would do now.
          w.run(() => ACTIONS[entity].update(id, patch), (d) => {
            const next = d as UpdateData;
            if (next.kind === "key_collision") {
              setC(next);
              setNote("The data changed since this was proposed. Check the merge again.");
            } else onDone(next);
          }, { refresh: false });
          return true;
        },
      },
    );
  const target = c.record?.label;
  // Only what it has: "Its 2 prospects, 1 tag and its timeline …"; zero counts are left out.
  const parts = [...(entity === "account" && info.prospects ? [plural(info.prospects, "prospect")] : []), ...(info.tags ? [plural(info.tags, "tag")] : []), "its timeline"];
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
  const moves =
    entity === "account"
      ? `${list[0]!.toUpperCase()}${list.slice(1)} move${parts.length === 1 ? "s" : ""} to ${target}, and its key becomes an alias of ${target}.`
      : `${list[0]!.toUpperCase()}${list.slice(1)} move${parts.length === 1 ? "s" : ""} to ${target}; its LinkedIn and email become aliases of ${target}.`;
  return (
    <Dialog title={target ? `Merge into ${target}?` : "Merge prospects?"} eyebrow="Same key as another record" onClose={onClose} testId="merge-dialog" returnFocus={() => document.querySelector<HTMLElement>(`[data-testid="field-${Object.keys(patch)[0]}"] button[aria-label^="Edit"]`)}>
      {target ? (
        <>
          <p className="font-medium text-forest">
            {info.label} will be merged into {target} and cannot be separated again.
          </p>
          <p>{moves}</p>
          <p>
            {target} keeps its own values; fields it has empty take the values of {info.label}. The {fieldLabel} you typed is saved on {target} and locked.
          </p>
        </>
      ) : (
        <p className="font-medium text-forest">With this change some prospects of {info.label} get the same key. Saving merges each pair below; a merged prospect cannot be separated again.</p>
      )}
      {c.prospects.length > 0 && (
        <div>
          <p className="eyebrow text-cool-gray">Prospects merged by this change · removed → kept</p>
          <ul className="mt-1 space-y-1" data-testid="merge-prospects">
            {c.prospects.map((p) => (
              <li key={p.id} className="rounded-lg bg-admin-bg px-3 py-1.5">
                <span className="text-cool-gray line-through decoration-cool-gray/50">{p.label}</span> <span className="text-cool-gray">→</span> <span className="font-medium text-forest">{p.withLabel}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {note && (
        <p role="alert" className="rounded-lg bg-amber-bg px-3 py-2 text-amber">
          {note}
        </p>
      )}
      <ErrorText error={w.error} />
      <div className="flex justify-end gap-2 pt-2">
        <Button onClick={onClose} disabled={w.pending}>
          Cancel, change nothing
        </Button>
        <Button tone="primary" onClick={confirm} disabled={w.pending} data-testid="merge-confirm">
          <Icon name="merge" size={14} /> Merge and save
        </Button>
      </div>
    </Dialog>
  );
}

/** After a save: a merged account lives on under the record kept. */
function useAfterUpdate(entity: Entity) {
  const router = useRouter();
  const path = usePathname();
  return (d: UpdateData) => {
    if (d.kind === "updated" && d.mergedInto && entity === "account") router.push(`/accounts/${d.mergedInto}`);
    else if (d.kind === "updated" && d.mergedInto) router.push(`${path}?prospect=${d.mergedInto}`);
    else router.refresh();
  };
}

/** One editable field: shows the value; admins edit it in place (Enter saves, Escape cancels). */
export function InlineField({
  entity,
  id,
  field,
  label,
  value,
  locked,
  canEdit,
  kind = "text",
  options,
  display,
  className = "",
  testId,
  merge,
}: {
  entity: Entity;
  id: string;
  field: string;
  label: string;
  value: string | null;
  locked: boolean;
  canEdit: boolean;
  kind?: "text" | "date" | "long";
  options?: readonly string[];
  display?: ReactNode;
  className?: string;
  testId?: string;
  /** The record being edited, for the merge dialog (its label, prospect and tag counts). */
  merge?: MergeInfo;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value ?? "");
  const [collision, setCollision] = useState<{ patch: Record<string, string | null>; c: CollisionView } | null>(null);
  const w = useWrite();
  const editButton = useFocusOnClose<HTMLButtonElement>(editing);
  const after = useAfterUpdate(entity);
  const save = () => {
    const v = draft.trim() || null;
    if (v === (value ?? null)) return setEditing(false);
    const patch = { [field]: v };
    w.run(() => ACTIONS[entity].update(id, patch), (d) => {
      const out = d as UpdateData;
      if (out.kind === "key_collision") setCollision({ patch, c: out });
      else {
        setEditing(false);
        after(out);
      }
    }, { refresh: false });
  };
  const cancel = () => {
    setEditing(false);
    setDraft(value ?? "");
  };
  const keys = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      cancel();
    }
  };
  const shown = display ?? (value ? (kind === "date" ? formatDay(value) : value) : <span className="text-cool-gray">—</span>);
  return (
    <div className={className} data-testid={testId ?? `field-${field}`}>
      <dt className="eyebrow flex items-center gap-1 text-cool-gray">
        {label}
        <LockMark entity={entity} id={id} field={field} locked={locked} canEdit={canEdit} label={label} />
      </dt>
      <dd className="mt-1 text-forest">
        {editing ? (
          <div className="space-y-1">
            {options ? (
              <select value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={keys} className={inputClass} aria-label={label} autoFocus>
                <option value="">(empty)</option>
                {options.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </select>
            ) : kind === "long" ? (
              <textarea value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={keys} rows={4} className={inputClass} aria-label={label} autoFocus />
            ) : (
              <input
                type={kind === "date" ? "date" : "text"}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") save();
                  else keys(e);
                }}
                className={inputClass}
                aria-label={label}
                autoFocus
              />
            )}
            <div className="flex items-center gap-2">
              <Button size="sm" tone="primary" onClick={save} disabled={w.pending}>
                Save
              </Button>
              <Button size="sm" tone="ghost" onClick={cancel}>
                Cancel
              </Button>
            </div>
            <ErrorText error={w.error} />
          </div>
        ) : (
          <span className="group inline-flex max-w-full items-start gap-1">
            <span className="min-w-0 break-words">{shown}</span>
            {canEdit && <EditIcon ref={editButton} label={`Edit ${label}`} onClick={() => (setDraft(value ?? ""), setEditing(true))} />}
          </span>
        )}
      </dd>
      {collision && (
        <MergeDialog
          entity={entity}
          id={id}
          patch={collision.patch}
          fieldLabel={label}
          info={merge ?? { label: value ?? "This record", tags: 0 }}
          collision={collision.c}
          onClose={() => {
            // Nothing was written: the field shows its stored value again.
            setCollision(null);
            setEditing(false);
            setDraft(value ?? "");
          }}
          onDone={(d) => {
            setCollision(null);
            setEditing(false);
            after(d);
          }}
        />
      )}
    </div>
  );
}

/**
 * Status chip; admins pick another status (locks it, Last touch = today, SPEC §4.1).
 * `current` is the value the menu changes when the chip shows another (an
 * account's chip shows the rolled-up status, the menu sets its own status).
 */
export function StatusMenu({ entity, id, status, current = status, canEdit, label = "Status" }: { entity: Entity; id: string; status: string; current?: string; canEdit: boolean; label?: string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  const w = useWrite();
  const toggle = useFocusOnClose<HTMLButtonElement>(open);
  useDismiss(open, box, () => setOpen(false));
  if (!canEdit) return <StatusChip status={status} />;
  return (
    <span ref={box} className="relative inline-flex flex-col">
      <button ref={toggle} type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-label={`${label}: ${status}. Change`} className="inline-flex items-center gap-1" data-testid={`${entity}-status-button`}>
        <StatusChip status={status} />
        <Icon name="chevron" size={14} className="text-cool-gray" />
      </button>
      {open && (
        <ul role="menu" className="absolute left-0 top-full z-30 mt-1 w-44 rounded-xl border border-line bg-white p-1 shadow-[0_8px_24px_rgba(0,30,43,0.12)]">
          {STATUSES.map((s) => (
            <li key={s}>
              <button
                type="button"
                role="menuitem"
                disabled={w.pending}
                onClick={() => w.run(() => ACTIONS[entity].status(id, s), () => setOpen(false))}
                className={`flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-meta hover:bg-admin-bg ${s === current ? "font-semibold text-forest" : "text-body"}`}
              >
                {s} {s === current && <Icon name="check" size={14} />}
              </button>
            </li>
          ))}
        </ul>
      )}
      <ErrorText error={w.error} />
    </span>
  );
}

/** Outcome: a select for admins (locks it, D3). */
export function OutcomeField({ entity, id, outcome, locked, canEdit, display }: { entity: Entity; id: string; outcome: string | null; locked: boolean; canEdit: boolean; display: ReactNode }) {
  const w = useWrite();
  return (
    <div data-testid="field-outcome">
      <dt className="eyebrow flex items-center gap-1 text-cool-gray">
        Outcome <LockMark entity={entity} id={id} field="outcome" locked={locked} canEdit={canEdit} label="Outcome" />
      </dt>
      <dd className="mt-1 text-forest">
        {canEdit ? (
          <select
            value={outcome ?? ""}
            disabled={w.pending}
            onChange={(e) => w.run(() => ACTIONS[entity].outcome(id, e.target.value || null))}
            aria-label="Outcome"
            className="rounded-lg border border-transparent bg-transparent py-0.5 pr-6 text-meta text-forest hover:border-line focus:border-leaf-soft"
          >
            <option value="">—</option>
            {OUTCOMES.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
        ) : (
          display
        )}
        <ErrorText error={w.error} />
      </dd>
    </div>
  );
}

/** Next action and its due date, set together (both locked). */
export function NextActionField({ entity, id, text, due, locked, canEdit, today, className = "" }: { entity: Entity; id: string; text: string | null; due: string | null; locked: boolean; canEdit: boolean; today: string; className?: string }) {
  const [editing, setEditing] = useState(false);
  const [t, setT] = useState(text ?? "");
  const [d, setD] = useState(due ?? "");
  const w = useWrite();
  const editButton = useFocusOnClose<HTMLButtonElement>(editing);
  const overdue = due !== null && due <= today;
  return (
    <div data-testid="field-next-action" className={className} onKeyDown={(e) => editing && e.key === "Escape" && setEditing(false)}>
      <dt className="eyebrow flex items-center gap-1 text-cool-gray">
        Next action <LockMark entity={entity} id={id} field="next_action" locked={locked} canEdit={canEdit} label="Next action" />
      </dt>
      <dd className="mt-1 text-forest">
        {editing ? (
          <div className="space-y-1">
            <input value={t} onChange={(e) => setT(e.target.value)} className={inputClass} aria-label="Next action" placeholder="What to do next" autoFocus />
            <input type="date" value={d} onChange={(e) => setD(e.target.value)} className={inputClass} aria-label="Due date" />
            <div className="flex gap-2">
              <Button size="sm" tone="primary" disabled={w.pending} onClick={() => w.run(() => ACTIONS[entity].next(id, { text: t.trim() || null, due: d || null }), () => setEditing(false))}>
                Save
              </Button>
              <Button size="sm" tone="ghost" onClick={() => setEditing(false)}>
                Cancel
              </Button>
            </div>
            <ErrorText error={w.error} />
          </div>
        ) : (
          <span className="inline-flex items-start gap-1">
            <span className={overdue && text ? "rounded-lg border border-neon px-2 py-0.5 text-amber" : ""}>
              {text ? `${text}${due ? ` · ${due === today ? "today" : formatDay(due)}` : ""}` : <span className="text-cool-gray">—</span>}
            </span>
            {canEdit && <EditIcon ref={editButton} label="Edit next action" onClick={() => (setT(text ?? ""), setD(due ?? ""), setEditing(true))} />}
          </span>
        )}
      </dd>
    </div>
  );
}
