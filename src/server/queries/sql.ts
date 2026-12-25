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

/** What JavaScript's trim() removes, so a value read here survives the filter's trim() and URL round trip. Sent as a bind value (escapes need a UTF-8 server). */
const BLANK_CHARS = String.fromCodePoint(9, 10, 11, 12, 13, 32, 0xa0, 0x1680, ...Array.from({ length: 11 }, (_, i) => 0x2000 + i), 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff);

/**
 * The filter key of a free-text column (country, region, industry, …): blanks
 * around it dropped and at most 100 characters, which always fits the filter
 * schema (200 UTF-16 units). Option lists, groupings and conditions all use it,
 * so a number equals its list whatever a cell holds. Empty string when blank.
 */
export function textKey(column: SQL): SQL {
  return sql`btrim(left(btrim(coalesce(${column}, ''), ${BLANK_CHARS}::text), 100), ${BLANK_CHARS}::text)`;
}

/** Empty text: NULL or only blanks. */
export function blank(column: SQL): SQL {
  return sql`${textKey(column)} = ''`;
}
