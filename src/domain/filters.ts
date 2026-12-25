// List filters, sorting and column allowlists (PLAN M4, SPEC §3.2, §3.3).
// AccountFilter / ProspectFilter are shared by searchParams, queries/* and the
// Phase 2 MCP tools; every dashboard number has a predicate here, so a click
// opens a list whose `total` equals the number. `sort` is always an enum of
// allowed columns: queries never build column names from input. Pure module.
import { z } from "zod";
import { BUSINESS_LINES, NONE, OUTCOMES, SIZE_BANDS, STATUSES } from "./vocab";

export const MAX_PAGE_SIZE = 100;
export const DEFAULT_PAGE_SIZE = 50;

/** Postgres text cannot hold NUL, so a filter value with one is invalid input, not a failed query. */
const text = z
  .string()
  .refine((s) => !s.includes("\u0000"), "NUL character")
  .trim()
  .min(1)
  .max(200);
const values = z.array(text).max(100);
const flag = z.literal(true).optional();
const dir = z.enum(["asc", "desc"]);

/** Tag filter: tag ids, or `none` = carries no tag. */
const tagValues = z.array(z.union([z.uuid(), z.literal(NONE)])).max(50);
const sizeBandValues = z.array(z.enum([...SIZE_BANDS, NONE])).max(SIZE_BANDS.length + 1);

/** Metrics of a campaign result cell (PLAN M4 campaignResults). */
export const CAMPAIGN_METRICS = ["inCampaign", "contacted", "meetings", "ql"] as const;

/**
 * Drill-down of a campaignResults cell: the records counted in that cell.
 * `tagId` is one campaign row; `running` / `all` are the distinct "All" row of
 * the dashboard's campaign selector (running campaigns, or every campaign).
 * The country rows of dim=country add the `country` filter (`none` = "(trống)").
 */
export const CampaignResult = z.strictObject({
  tagId: z.union([z.uuid(), z.literal("running"), z.literal("all")]),
  metric: z.enum(CAMPAIGN_METRICS),
});
export type CampaignResult = z.infer<typeof CampaignResult>;

// ---- columns ----

export type ColumnDef = { id: string; label: string; sortable: boolean };
const col = (id: string, label: string, sortable = true): ColumnDef => ({ id, label, sortable });

/** Every column of the Accounts list (column picker allowlist, PLAN M3b preferences). Not sortable: tags and lists (SPEC §3.3). */
export const ACCOUNT_COLUMNS = [
  col("company", "Company"),
  col("accountKey", "Account key"),
  col("website", "Website"),
  col("linkedinCompany", "LinkedIn (company)"),
  col("country", "Country"),
  col("region", "Region"),
  col("city", "City"),
  col("industry", "Industry"),
  col("segment", "Segment"),
  col("subSegment", "Sub-segment"),
  col("sizeBand", "Size band"),
  col("employeesRaw", "Employees (raw)"),
  col("revenueRaw", "Revenue (raw)"),
  col("accountType", "Account type"),
  col("businessLine", "Business line"),
  col("priorSmartdevHistory", "Prior SmartDev history"),
  col("tags", "Campaign tags", false),
  col("status", "Status"),
  col("outcome", "Outcome"),
  col("priorityTier", "Priority / Tier"),
  col("fitScore", "Fit score (1-5)"),
  col("ownerPic", "Owner / PIC"),
  col("prospectCount", "# Prospects"),
  col("dealCount", "# Deals"),
  col("dealValueUsd", "Deal value USD"),
  col("channelLeadSource", "Channel / Lead source"),
  col("firstTouch", "First touch"),
  col("lastTouch", "Last touch"),
  col("nextAction", "Next action"),
  col("nextActionDue", "Next action due"),
  col("whyNowSignal", "Why now / Signal"),
  col("outreachAngle", "Outreach angle"),
  col("directoryProfile", "Directory profile"),
  col("notes", "Notes"),
  col("sources", "Sources", false),
  col("sourceCount", "# Sources"),
  col("dataFlags", "Data flag", false),
] as const satisfies readonly ColumnDef[];

