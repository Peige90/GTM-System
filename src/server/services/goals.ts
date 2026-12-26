// services/goals (PLAN M3b, AC-23): monthly targets and the yearly pipeline
// target, the admin's actual override, and "final" (no longer a draft). Admin
// only; every change is written to goal_audit. Configuration (PLAN Principle 1
// exception): no business write lock, no data_version.
import { sql } from "drizzle-orm";
import { z } from "zod";
import { DomainError } from "../../domain/errors";
import { GOAL_METRICS } from "../../domain/vocab";
import { type ServiceCtx, type Tx, assertAdmin, nowOf } from "./context";

const Key = z
  .strictObject({ period: z.string().regex(/^[0-9]{4}(-(0[1-9]|1[0-2]))?$/), metric: z.enum(GOAL_METRICS) })
  .refine((k) => (k.metric === "pipeline") === /^[0-9]{4}$/.test(k.period), "Pipeline goals are yearly (YYYY); the others monthly (YYYY-MM).");
const Amount = z.number().finite().nonnegative().max(1e15);
type Key = z.infer<typeof Key>;
type GoalRow = { target: string; actual_override: string | null; is_draft: boolean };

async function audit(tx: Tx, ctx: ServiceCtx, k: Key, field: string, from: string | null, to: string | null) {
  if (from === to) return;
  await tx.execute(sql`INSERT INTO gtm.goal_audit (period, metric, field, old_value, new_value, actor_user_id) VALUES (${k.period}, ${k.metric}, ${field}, ${from}, ${to}, ${ctx.actor.userId})`);
}

async function current(tx: Tx, k: Key): Promise<GoalRow | undefined> {
  const { rows } = await tx.execute<GoalRow>(sql`SELECT target::text AS target, actual_override::text AS actual_override, is_draft FROM gtm.goals WHERE period = ${k.period} AND metric = ${k.metric} FOR UPDATE`);
  return rows[0];
}

const num = (v: string | number | null) => (v === null ? null : String(Number(v)));

/** Sets the target, creating the goal (as a draft) when the period has none. */
export async function setTarget(ctx: ServiceCtx, keyInput: unknown, targetInput: unknown): Promise<void> {
  assertAdmin(ctx);
  const k = Key.parse(keyInput);
  const target = Amount.parse(targetInput);
  await ctx.db.transaction(async (tx) => {
    const g = await current(tx, k);
    await tx.execute(sql`
      INSERT INTO gtm.goals (period, metric, target, is_draft, updated_by, updated_at) VALUES (${k.period}, ${k.metric}, ${target}, true, ${ctx.actor.userId}, ${nowOf(ctx)})
      ON CONFLICT (period, metric) DO UPDATE SET target = EXCLUDED.target, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at`);
    await audit(tx, ctx, k, "target", g ? num(g.target) : null, num(target));
  });
}

/** The admin's actual value (wins over the computed one); null removes it. */
export async function setActual(ctx: ServiceCtx, keyInput: unknown, valueInput: unknown): Promise<void> {
  assertAdmin(ctx);
  const k = Key.parse(keyInput);
  const value = Amount.nullable().parse(valueInput);
  await ctx.db.transaction(async (tx) => {
    const g = await current(tx, k);
    if (!g) throw new DomainError("NOT_FOUND", "Set a target for this period first.");
    await tx.execute(sql`UPDATE gtm.goals SET actual_override = ${value}, updated_by = ${ctx.actor.userId}, updated_at = ${nowOf(ctx)} WHERE period = ${k.period} AND metric = ${k.metric}`);
    await audit(tx, ctx, k, "actual_override", num(g.actual_override), num(value));
  });
}

/** The goal is no longer a draft (SPEC §3.8). */
export async function markFinal(ctx: ServiceCtx, keyInput: unknown): Promise<void> {
  assertAdmin(ctx);
  const k = Key.parse(keyInput);
  await ctx.db.transaction(async (tx) => {
    const g = await current(tx, k);
    if (!g) throw new DomainError("NOT_FOUND", "Goal not found.");
    if (!g.is_draft) return;
    await tx.execute(sql`UPDATE gtm.goals SET is_draft = false, updated_by = ${ctx.actor.userId}, updated_at = ${nowOf(ctx)} WHERE period = ${k.period} AND metric = ${k.metric}`);
    await audit(tx, ctx, k, "is_draft", "true", "false");
  });
}
