// Snapshot: the in-memory state the MergeEngine works on (PLAN M3a). Loaded by
// services in one REPEATABLE READ READ ONLY transaction together with
// data_version (M3b preview), in write_workbook order (D5: status desc, then
// company; prospects by account order, status desc, full name). Pure types.
//
// D5 ordering is done in TypeScript, never with SQL ORDER BY on text: sort by
// rolled-up status rank descending, then company lowercased compared by code
// point (PY 1017 sorts Python str), then `seq`. SQL collation differs between
// Neon and embedded Postgres and would make parity drift between environments.
import type { AccountFieldId, ProspectFieldId } from "./fields";
import type { ReviewDecision, Status } from "./vocab";

/** Field values as the engine sees them: text/date as string, empty as null; Sources and Data flag as lists. */
export type SnapshotValue = string | null;

export type SnapshotAccount = {
  id: string;
  key: string;
  seq: number;
  fields: Partial<Record<Exclude<AccountFieldId, "account_key" | "sources" | "data_flags">, SnapshotValue>>;
  ownStatus: Status;
  sources: string[];
  dataFlags: string[];
  lockedFields: string[];
  /** Tag names (PY "Campaign / List"). */
  tags: string[];
};

export type SnapshotProspect = {
  id: string;
  key: string;
  accountId: string;
  seq: number;
  fields: Partial<Record<Exclude<ProspectFieldId, "prospect_key" | "sources" | "data_flags">, SnapshotValue>>;
  status: Status;
  sources: string[];
  dataFlags: string[];
  lockedFields: string[];
  tags: string[];
};

export type SnapshotReview = {
  id: string;
  entity: "account" | "prospect";
  aId: string | null;
  bId: string | null;
  aKey: string;
  bKey: string;
  decision: ReviewDecision;
};

export type Snapshot = {
  dataVersion: number;
  accounts: SnapshotAccount[];
  prospects: SnapshotProspect[];
  accountAliases: { aliasKey: string; accountId: string }[];
  prospectAliases: { kind: "li" | "email"; value: string; prospectId: string }[];
  /** Pending and "No" reviews (PY skips pairs already answered No, 675). */
  reviews: SnapshotReview[];
  /** Existing field_conflict events, so identical conflicts are not written twice (D1). */
  conflicts: { accountId: string; prospectId: string | null; field: string; incoming: string; source: string }[];
  /** Existing research hashes per (account, prospect), so preview counts new research entries exactly (D15). */
  researchHashes: { accountId: string; prospectId: string | null; contentHash: string }[];
};