export const PROSPECT_COLUMNS = [
  col("fullName", "Full name"),
  col("prospectKey", "Prospect key"),
  col("title", "Title"),
  col("company", "Company"),
  col("seniority", "Seniority"),
  col("buyingRole", "Buying role"),
  col("email", "Email"),
  col("phone", "Phone"),
  col("linkedin", "LinkedIn"),
  col("country", "Country"),
  col("region", "Region"),
  col("industry", "Industry"),
  col("sizeBand", "Size band"),
  col("businessLine", "Business line"),
  col("tags", "Campaign tags", false),
  col("status", "Status"),
  col("outcome", "Outcome"),
  col("meetingDate", "Meeting date"),
  col("lastTouch", "Last touch"),
  col("channel", "Channel"),
  col("ownerPic", "Owner / PIC"),
  col("nextAction", "Next action"),
  col("nextActionDue", "Next action due"),
  col("notes", "Notes"),
  col("sources", "Sources", false),
  col("dataFlags", "Data flag", false),
] as const satisfies readonly ColumnDef[];

type Ids<T extends readonly ColumnDef[]> = T[number]["id"];

export type AccountColumn = Ids<typeof ACCOUNT_COLUMNS>;
export type ProspectColumn = Ids<typeof PROSPECT_COLUMNS>;
/** Columns that cannot be sorted (SPEC §3.3: every column except Tags; lists have no order either). */
type Unsortable = "tags" | "sources" | "dataFlags";
export type AccountSort = Exclude<AccountColumn, Unsortable>;
export type ProspectSort = Exclude<ProspectColumn, Unsortable>;

const sortable = <T extends string>(cols: readonly ColumnDef[]) => cols.filter((c) => c.sortable).map((c) => c.id) as [T, ...T[]];

export const ACCOUNT_SORTS = sortable<AccountSort>(ACCOUNT_COLUMNS);
export const PROSPECT_SORTS = sortable<ProspectSort>(PROSPECT_COLUMNS);

/** Default columns (SPEC §3.3). "Next action (+ due)" is one cell: nextAction shows the due date. */
export const DEFAULT_ACCOUNT_COLUMNS: AccountColumn[] = [
  "company",
  "website",
  "country",
  "industry",
  "sizeBand",
  "status",
  "outcome",
  "tags",
  "prospectCount",
  "lastTouch",
  "nextAction",
];
export const DEFAULT_PROSPECT_COLUMNS: ProspectColumn[] = [
  "fullName",
  "title",
  "company",
  "seniority",
  "status",
  "outcome",
  "tags",
  "lastTouch",
  "nextAction",
  "email",
  "linkedin",
];

/** Saved column choice (services/preferences): known ids only, no duplicates. */
export const AccountColumns = z
  .array(z.enum(ACCOUNT_COLUMNS.map((c) => c.id) as [AccountColumn, ...AccountColumn[]]))
  .min(1)
  .max(ACCOUNT_COLUMNS.length)
  .refine((a) => new Set(a).size === a.length, "duplicate column");
export const ProspectColumns = z
  .array(z.enum(PROSPECT_COLUMNS.map((c) => c.id) as [ProspectColumn, ...ProspectColumn[]]))
  .min(1)
  .max(PROSPECT_COLUMNS.length)
  .refine((a) => new Set(a).size === a.length, "duplicate column");

// ---- filters ----

const pagination = {
  dir: dir.default("desc"),
  page: z.int().min(1).max(100_000).default(1),
  pageSize: z.int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
};

/** Accounts list and every dashboard number in account mode (PLAN M4 queries/accounts.ts). */
export const AccountFilter = z.strictObject({
  /** Account carries the tag, or one of its prospects does (EXISTS). `none` = no tag on either. */
  tags: tagValues.default([]),
  /** `none` = empty. */
  country: values.default([]),
  region: values.default([]),
  industry: values.default([]),
  segment: values.default([]),
  sizeBand: sizeBandValues.default([]),
  /** Rolled-up status. */
  status: z.array(z.enum(STATUSES)).max(STATUSES.length).default([]),
  outcome: z.array(z.enum(OUTCOMES)).max(OUTCOMES.length).default([]),
  businessLine: z.array(z.enum(BUSINESS_LINES)).max(BUSINESS_LINES.length).default([]),
  /** Company / website / account key. */
  q: text.optional(),
  // drill-down predicates
  /** Account without prospects (Review & data). */
  noProspects: flag,
  /** Industry empty (Review & data). */
  missingIndustry: flag,
  /** Carries this Data flag (Review & data, one number per flag). */
  dataFlag: text.optional(),
  /** Follow up now (SPEC §3.2b), account rows. */
  todo: flag,
  /** Dormant (SPEC §3.2e). */
  dormant: flag,
  /** Dormant groups: 90–180 days, more than 180, no last touch. */
  lastTouchBucket: z.enum(["90-180", "180+", NONE]).optional(),
  /** Open outcome and next_action_due < today. */
  overdue: flag,
  /** Open outcome and next_action_due = today. */
  dueToday: flag,
  /** Meeting/QL, outcome Open, last touch 31–90 days ago. */
  followUp: flag,
  /** A research entry (or a new source of one) in the last N days (PLAN M4). The dashboard uses 30. */
  researchWithinDays: z.int().min(1).max(365).optional(),
  /** Status Outreach or higher. */
  contacted: flag,
  campaignResult: CampaignResult.optional(),
  sort: z.enum(ACCOUNT_SORTS).default("status"),
  ...pagination,
});
export type AccountFilter = z.infer<typeof AccountFilter>;
export type AccountFilterInput = z.input<typeof AccountFilter>;

