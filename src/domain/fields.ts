// Column vocabulary: the workbook columns of gtm_merge.py (PY 379-391) and the
// app's field ids. A field id is the snake_case column name in gtm.accounts /
// gtm.prospects / gtm.deals; the ChangeSet, locked_fields and the migration use
// the same ids. Pure module: no I/O.

/** PY ACC_COLS (379), in workbook order. */
export const ACC_COLS = [
  "Account key",
  "Key phụ (đã gộp)",
  "Company",
  "Segment",
  "Website",
  "LinkedIn (company)",
  "Country",
  "Region",
  "City",
  "Industry",
  "Sub-segment",
  "Size band",
  "Employees (raw)",
  "Revenue (raw)",
  "Account type",
  "Business line",
  "Prior SmartDev history",
  "Campaign / List",
  "Status",
  "Outcome",
  "Priority / Tier",
  "Fit score (1-5)",
  "Owner / PIC",
  "# Prospects",
  "# Deals",
  "Deal value USD",
  "Channel / Lead source",
  "First touch",
  "Last touch",
  "Next action",
  "Why now / Signal",
  "Outreach angle",
  "Directory profile",
  "Notes",
  "History (dữ liệu khác nhau)",
  "Sources",
  "# Sources",
  "Data flag",
] as const;

/** PY PRO_COLS (384). */
export const PRO_COLS = [
  "Prospect key",
  "Account key",
  "Company",
  "Full name",
  "Title",
  "Seniority",
  "Buying role",
  "Email",
  "Phone",
  "LinkedIn",
  "Segment",
  "Country",
  "Industry",
  "Business line",
  "Status",
  "Outcome",
  "Meeting date",
  "Last touch",
  "Channel",
  "Owner / PIC",
  "Next action",
  "Notes",
  "History (dữ liệu khác nhau)",
  "Sources",
  "Data flag",
] as const;

/** PY DEAL_COLS (387). */
export const DEAL_COLS = [
  "Account key",
  "Company",
  "Deal ID",
  "Deal name",
  "Stage (HubSpot)",
  "Outcome",
  "Amount USD",
  "Project type",
  "Service",
  "Industry (HubSpot)",
  "Market",
  "Lead source",
  "Create date",
  "Close date",
  "Lost reason category",
  "Lost reason detail",
  "Owner",
  "Contact email",
  "Source",
] as const;

/** PY REVIEW_COLS (390), sheet "Cần kiểm tra". */
export const REVIEW_COLS = [
  "Loại",
  "Bản ghi A (giữ lại)",
  "Key A",
  "Bản ghi B (gộp vào A)",
  "Key B",
  "Lý do gợi ý",
  "Gộp? (Yes/No)",
  "Ngày phát hiện",
  "Trạng thái",
] as const;

/** PY LOG_COLS (391), sheet "Lịch sử gộp". */
export const LOG_COLS = [
  "Ngày chạy",
  "File",
  "Nguồn (LLM/tool)",
  "Số dòng đọc",
  "Account mới",
  "Account khớp",
  "Prospect mới",
  "Prospect khớp",
  "Cặp cần kiểm tra",
  "Dòng bỏ qua",
  "Ghi chú",
] as const;

/** Sheet "Sources" (PY 452-461, 1105-1112): two titled blocks. */
export const SOURCES_COLS = ["Source", "Loại", "Số dòng dùng", "Độ tin cậy", "Link", "Ghi chú"] as const;
export const EXCLUDED_COLS = ["File", "Lý do"] as const;
export const SOURCES_TITLE = "Nguồn đã gộp";
export const EXCLUDED_TITLE = "Nguồn KHÔNG gộp (và lý do)";

/** The six sheets DB.__init__ reads (PY 409-469). */
export const WORKBOOK_SHEETS = ["Accounts", "Prospects", "Deals", "Cần kiểm tra", "Lịch sử gộp", "Sources"] as const;

/** Column that M6 appends to the Prospects sheet for prospect tags (not in PRO_COLS). */
export const PROSPECT_TAGS_COL = "Campaign / List";

/** Status labels of "Cần kiểm tra" (PY 686-712). Dated ones are `Đã gộp (dd/mm/yyyy)` and `Giữ riêng (dd/mm/yyyy)`. */
export const REVIEW_STATUS_PENDING = "Chờ bạn chọn";
export const REVIEW_STATUS_MERGED_PREFIX = "Đã gộp";
export const REVIEW_STATUS_KEPT_PREFIX = "Giữ riêng";

export type FieldKind = "text" | "date" | "list" | "number";

export type FieldDef = {
  /** Field id = database column name. */
  id: string;
  /** Workbook column (PY). */
  excel: string;
  kind: FieldKind;
};

const f = (id: string, excel: string, kind: FieldKind = "text"): FieldDef => ({ id, excel, kind });

/**
 * Stored account fields. Not stored (PLAN §3.3): `# Prospects`, `# Deals`,
 * `Deal value USD`, `# Sources` (computed); `Key phụ (đã gộp)` (account_aliases);
 * `Campaign / List` (tags); `History (dữ liệu khác nhau)` (field_conflict events, D1).
 * `Status` and `Last touch` map to the account's own values; the rolled-up
 * `status` / `last_touch` columns are derived (rollup()).
 */
