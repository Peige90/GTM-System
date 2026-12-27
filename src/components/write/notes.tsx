"use client";

// Notes and research entries (PLAN M5.5, SPEC §3.4): admins add a note or a
// research entry (markdown, rendered sanitised), and edit or delete the entries
// a person wrote by hand. Imported research, automatic events and AI entries
// stay read-only (services/notes refuses them too).
import { useState } from "react";
import { createEntryAction, deleteEntryAction, updateEntryAction } from "@/server/actions/notes";
import { Icon } from "../ui/icons";
import { Button, Dialog, ErrorText, Field, inputClass, useWrite } from "./kit";

type Draft = { kind: "note" | "research"; title: string; body: string; link: string };

function EntryForm({ draft, setDraft, showKind }: { draft: Draft; setDraft: (d: Draft) => void; showKind: boolean }) {
  return (
    <>
      {showKind && (
        <div className="flex gap-2" role="radiogroup" aria-label="Kind">
          {(["note", "research"] as const).map((k) => (
            <label key={k} className={`cursor-pointer rounded-lg border px-3 py-1 text-meta font-medium ${draft.kind === k ? "border-neon bg-mint text-leaf" : "border-line text-cool-gray"}`}>
              <input type="radio" name="kind" value={k} checked={draft.kind === k} onChange={() => setDraft({ ...draft, kind: k })} className="sr-only" />
              {k === "note" ? "Note" : "Research"}
            </label>
          ))}
        </div>
      )}
      <Field label="Title (optional)">
        <input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} maxLength={300} className={inputClass} />
      </Field>
      <Field label="Text" hint="Markdown: **bold**, lists, links.">
        <textarea value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} rows={6} className={inputClass} aria-label="Text" />
      </Field>
      <Field label="Source link (optional)" hint="http(s) only.">
        <input value={draft.link} onChange={(e) => setDraft({ ...draft, link: e.target.value })} type="url" placeholder="https://" className={inputClass} />
      </Field>
    </>
  );
}

/** "Add note" on an account (or on the selected prospect). */
export function AddEntryButton({ accountId, prospectId = null, label = "Add note" }: { accountId: string; prospectId?: string | null; label?: string }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Draft>({ kind: "note", title: "", body: "", link: "" });
  const w = useWrite();
  const save = () =>
    w.run(
      () => createEntryAction({ kind: draft.kind, accountId, prospectId, title: draft.title.trim() || null, body: draft.body, link: draft.link.trim() || null }),
      () => {
        setOpen(false);
        setDraft({ kind: "note", title: "", body: "", link: "" });
      },
    );
  return (
    <>
      <Button onClick={() => setOpen(true)} data-testid={prospectId ? "add-prospect-note" : "add-note"}>
        <Icon name="note" size={15} /> {label}
      </Button>
      {open && (
        <Dialog title={prospectId ? "Add a note to this person" : "Add a note"} eyebrow="Timeline" onClose={() => setOpen(false)} testId="entry-dialog">
          <EntryForm draft={draft} setDraft={setDraft} showKind />
          <ErrorText error={w.error} />
          <div className="flex justify-end gap-2">
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button tone="primary" onClick={save} disabled={w.pending || !draft.body.trim()} data-testid="entry-save">
              Save
            </Button>
          </div>
        </Dialog>
      )}
    </>
  );
}

/** Edit · Delete under a person's own note or research entry. */
export function EntryControls({ id, kind, title, body, link }: { id: string; kind: "note" | "research"; title: string | null; body: string; link: string | null }) {
  const [mode, setMode] = useState<"edit" | "delete" | null>(null);
  const [draft, setDraft] = useState<Draft>({ kind, title: title ?? "", body, link: link ?? "" });
  const w = useWrite();
  return (
    <span className="ml-1 inline-flex gap-2">
      <button type="button" className="font-medium text-leaf hover:underline" onClick={() => setMode("edit")} data-testid="entry-edit">
        Edit
      </button>
      <button type="button" className="font-medium text-danger hover:underline" onClick={() => setMode("delete")} data-testid="entry-delete">
        Delete
      </button>
      {mode === "edit" && (
        <Dialog title={kind === "note" ? "Edit note" : "Edit research"} eyebrow="Timeline" onClose={() => setMode(null)} testId="entry-dialog">
          <EntryForm draft={draft} setDraft={setDraft} showKind={false} />
          <ErrorText error={w.error} />
          <div className="flex justify-end gap-2">
            <Button onClick={() => setMode(null)}>Cancel</Button>
            <Button
              tone="primary"
              disabled={w.pending || !draft.body.trim()}
              data-testid="entry-save"
              onClick={() => w.run(() => updateEntryAction(id, { title: draft.title.trim() || null, body: draft.body, link: draft.link.trim() || null }), () => setMode(null))}
            >
              Save
            </Button>
          </div>
        </Dialog>
      )}
      {mode === "delete" && (
        <Dialog title={kind === "note" ? "Delete this note?" : "Delete this research entry?"} onClose={() => setMode(null)} testId="entry-delete-dialog">
          <p>It disappears from the timeline. The timeline keeps a line saying an entry was deleted, without its text.</p>
          <ErrorText error={w.error} />
          <div className="flex justify-end gap-2">
            <Button onClick={() => setMode(null)}>Keep it</Button>
            <Button tone="danger" disabled={w.pending} data-testid="entry-delete-confirm" onClick={() => w.run(() => deleteEntryAction(id), () => setMode(null))}>
              Delete
            </Button>
          </div>
        </Dialog>
      )}
    </span>
  );
}
