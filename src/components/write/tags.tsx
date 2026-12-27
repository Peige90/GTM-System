"use client";

// Tag editing (PLAN M5.4 bulk tag, M5.5): a picker of existing tags with a
// "create" entry for a new name; used on the detail page (one record) and in
// the list's selection bar (many records). One event per record that changed.
import { useState } from "react";
import { addTagAction, bulkTagAction, removeTagAction } from "@/server/actions/tags";
import { Icon } from "../ui/icons";
import { TagChip } from "../ui/primitives";
import { Button, ErrorText, inputClass, useWrite } from "./kit";

export type TagOption = { id: string; name: string };

/** Search existing tags; Enter on a new name offers to create it (adding only). */
function TagPicker({ tags, onPick, allowNew, onClose, label }: { tags: TagOption[]; onPick: (t: { id: string } | { name: string }) => void; allowNew: boolean; onClose: () => void; label: string }) {
  const [needle, setNeedle] = useState("");
  const n = needle.trim().toLowerCase();
  const shown = tags.filter((t) => t.name.toLowerCase().includes(n)).slice(0, 30);
  const exact = tags.some((t) => t.name.toLowerCase() === n);
  return (
    <div className="absolute right-0 top-full z-40 mt-1 w-72 rounded-2xl border border-line bg-white p-2 shadow-[0_8px_24px_rgba(0,30,43,0.12)]" data-testid="tag-picker">
      <input value={needle} onChange={(e) => setNeedle(e.target.value)} placeholder={allowNew ? "Find or create a tag" : "Find a tag"} className={inputClass} aria-label={label} autoFocus onKeyDown={(e) => e.key === "Escape" && onClose()} />
      <ul className="mt-1 max-h-60 overflow-y-auto">
        {shown.map((t) => (
          <li key={t.id}>
            <button type="button" onClick={() => onPick({ id: t.id })} className="w-full truncate rounded-lg px-2 py-1.5 text-left text-meta text-forest hover:bg-admin-bg">
              {t.name}
            </button>
          </li>
        ))}
        {allowNew && n && !exact && (
          <li>
            <button type="button" onClick={() => onPick({ name: needle.trim() })} className="w-full rounded-lg px-2 py-1.5 text-left text-meta font-medium text-leaf hover:bg-admin-bg" data-testid="tag-create">
              + Create tag “{needle.trim()}”
            </button>
          </li>
        )}
        {shown.length === 0 && !(allowNew && n) && <li className="px-2 py-1.5 text-2xs text-cool-gray">No tag matches.</li>}
      </ul>
    </div>
  );
}

const tagArg = (t: { id: string } | { name: string }) => ("id" in t ? t.id : t);

/** The tags of one record, with remove (×) and add for admins. */
export function RecordTags({ entity, id, tags, allTags, canEdit }: { entity: "account" | "prospect"; id: string; tags: TagOption[]; allTags: TagOption[]; canEdit: boolean }) {
  const [open, setOpen] = useState(false);
  const w = useWrite();
  const have = new Set(tags.map((t) => t.id));
  return (
    <span className="relative inline-flex flex-wrap items-center gap-1.5" data-testid={`${entity}-tags`}>
      {tags.map((t) =>
        canEdit ? (
          <span key={t.id} className="inline-flex items-center gap-0.5 rounded-lg border border-mint-line bg-mint py-0.5 pl-2 pr-1 text-2xs font-medium text-leaf">
            <span className="max-w-[150px] truncate">{t.name}</span>
            <button type="button" aria-label={`Remove tag ${t.name}`} disabled={w.pending} onClick={() => w.run(() => removeTagAction(entity, [id], t.id))} className="rounded p-0.5 hover:bg-mint-line">
              <Icon name="close" size={10} />
            </button>
          </span>
        ) : (
          <TagChip key={t.id}>{t.name}</TagChip>
        ),
      )}
      {tags.length === 0 && !canEdit && <span className="text-meta text-cool-gray">none</span>}
      {canEdit && (
        <>
          <Button size="sm" onClick={() => setOpen((o) => !o)} aria-expanded={open} data-testid={`${entity}-add-tag`}>
            <Icon name="plus" size={12} /> Tag
          </Button>
          {open && (
            <TagPicker
              label="Tag to add"
              tags={allTags.filter((t) => !have.has(t.id))}
              allowNew
              onClose={() => setOpen(false)}
              onPick={(t) => w.run(() => addTagAction(entity, id, tagArg(t)), () => setOpen(false))}
            />
          )}
        </>
      )}
      <ErrorText error={w.error} />
    </span>
  );
}

/** The list's selection bar (admin): add or remove a tag on every selected row. */
export function BulkTagBar({ mode, ids, allTags, onDone }: { mode: "accounts" | "prospects"; ids: string[]; allTags: TagOption[]; onDone: () => void }) {
  const [open, setOpen] = useState<"add" | "remove" | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const w = useWrite();
  const entity = mode === "accounts" ? "account" : "prospect";
  const finish = (verb: string) => (d: { changed: number }) => {
    setOpen(null);
    setDone(`${verb} ${d.changed} ${d.changed === 1 ? entity : `${entity}s`}.`);
    onDone();
  };
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-forest px-4 py-2.5 text-white" data-testid="bulk-bar">
      <p className="text-meta font-semibold">
        {ids.length} selected{done ? <span className="ml-3 font-normal text-neon" role="status">{done}</span> : null}
      </p>
      <div className="relative flex items-center gap-2">
        <button type="button" onClick={() => setOpen(open === "add" ? null : "add")} className="inline-flex items-center gap-1.5 rounded-xl border border-white/25 px-3 py-1.5 text-meta font-semibold hover:bg-white/10" data-testid="bulk-add-tag">
          <Icon name="tag" size={14} /> Add tag
        </button>
        <button type="button" onClick={() => setOpen(open === "remove" ? null : "remove")} className="inline-flex items-center gap-1.5 rounded-xl border border-white/25 px-3 py-1.5 text-meta font-semibold hover:bg-white/10" data-testid="bulk-remove-tag">
          <Icon name="tag" size={14} /> Remove tag
        </button>
        {open && (
          <div className="text-forest">
            <TagPicker
              label={open === "add" ? "Tag to add" : "Tag to remove"}
              tags={allTags}
              allowNew={open === "add"}
              onClose={() => setOpen(null)}
              onPick={(t) =>
                open === "add"
                  ? w.run(() => bulkTagAction(entity, ids, tagArg(t)), finish("Tagged"))
                  : "id" in t && w.run(() => removeTagAction(entity, ids, t.id), finish("Untagged"))
              }
            />
          </div>
        )}
      </div>
      {w.error && <p className="w-full text-2xs text-danger-bg">{w.error.message}</p>}
    </div>
  );
}
