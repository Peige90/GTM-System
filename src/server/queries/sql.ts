// Small SQL building blocks for the read side. Values always travel as bind
// parameters; only constants of this repository are inlined with sql.raw.
import { sql, type SQL } from "drizzle-orm";
import { CLOSED_OUTCOMES, OUTCOMES, STATUSES, sqlList } from "../../domain/vocab";

/** `$1, $2, …` for a non-empty list of values. */
export function list(values: readonly unknown[]): SQL {
  if (values.length === 0) throw new Error("list() needs at least one value");
  return sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  );
}

export function and(parts: readonly SQL[]): SQL {
  return parts.length ? sql.join(parts.map((p) => sql`(${p})`), sql` AND `) : sql`TRUE`;
}

export function or(parts: readonly SQL[]): SQL {
  return parts.length ? sql.join(parts.map((p) => sql`(${p})`), sql` OR `) : sql`FALSE`;
}

const STATUS_ARRAY = sql.raw(`ARRAY[${sqlList(STATUSES)}]::text[]`);
const OUTCOME_ARRAY = sql.raw(`ARRAY[${sqlList(OUTCOMES)}]::text[]`);

/** Rank of a status column: Target 0 … Qualified Lead 3 (PY STATUS_RANK), NULL for anything else. */
export function statusRank(column: SQL): SQL {
  return sql`(array_position(${STATUS_ARRAY}, ${column}) - 1)`;
}

/** Position of an outcome in the PY list, for sorting. */
export function outcomeOrder(column: SQL): SQL {
  return sql`array_position(${OUTCOME_ARRAY}, ${column})`;
}

/** "Outcome còn mở" (SPEC §3.2a): anything that is not Won / Lost / Disqualified, empty included. */
export function openOutcome(column: SQL): SQL {
  return sql`(${column} IS NULL OR ${column} NOT IN (${sql.raw(sqlList(CLOSED_OUTCOMES))}))`;
}

/** A `date` column or value at 00:00 of that day in `tz`, as timestamptz. */
export function dayStart(date: SQL, tz: string): SQL {
  return sql`((${date})::date::timestamp AT TIME ZONE ${tz})`;
}

/** ILIKE pattern that matches `q` literally anywhere. */
export function containsPattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** Empty text: NULL or blank. */
export function blank(column: SQL): SQL {
  return sql`(${column} IS NULL OR btrim(${column}) = '')`;
}
