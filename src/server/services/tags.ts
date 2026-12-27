// services/tags (PLAN M3b): tag links of accounts and prospects, one event per
// record that actually changed (AC-10: bulk tag of N records = N events). A tag
// is a campaign_tags row (a campaign when it has dates). Business write lock.
import { sql } from "drizzle-orm";
import { z } from "zod";
import { DomainError } from "../../domain/errors";
import { events as E, type TimelineEventInput } from "../../domain/timeline";
import { insertEvents } from "./apply";
import { type DbOrTx, NoWrite, type ServiceCtx, actorOf, nowOf, sourceOf, uuidArray, withWriteLock } from "./context";
import { stripControl } from "../../domain/text";

export type TagEntity = "account" | "prospect";
const Entity = z.enum(["account", "prospect"]);
export const TagName = z.string().transform(stripControl).pipe(z.string().trim().min(1).max(200));
const Ids = z.array(z.uuid()).min(1).max(5_000);

/** The tag named `name`, created when missing (no dates: a plain tag until campaigns.setDates). */
export async function ensureTag(tx: DbOrTx, nameInput: string): Promise<{ id: string; name: string; created: boolean }> {
  const name = TagName.parse(nameInput);
  const ins = await tx.execute<{ id: string }>(sql`INSERT INTO gtm.campaign_tags (name) VALUES (${name}) ON CONFLICT (name) DO NOTHING RETURNING id`);
  if (ins.rows[0]) return { id: ins.rows[0].id, name, created: true };
  const { rows } = await tx.execute<{ id: string }>(sql`SELECT id FROM gtm.campaign_tags WHERE name = ${name}`);
  return { id: rows[0]!.id, name, created: false };
}

async function tagById(tx: DbOrTx, tagId: string): Promise<{ id: string; name: string }> {
  const { rows } = await tx.execute<{ id: string; name: string }>(sql`SELECT id, name FROM gtm.campaign_tags WHERE id = ${z.uuid().parse(tagId)}`);
  if (!rows[0]) throw new DomainError("NOT_FOUND", "Tag not found.");
  return rows[0];
}

/** Account of each prospect id (or the id itself for accounts); unknown ids fail. */
async function targets(tx: DbOrTx, entity: TagEntity, ids: readonly string[]): Promise<{ id: string; accountId: string }[]> {
  const q =
    entity === "account"
      ? sql`SELECT id, id AS account_id FROM gtm.accounts WHERE id = ANY(${uuidArray(ids)})`
      : sql`SELECT id, account_id FROM gtm.prospects WHERE id = ANY(${uuidArray(ids)})`;
  const { rows } = await tx.execute<{ id: string; account_id: string }>(q);
  if (rows.length !== new Set(ids).size) throw new DomainError("NOT_FOUND", "Record not found.", { entity });
  return rows.map((r) => ({ id: r.id, accountId: r.account_id }));
}

/** A tag by id, or (adding only) by name: created when missing, in the same transaction (G4 bulk tag with a new tag). */
const TagRefInput = z.union([z.uuid(), z.strictObject({ name: TagName })]);

async function link(ctx: ServiceCtx, entityInput: unknown, idsInput: unknown, tagInput: unknown, add: boolean): Promise<{ changed: number }> {
  const entity = Entity.parse(entityInput);
  const ids = Ids.parse(idsInput);
  const tagRef = add ? TagRefInput.parse(tagInput) : z.uuid().parse(tagInput);
  return withWriteLock<{ changed: number }>(ctx, async (tx) => {
    const tag = typeof tagRef === "string" ? await tagById(tx, tagRef) : await ensureTag(tx, tagRef.name);
    const recs = await targets(tx, entity, ids);
    const table = sql.raw(entity === "account" ? "gtm.account_tags" : "gtm.prospect_tags");
    const col = sql.raw(entity === "account" ? "account_id" : "prospect_id");
    const res = add
      ? await tx.execute<{ id: string }>(sql`INSERT INTO ${table} (${col}, tag_id) SELECT unnest(${uuidArray(recs.map((r) => r.id))}), ${tag.id} ON CONFLICT DO NOTHING RETURNING ${col} AS id`)
      : await tx.execute<{ id: string }>(sql`DELETE FROM ${table} WHERE tag_id = ${tag.id} AND ${col} = ANY(${uuidArray(recs.map((r) => r.id))}) RETURNING ${col} AS id`);
    if (!res.rows.length) return new NoWrite({ changed: 0 });
    const accountOf = new Map(recs.map((r) => [r.id, r.accountId]));
    const ev = { actor: actorOf(ctx), sourceLabel: sourceOf(ctx), at: nowOf(ctx) };
    const rows: TimelineEventInput[] = res.rows.map((r) => {
      const t = entity === "account" ? { accountId: r.id } : { accountId: accountOf.get(r.id)!, prospectId: r.id };
      return add ? E.tagAdded(ev, t, { tagId: tag.id, tagName: tag.name }) : E.tagRemoved(ev, t, { tagId: tag.id, tagName: tag.name });
    });
    await insertEvents(tx, rows);
    return { changed: rows.length };
  });
}

/** `tag`: a tag id, or `{ name }` to create the tag when it does not exist yet. */
export type TagInput = string | { name: string };
export const addTag = (ctx: ServiceCtx, entity: TagEntity, id: string, tag: TagInput) => link(ctx, entity, [id], tag, true);
export const removeTag = (ctx: ServiceCtx, entity: TagEntity, id: string, tagId: string) => link(ctx, entity, [id], tagId, false);
/** Bulk tag (AC-10, AC-15): one tag_added per record that did not carry the tag yet. */
export const bulkTag = (ctx: ServiceCtx, entity: TagEntity, ids: readonly string[], tag: TagInput) => link(ctx, entity, ids, tag, true);
/** Bulk untag (list selection "Remove tag"): one tag_removed per record that carried it. */
export const bulkUntag = (ctx: ServiceCtx, entity: TagEntity, ids: readonly string[], tagId: string) => link(ctx, entity, ids, tagId, false);
