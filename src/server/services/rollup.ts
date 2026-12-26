// services/rollup (PLAN M3b): the account's stored status / last_touch are
// rollup() (src/domain/rollup.ts) of its own values and its prospects', written
// in the same transaction as every write that can change them.
// scripts/check-invariants.ts recomputes the same thing in SQL.
import { sql } from "drizzle-orm";
import { rollup } from "../../domain/rollup";
import type { Status } from "../../domain/vocab";
import { type DbOrTx, inSequence, jsonParam, uuidArray } from "./context";

const CHUNK = 2_000;

/** Recomputes and stores the rollup of the given accounts; returns how many rows changed. */
export async function recomputeRollup(tx: DbOrTx, accountIds: Iterable<string>): Promise<number> {
  const ids = [...new Set(accountIds)];
  let changed = 0;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const part = ids.slice(i, i + CHUNK);
    const [accs, pros] = await inSequence([
      () => tx.execute<{ id: string; own_status: Status; own_last_touch: string | null; status: Status; last_touch: string | null }>(sql`
        SELECT id, own_status, own_last_touch::text AS own_last_touch, status, last_touch::text AS last_touch
        FROM gtm.accounts WHERE id = ANY(${uuidArray(part)})`),
      () => tx.execute<{ id: string; account_id: string; status: Status; last_touch: string | null }>(sql`
        SELECT id, account_id, status, last_touch::text AS last_touch FROM gtm.prospects WHERE account_id = ANY(${uuidArray(part)})`),
    ]);
    const prospectsOf = new Map<string, { id: string; status: Status; lastTouch: string | null }[]>();
    for (const p of pros.rows) prospectsOf.set(p.account_id, [...(prospectsOf.get(p.account_id) ?? []), { id: p.id, status: p.status, lastTouch: p.last_touch }]);
    const updates: { id: string; status: Status; last_touch: string | null }[] = [];
    for (const a of accs.rows) {
      const r = rollup({ ownStatus: a.own_status, ownLastTouch: a.own_last_touch, prospects: prospectsOf.get(a.id) ?? [] });
      if (r.status !== a.status || (r.lastTouch ?? null) !== (a.last_touch ?? null)) updates.push({ id: a.id, status: r.status, last_touch: r.lastTouch ?? null });
    }
    if (updates.length) {
      await tx.execute(sql`
        UPDATE gtm.accounts a SET status = u.status, last_touch = u.last_touch::date
        FROM jsonb_to_recordset(${jsonParam(updates)}) AS u(id uuid, status text, last_touch text)
        WHERE a.id = u.id`);
      changed += updates.length;
    }
  }
  return changed;
}