/** Prospects list and dashboard numbers in prospect mode (PLAN M4 queries/prospects.ts). */
export const ProspectFilter = z.strictObject({
  /** Prospect carries the tag, or its account does. `none` = neither has a tag. */
  tags: tagValues.default([]),
  // from the account
  country: values.default([]),
  region: values.default([]),
  industry: values.default([]),
  sizeBand: sizeBandValues.default([]),
  businessLine: z.array(z.enum(BUSINESS_LINES)).max(BUSINESS_LINES.length).default([]),
  // the prospect's own
  status: z.array(z.enum(STATUSES)).max(STATUSES.length).default([]),
  outcome: z.array(z.enum(OUTCOMES)).max(OUTCOMES.length).default([]),
  seniority: values.default([]),
  /** Name / email / title / company. */
  q: text.optional(),
  /** Follow up now (SPEC §3.2b), prospect rows. */
  todo: flag,
  overdue: flag,
  dueToday: flag,
  followUp: flag,
  contacted: flag,
  campaignResult: CampaignResult.optional(),
  sort: z.enum(PROSPECT_SORTS).default("status"),
  ...pagination,
});
export type ProspectFilter = z.infer<typeof ProspectFilter>;
export type ProspectFilterInput = z.input<typeof ProspectFilter>;

/** Shared dashboard filter bar (SPEC §3.2): campaign selector + tag, country/region, industry, business line. */
export const DashboardFilter = z.strictObject({
  /** Campaign selector: running campaigns (default), all, or one campaign. Not applied to the goals strip. */
  campaign: z.union([z.literal("running"), z.literal("all"), z.uuid()]).default("running"),
  tags: tagValues.default([]),
  country: values.default([]),
  region: values.default([]),
  industry: values.default([]),
  businessLine: z.array(z.enum(BUSINESS_LINES)).max(BUSINESS_LINES.length).default([]),
});
export type DashboardFilter = z.infer<typeof DashboardFilter>;

// ---- other tables and lists (SPEC §3.3 table) ----

/** Dashboard · Follow up now: priority (overdue first, due today, then oldest last touch), last touch, name. */
export const TodoQuery = z.strictObject({
  kind: z.enum(["all", "account", "prospect"]).default("all"),
  sort: z.enum(["priority", "lastTouch", "name"]).default("priority"),
  dir: dir.default("asc"),
});
export type TodoQuery = z.infer<typeof TodoQuery>;

export const CAMPAIGN_RESULT_SORTS = ["campaign", "inCampaign", "contacted", "meetings", "meetingRate", "ql", "qlRate"] as const;
/** Dashboard · campaign results and the Campaigns page. Default: In campaign, descending. */
export const CampaignResultsQuery = z.strictObject({
  dim: z.enum(["campaign", "country"]).default("campaign"),
  count: z.enum(["account", "prospect"]).default("account"),
  sort: z.enum(CAMPAIGN_RESULT_SORTS).default("inCampaign"),
  dir: dir.default("desc"),
});
export type CampaignResultsQuery = z.infer<typeof CampaignResultsQuery>;

/** Account detail · Prospects tab. */
export const DetailProspectsQuery = z.strictObject({
  status: z.array(z.enum(STATUSES)).max(STATUSES.length).default([]),
  sort: z.enum(["status", "lastTouch", "name"]).default("status"),
  dir: dir.default("desc"),
});
export type DetailProspectsQuery = z.infer<typeof DetailProspectsQuery>;

/** Users · All. */
export const UsersQuery = z.strictObject({
  role: z.array(z.enum(["admin", "viewer"])).max(2).default([]),
  status: z.array(z.enum(["pending", "approved", "disabled"])).max(3).default([]),
  sort: z.enum(["name", "role", "status", "lastSignIn"]).default("lastSignIn"),
  dir: dir.default("desc"),
});
export type UsersQuery = z.infer<typeof UsersQuery>;