export const ACCOUNT_FIELDS = [
  f("account_key", "Account key"),
  f("company", "Company"),
  f("segment", "Segment"),
  f("website", "Website"),
  f("linkedin_company", "LinkedIn (company)"),
  f("country", "Country"),
  f("region", "Region"),
  f("city", "City"),
  f("industry", "Industry"),
  f("sub_segment", "Sub-segment"),
  f("size_band", "Size band"),
  f("employees_raw", "Employees (raw)"),
  f("revenue_raw", "Revenue (raw)"),
  f("account_type", "Account type"),
  f("business_line", "Business line"),
  f("prior_smartdev_history", "Prior SmartDev history"),
  f("own_status", "Status"),
  f("outcome", "Outcome"),
  f("priority_tier", "Priority / Tier"),
  f("fit_score", "Fit score (1-5)"),
  f("owner_pic", "Owner / PIC"),
  f("channel_lead_source", "Channel / Lead source"),
  f("first_touch", "First touch", "date"),
  f("own_last_touch", "Last touch", "date"),
  f("next_action", "Next action"),
  f("why_now_signal", "Why now / Signal"),
  f("outreach_angle", "Outreach angle"),
  f("directory_profile", "Directory profile"),
  f("notes", "Notes"),
  f("sources", "Sources", "list"),
  f("data_flags", "Data flag", "list"),
] as const satisfies readonly FieldDef[];

/** App-only account fields (no workbook column). */
export const ACCOUNT_APP_FIELDS = [f("next_action_due", "", "date")] as const;

/**
 * Stored prospect fields. Not stored: `Account key` (account_id FK), and the
 * columns copied from the account (Company, Segment, Country, Industry,
 * Business line; SPEC §2), `History` (events).
 */
export const PROSPECT_FIELDS = [
  f("prospect_key", "Prospect key"),
  f("full_name", "Full name"),
  f("title", "Title"),
  f("seniority", "Seniority"),
  f("buying_role", "Buying role"),
  f("email", "Email"),
  f("phone", "Phone"),
  f("linkedin", "LinkedIn"),
  f("status", "Status"),
  f("outcome", "Outcome"),
  f("meeting_date", "Meeting date", "date"),
  f("last_touch", "Last touch", "date"),
  f("channel", "Channel"),
  f("owner_pic", "Owner / PIC"),
  f("next_action", "Next action"),
  f("notes", "Notes"),
  f("sources", "Sources", "list"),
  f("data_flags", "Data flag", "list"),
] as const satisfies readonly FieldDef[];

export const PROSPECT_APP_FIELDS = [f("next_action_due", "", "date")] as const;

/** Deal fields (read-only in Phase 1). `Account key` / `Company` come from the account. */
export const DEAL_FIELDS = [
  f("deal_id", "Deal ID"),
  f("deal_name", "Deal name"),
  f("stage_hubspot", "Stage (HubSpot)"),
  f("outcome", "Outcome"),
  f("amount_usd", "Amount USD", "number"),
  f("project_type", "Project type"),
  f("service", "Service"),
  f("industry_hubspot", "Industry (HubSpot)"),
  f("market", "Market"),
  f("lead_source", "Lead source"),
  f("create_date", "Create date", "date"),
  f("close_date", "Close date", "date"),
  f("lost_reason_category", "Lost reason category"),
  f("lost_reason_detail", "Lost reason detail"),
  f("owner", "Owner"),
  f("contact_email", "Contact email"),
  f("source", "Source"),
] as const satisfies readonly FieldDef[];

export type AccountFieldId = (typeof ACCOUNT_FIELDS)[number]["id"] | (typeof ACCOUNT_APP_FIELDS)[number]["id"];
export type ProspectFieldId = (typeof PROSPECT_FIELDS)[number]["id"] | (typeof PROSPECT_APP_FIELDS)[number]["id"];

export const ACCOUNT_FIELD_IDS = [...ACCOUNT_FIELDS, ...ACCOUNT_APP_FIELDS].map((x) => x.id) as AccountFieldId[];
export const PROSPECT_FIELD_IDS = [...PROSPECT_FIELDS, ...PROSPECT_APP_FIELDS].map((x) => x.id) as ProspectFieldId[];

/**
 * Fields that can be locked (PLAN §3.4): every stored field except the key and
 * the list fields the engine only ever appends to (Sources, Data flag).
 */
export const ACCOUNT_LOCKABLE = ACCOUNT_FIELD_IDS.filter((id) => !["account_key", "sources", "data_flags"].includes(id));
export const PROSPECT_LOCKABLE = PROSPECT_FIELD_IDS.filter((id) => !["prospect_key", "sources", "data_flags"].includes(id));

/** Fields whose edit can change the natural key (PLAN M3b updateFields, D13). */
export const ACCOUNT_KEY_FIELDS = ["website", "company", "country"] as const satisfies readonly AccountFieldId[];
export const PROSPECT_KEY_FIELDS = ["linkedin", "email", "full_name"] as const satisfies readonly ProspectFieldId[];
