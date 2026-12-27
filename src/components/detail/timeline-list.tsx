// Timeline entries (SPEC §3.4, §4.3): every event shows its source label;
// research entries list every source and date (D15).
import { formatDay, formatInstant } from "../ui/format";
import { Markdown } from "./markdown";
import { EntryControls } from "../write/notes";
import { ACCOUNT_FIELDS, PROSPECT_FIELDS } from "@/domain/fields";
import type { TimelineItem } from "@/server/queries/detail";

const DOT: Record<string, string> = {
  research: "bg-neon",
  status_changed: "bg-forest",
  outcome_changed: "bg-forest",
  field_conflict: "bg-amber",
  note: "bg-cool-gray",
};

export const EVENT_LABEL: Record<string, string> = {
  created: "Created",
  status_changed: "Status",
  outcome_changed: "Outcome",
  field_changed: "Field changed",
  field_conflict: "Source conflict",
  tag_added: "Tag added",
  tag_removed: "Tag removed",
  merged: "Merged",
  note: "Note",
  research: "Research",
  next_action_set: "Next action",
  field_unlocked: "Field unlocked",
  note_edited: "Note edited",
  note_deleted: "Note deleted",
};

const FIELD_LABEL = new Map<string, string>([...PROSPECT_FIELDS, ...ACCOUNT_FIELDS].map((f) => [f.id, f.excel]));
const fieldName = (id: unknown) => (id === "next_action_due" ? "Next action due" : (FIELD_LABEL.get(String(id)) ?? String(id)));

const v = (x: unknown) => (x === null || x === undefined || x === "" ? "(empty)" : Array.isArray(x) ? x.join("; ") : String(x));

function Body({ e }: { e: TimelineItem }) {
  const p = e.payload as Record<string, unknown>;
  switch (e.type) {
    case "created":
      return <p>Record created at {v(p.status)}.</p>;
    case "status_changed":
    case "outcome_changed":
      return (
        <p>
          {v(p.from)} → <span className="font-medium text-forest">{v(p.to)}</span>
        </p>
      );
    case "field_changed":
      return (
        <p>
          {fieldName(p.field)}: {v(p.from)} → <span className="font-medium text-forest">{v(p.to)}</span>
        </p>
      );
    case "field_conflict":
      return "raw" in p ? (
        <p className="whitespace-pre-wrap">{String(p.raw)}</p>
      ) : (
        <p>
          {fieldName(p.field)}: {String(p.source)} says “{String(p.incoming)}”; kept “{String(p.current)}”.
        </p>
      );
    case "tag_added":
    case "tag_removed":
      return <p>{String(p.tagName)}</p>;
    case "merged":
      return <p>Merged {String(p.droppedLabel || p.droppedKey)} into this record.</p>;
    case "next_action_set": {
      const to = p.to as { text: string | null; due: string | null };
      return <p>{to.text ? `${to.text}${to.due ? ` · due ${formatDay(to.due)}` : ""}` : "Cleared"}</p>;
    }
    case "field_unlocked":
      return <p>{fieldName(p.field)} can be filled by imports again.</p>;
    case "note_edited":
      return <p>{p.kind === "research" ? "A research entry" : "A note"} was edited.</p>;
    case "note_deleted":
      return <p>{p.kind === "research" ? "A research entry" : "A note"} was deleted.</p>;
    case "note":
    case "research":
      return (
        <div>
          {p.title ? <p className="font-medium text-forest">{String(p.title)}</p> : null}
          <Markdown>{String(p.body)}</Markdown>
          {typeof p.link === "string" && /^https?:\/\//i.test(p.link) ? (
            <a href={String(p.link)} target="_blank" rel="noopener noreferrer nofollow" className="text-2xs text-leaf underline">
              Source link
            </a>
          ) : null}
        </div>
      );
    default:
      return null;
  }
}

/** `canEdit`: admins get Edit · Delete on the notes and research entries a person wrote (PLAN M5.5). */
export function TimelineList({ items, tz, showPerson = true, canEdit = false }: { items: TimelineItem[]; tz: string; showPerson?: boolean; canEdit?: boolean }) {
  if (items.length === 0) return <p className="py-6 text-center text-meta text-cool-gray">No events.</p>;
  return (
    <ol className="space-y-5" data-testid="timeline">
      {items.map((e) => (
        <li key={e.id} className="grid grid-cols-[14px_minmax(0,1fr)] gap-3" data-testid="timeline-item" data-type={e.type}>
          <span className={`mt-1.5 size-2.5 rounded-full ${DOT[e.type] ?? "bg-line"}`} aria-hidden />
          <div>
            <p className="text-meta font-semibold text-forest">
              {EVENT_LABEL[e.type] ?? e.type}
              {showPerson && e.prospectName ? <span className="font-normal text-cool-gray"> · {e.prospectName}</span> : null}
            </p>
            <div className="mt-0.5 text-meta text-body">
              <Body e={e} />
            </div>
            <p className="mt-1 text-2xs text-cool-gray">
              {e.type === "research" && e.sources.length > 0
                ? `Sources: ${e.sources.map((s) => `${s.sourceLabel} · ${formatInstant(s.observedAt, tz, { short: true })}`).join("  ·  ")}`
                : `${e.sourceLabel} · ${e.actorName} · ${formatInstant(e.createdAt, tz, { time: true })}`}
              {canEdit && e.editable && (e.type === "note" || e.type === "research") && (
                <>
                  {" · "}
                  <EntryControls
                    id={e.id}
                    kind={e.type}
                    title={(e.payload.title as string | null) ?? null}
                    body={String(e.payload.body ?? "")}
                    link={(e.payload.link as string | null) ?? null}
                  />
                </>
              )}
            </p>
          </div>
        </li>
      ))}
    </ol>
  );
}
