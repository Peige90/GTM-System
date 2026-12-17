// Closed vocabularies shared by the schema, the engine, queries and the UI.
// Values are copied from gtm_merge.py (PY): STATUS_RANK (21) and the LISTS of
// write_workbook (965-974). Pure module: no I/O.

/** PY STATUS_RANK (21). Order matters: Target < Outreach < Meeting < Qualified Lead. */
export const STATUS_RANK = {
  Target: 0,
  Outreach: 1,
  Meeting: 2,
  "Qualified Lead": 3,
} as const;

export type Status = keyof typeof STATUS_RANK;
export const STATUSES = ["Target", "Outreach", "Meeting", "Qualified Lead"] as const satisfies readonly Status[];

export const OUTCOMES = ["Not started", "Open", "On hold", "Lost", "Won", "Disqualified"] as const;
export type Outcome = (typeof OUTCOMES)[number];
/** Outcomes that end the work on a record (SPEC §3.2e "Outcome chưa đóng"). */
export const CLOSED_OUTCOMES = ["Won", "Lost", "Disqualified"] as const satisfies readonly Outcome[];
/** "Outcome còn mở" (SPEC §3.2a): every outcome that is not closed. */
export const OPEN_OUTCOMES = ["Not started", "Open", "On hold"] as const satisfies readonly Outcome[];

export const ACCOUNT_TYPES = ["Direct client", "Partner (Consultancy/SI)", "Partner", "Advisor"] as const;
export const BUSINESS_LINES = ["GEM", "ESG"] as const;
export type BusinessLine = (typeof BUSINESS_LINES)[number];
export const SIZE_BANDS = ["1-10", "11-50", "51-200", "201-500", "501-1000", "1000+"] as const;
export type SizeBand = (typeof SIZE_BANDS)[number];
export const REGIONS = [
  "ANZ",
  "SEA",
  "North Asia",
  "South Asia",
  "Central Asia",
  "Middle East",
  "Europe",
  "Americas",
  "Africa",
  "Other",
] as const;
export const SENIORITIES = [
  "C-level / Founder",
  "VP / Director / Head",
  "Manager / Lead",
  "Individual contributor",
] as const;

/** Data flag that PY derives from a non-empty History column (820-821, 830-831); the app derives it from field_conflict events (D1). */
export const DATA_FLAG_CONFLICT = "Dữ liệu khác nhau giữa nguồn";

/** Filter value meaning "empty" (country, size band, tags) in AccountFilter / ProspectFilter (PLAN M4). */
export const NONE = "none" as const;

export const ENTITY_KINDS = ["account", "prospect"] as const;
export type EntityKind = (typeof ENTITY_KINDS)[number];

export const REVIEW_DECISIONS = ["pending", "yes", "no", "superseded"] as const;
export type ReviewDecision = (typeof REVIEW_DECISIONS)[number];

export const IMPORT_BATCH_STATUSES = ["staged", "committed", "failed", "expired"] as const;
export type ImportBatchStatus = (typeof IMPORT_BATCH_STATUSES)[number];

export const GOAL_METRICS = ["calls", "qualified_leads", "revenue", "pipeline"] as const;
export type GoalMetric = (typeof GOAL_METRICS)[number];

export const LIST_MODES = ["accounts", "prospects"] as const;
export type ListMode = (typeof LIST_MODES)[number];

/** SQL literal list for CHECK constraints, e.g. `'a', 'b'`. Values are constants of this module, never input. */
export function sqlList(values: readonly string[]): string {
  return values.map((v) => `'${v.replace(/'/g, "''")}'`).join(", ");
}
