// services/campaigns (PLAN M3b, AC-24): a campaign is a tag with a start date
// (and an optional end). Admin only; every change is written to campaign_audit.
// Configuration, not record data: no business write lock, no data_version.
import { sql } from "drizzle-orm";
import { z } from "zod";
import { DomainError } from "../../domain/errors";
import { type ServiceCtx, type Tx, assertAdmin } from "./context";
import { TagName, ensureTag } from "./tags";

const Dates = z
  .strictObject({ start: z.iso.date(), end: z.iso.date().nullable().default(null) })
  .refine((d) => d.end === null || d.end >= d.start, "The end date is before the start date.");

async function audit(tx: Tx, ctx: ServiceCtx, tagId: string, field: string, from: string | null, to: string | null) {
  if (from === to) return;
  await tx.execute(sql`INSERT INTO gtm.campaign_audit (tag_id, field, old_value, new_value, actor_user_id) VALUES (${tagId}, ${field}, ${from}, ${to}, ${ctx.actor.userId})`);
}

/** Creates the tag if needed and gives it dates. A tag that already has dates is refused (use setDates). */
export async function createCampaign(ctx: ServiceCtx, nameInput: unknown, datesInput: unknown): Promise<{ id: string }> {
  assertAdmin(ctx);
  const name = TagName.parse(nameInput);
  const d = Dates.parse(datesInput);
  return ctx.db.transaction(async (tx) => {
    const tag = await ensureTag(tx, name);
    const { rows } = await tx.execute<{ start_date: string | null }>(sql`SELECT start_date::text AS start_date FROM gtm.campaign_tags WHERE id = ${tag.id} FOR UPDATE`);
    if (rows[0]!.start_date !== null) throw new DomainError("VALIDATION", "This campaign already exists.");
    await tx.execute(sql`UPDATE gtm.campaign_tags SET start_date = ${d.start}::date, end_date = ${d.end}::date WHERE id = ${tag.id}`);
    if (tag.created) await audit(tx, ctx, tag.id, "name", null, name);
    await audit(tx, ctx, tag.id, "start_date", null, d.start);
    await audit(tx, ctx, tag.id, "end_date", null, d.end);
    return { id: tag.id };
  });
}

export async function setDates(ctx: ServiceCtx, tagIdInput: unknown, datesInput: unknown): Promise<{ id: string }> {
  assertAdmin(ctx);
  const tagId = z.uuid().parse(tagIdInput);
  const d = Dates.parse(datesInput);
  return ctx.db.transaction(async (tx) => {
    const { rows } = await tx.execute<{ start_date: string | null; end_date: string | null }>(sql`SELECT start_date::text AS start_date, end_date::text AS end_date FROM gtm.campaign_tags WHERE id = ${tagId} FOR UPDATE`);
    if (!rows[0]) throw new DomainError("NOT_FOUND", "Campaign not found.");
    await tx.execute(sql`UPDATE gtm.campaign_tags SET start_date = ${d.start}::date, end_date = ${d.end}::date WHERE id = ${tagId}`);
    await audit(tx, ctx, tagId, "start_date", rows[0].start_date, d.start);
    await audit(tx, ctx, tagId, "end_date", rows[0].end_date, d.end);
    return { id: tagId };
  });
}
