// services/notes (PLAN M3b, M5.5): manual notes and research entries on the
// timeline. Admin only. Only entries a person wrote (`actor` user:…, no import
// batch) can be edited or soft-deleted (`deleted_at`); automatic events,
// research from an import and AI entries cannot (SPEC §4.3). Each edit / delete
// writes a note_edited / note_deleted event (entry id + previous content hash).
// Links are http(s) only. Business write lock.
import { sql } from "drizzle-orm";
import { z } from "zod";
import { DomainError } from "../../domain/errors";
import { researchContentHash } from "../../domain/research";
import { stripControl } from "../../domain/text";
import { HttpUrl, TEXT_MAX, TIMELINE_PAYLOADS, events as E } from "../../domain/timeline";
import { insertEvents } from "./apply";
import { type ServiceCtx, actorOf, nowOf, sourceOf, withWriteLock } from "./context";

const Entry = z.strictObject({
  kind: z.enum(["note", "research"]),
  accountId: z.uuid(),
  prospectId: z.uuid().nullable().default(null),
  title: z.string().transform(stripControl).pipe(z.string().trim().max(300)).nullable().default(null),
  body: z.string().transform(stripControl).pipe(z.string().trim().min(1).max(TEXT_MAX)),
  link: HttpUrl.nullable().default(null),
});
const Patch = z.strictObject({
  title: z.string().transform(stripControl).pipe(z.string().trim().max(300)).nullable().optional(),
  body: z.string().transform(stripControl).pipe(z.string().trim().min(1).max(TEXT_MAX)).optional(),
  link: HttpUrl.nullable().optional(),
});

export async function createEntry(ctx: ServiceCtx, input: unknown): Promise<{ id: string }> {
  const e = Entry.parse(input);
  return withWriteLock(ctx, async (tx) => {
    if (e.prospectId) {
      const { rows } = await tx.execute<{ account_id: string }>(sql`SELECT account_id FROM gtm.prospects WHERE id = ${e.prospectId}`);
      if (rows[0]?.account_id !== e.accountId) throw new DomainError("NOT_FOUND", "Prospect not found on this account.");
    } else {
      const { rows } = await tx.execute(sql`SELECT 1 FROM gtm.accounts WHERE id = ${e.accountId}`);
      if (!rows.length) throw new DomainError("NOT_FOUND", "Account not found.");
    }
    const ev = { actor: actorOf(ctx), sourceLabel: sourceOf(ctx), at: nowOf(ctx) };
    const t = { accountId: e.accountId, prospectId: e.prospectId };
    const row =
      e.kind === "note"
        ? E.note(ev, t, { title: e.title || null, body: e.body, link: e.link })
        : E.research(ev, t, { origin: ctx.actor.aiClient ? "ai" : "manual", title: e.title || null, body: e.body, link: e.link, parts: null }, researchContentHash(e.body));
    const [eventId] = await insertEvents(tx, [row]);
    return { id: eventId! };
  });
}

type EditableRow = { id: string; account_id: string; prospect_id: string | null; type: "note" | "research"; payload: Record<string, unknown>; actor: string; import_batch_id: string | null; deleted_at: string | null };

async function editable(tx: Parameters<Parameters<typeof withWriteLock>[1]>[0], id: string): Promise<EditableRow> {
  const { rows } = await tx.execute<EditableRow>(sql`SELECT id, account_id, prospect_id, type, payload, actor, import_batch_id, deleted_at FROM gtm.timeline_events WHERE id = ${z.uuid().parse(id)} FOR UPDATE`);
  const r = rows[0];
  if (!r || r.deleted_at) throw new DomainError("NOT_FOUND", "Entry not found.");
  if (!(r.type === "note" || r.type === "research") || !r.actor.startsWith("user:") || r.import_batch_id !== null) {
    throw new DomainError("FORBIDDEN", "Only notes and research written by a person can be changed.");
  }
  return r;
}

/** Who changed a person's entry, when (the edit / delete trail: no text, only the previous content hash). */
const trail = (ctx: ServiceCtx) => ({ actor: actorOf(ctx), sourceLabel: sourceOf(ctx), at: nowOf(ctx) });

export async function updateEntry(ctx: ServiceCtx, id: string, input: unknown): Promise<{ id: string }> {
  const p = Patch.parse(input);
  return withWriteLock(ctx, async (tx) => {
    const r = await editable(tx, id);
    const payload = { ...r.payload, ...(p.title !== undefined ? { title: p.title || null } : {}), ...(p.body !== undefined ? { body: p.body } : {}), ...(p.link !== undefined ? { link: p.link } : {}) };
    const checked = TIMELINE_PAYLOADS[r.type].parse(payload) as { body: string };
    const hash = r.type === "research" ? researchContentHash(checked.body) : null;
    await tx.execute(sql`UPDATE gtm.timeline_events SET payload = ${JSON.stringify(checked)}::jsonb, content_hash = ${hash} WHERE id = ${r.id}`);
    await insertEvents(tx, [E.noteEdited(trail(ctx), { accountId: r.account_id, prospectId: r.prospect_id }, { kind: r.type, entryId: r.id, previousContentHash: researchContentHash(String(r.payload.body ?? "")) })]);
    return { id: r.id };
  });
}

export async function deleteEntry(ctx: ServiceCtx, id: string): Promise<{ id: string }> {
  return withWriteLock(ctx, async (tx) => {
    const r = await editable(tx, id);
    await tx.execute(sql`UPDATE gtm.timeline_events SET deleted_at = ${nowOf(ctx)} WHERE id = ${r.id}`);
    await insertEvents(tx, [E.noteDeleted(trail(ctx), { accountId: r.account_id, prospectId: r.prospect_id }, { kind: r.type, entryId: r.id, previousContentHash: researchContentHash(String(r.payload.body ?? "")) })]);
    return { id: r.id };
  });
}
