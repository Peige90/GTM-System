// services/review (PLAN M3b, D8, AC-11): answer a pending merge review.
//   yes — the engine merges B into A (PY merge_accounts 714 / merge_prospects
//         753) and finalizes; applyChangeSet writes it (moves, aliases of B,
//         superseded reviews, "No" carried over, research dedup, merged event).
//   no  — the pair is remembered and not proposed again (PY 675, D8).
// Both under the business write lock; `decided_by` = the admin.
import { sql } from "drizzle-orm";
import { z } from "zod";
import { mergeRecords } from "../../domain/engine/index";
import { DomainError } from "../../domain/errors";
import { applyChangeSet } from "./apply";
import { type ServiceCtx, actorOf, nowOf, sourceOf, tzOf, withWriteLock } from "./context";
import { loadSnapshot } from "./snapshot";

export async function decide(ctx: ServiceCtx, reviewId: string, answerInput: unknown): Promise<{ decision: "yes" | "no"; keptId: string | null }> {
  const id = z.uuid().parse(reviewId);
  const answer = z.enum(["yes", "no"]).parse(answerInput);
  return withWriteLock(ctx, async (tx) => {
    const { rows } = await tx.execute<{ kind: "account" | "prospect"; decision: string; a: string | null; b: string | null }>(sql`
      SELECT kind, decision, coalesce(a_account_id, a_prospect_id) AS a, coalesce(b_account_id, b_prospect_id) AS b
      FROM gtm.merge_reviews WHERE id = ${id} FOR UPDATE`);
    const r = rows[0];
    if (!r) throw new DomainError("NOT_FOUND", "Review not found.");
    if (r.decision !== "pending" || !r.a || !r.b) throw new DomainError("BATCH_STATE", "This review is no longer open.", { decision: r.decision });
    const at = nowOf(ctx);
    await tx.execute(sql`UPDATE gtm.merge_reviews SET decision = ${answer}, decided_at = ${at}, decided_by = ${ctx.actor.userId} WHERE id = ${id}`);
    if (answer === "no") return { decision: "no" as const, keptId: null };
    const snapshot = await loadSnapshot(tx);
    const cs = mergeRecords(r.kind, r.a, r.b, id, { snapshot, sourceLabel: sourceOf(ctx), clock: { now: () => at }, timeZone: tzOf(ctx), mode: "standard" });
    const applied = await applyChangeSet(tx, cs, { actor: actorOf(ctx), sourceLabel: sourceOf(ctx), importBatchId: null, at });
    return { decision: "yes" as const, keptId: r.kind === "account" ? applied.accountId(r.a) : applied.prospectId(r.a) };
  });
}
