// services/preferences (PLAN M3b, AC-18, P-8): each user's column choice per
// list mode. Not business data: no write lock and no data_version change, so
// saving columns between an import preview and its commit never makes the
// preview stale. Viewers use it too. `user_id` always comes from the caller,
// never from input. Stored as the ordered visible ids followed by every other
// column known at save time, prefixed `!` (hidden); on read, ids that no longer
// exist are dropped and columns added to the app since then are appended.
import { sql } from "drizzle-orm";
import { z } from "zod";
import { ACCOUNT_COLUMNS, AccountColumns, DEFAULT_ACCOUNT_COLUMNS, DEFAULT_PROSPECT_COLUMNS, PROSPECT_COLUMNS, ProspectColumns } from "../../domain/filters";
import { LIST_MODES, type ListMode } from "../../domain/vocab";
import type { ServiceCtx } from "./context";

const Mode = z.enum(LIST_MODES);
const known = (mode: ListMode): string[] => (mode === "accounts" ? ACCOUNT_COLUMNS : PROSPECT_COLUMNS).map((c) => c.id);
const defaults = (mode: ListMode): string[] => [...(mode === "accounts" ? DEFAULT_ACCOUNT_COLUMNS : DEFAULT_PROSPECT_COLUMNS)];

export async function saveColumns(ctx: ServiceCtx, modeInput: unknown, visibleInput: unknown): Promise<{ columns: string[] }> {
  const mode = Mode.parse(modeInput);
  const visible = (mode === "accounts" ? AccountColumns : ProspectColumns).parse(visibleInput) as string[];
  const stored = [...visible, ...known(mode).filter((c) => !visible.includes(c)).map((c) => `!${c}`)];
  await ctx.db.execute(sql`
    INSERT INTO gtm.view_preferences (user_id, mode, columns, updated_at) VALUES (${ctx.actor.userId}, ${mode}, ${JSON.stringify(stored)}::jsonb, now())
    ON CONFLICT (user_id, mode) DO UPDATE SET columns = EXCLUDED.columns, updated_at = EXCLUDED.updated_at`);
  return { columns: visible };
}

/** The caller's visible columns for `mode` (defaults when nothing was saved). */
export async function readColumns(ctx: ServiceCtx, modeInput: unknown): Promise<string[]> {
  const mode = Mode.parse(modeInput);
  const { rows } = await ctx.db.execute<{ columns: string[] }>(sql`SELECT columns FROM gtm.view_preferences WHERE user_id = ${ctx.actor.userId} AND mode = ${mode}`);
  if (!rows[0]) return defaults(mode);
  const ids = new Set(known(mode));
  const seen = new Set(rows[0].columns.map((c) => c.replace(/^!/, "")));
  const visible = rows[0].columns.filter((c) => !c.startsWith("!") && ids.has(c));
  const added = known(mode).filter((c) => !seen.has(c));
  const out = [...visible, ...added];
  return out.length ? out : defaults(mode);
}
