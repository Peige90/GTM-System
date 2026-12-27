// The caller's saved column layout for a list mode (AC-18), read by the list
// page. Writes go through preferences#saveColumnsAction (services/preferences).
import "server-only";
import { sql } from "drizzle-orm";
import { resolveSavedColumns } from "../../domain/columns";
import { ACCOUNT_COLUMNS, PROSPECT_COLUMNS } from "../../domain/filters";
import type { ListMode } from "../../domain/vocab";
import type { ReadCtx } from "./context";

/** The visible columns the user saved for `mode`, or null when they never saved one (the page's defaults apply). */
export async function savedColumns(ctx: ReadCtx, mode: ListMode): Promise<string[] | null> {
  const { rows } = await ctx.db.execute<{ columns: string[] }>(sql`SELECT columns FROM gtm.view_preferences WHERE user_id = ${ctx.actor.userId} AND mode = ${mode}`);
  if (!rows[0]) return null;
  return resolveSavedColumns((mode === "accounts" ? ACCOUNT_COLUMNS : PROSPECT_COLUMNS).map((c) => c.id), rows[0].columns);
}
