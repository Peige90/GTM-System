// MergeEngine API (PLAN M3a). Signatures are fixed at G0b so services,
// queries and the B′ wrapper are written against them; the port of PY 472-956
// lands in G2. Until then every entry point throws NotImplementedError, and only
// this directory may do so. The engine is pure: it reads a Snapshot and returns a
// ChangeSet; it never touches the database, files or the network. It takes rows,
// not files (the MCP tool upsert_accounts_prospects calls ingestRecords directly).
import type { ChangeSet } from "../changeset";
import { NotImplementedError } from "../errors";
import type { Snapshot } from "../snapshot";
import type { Clock } from "../time";

/** One input row: header -> cell text, as read by reader.ts (port of read_table_rows, PY 347-373). */
export type RawRow = Readonly<Record<string, string>>;

/** Column index (header) -> canonical field of PY ALIASES (266-299), or `ignore`. */
export type ColumnMapping = Readonly<Record<string, string>>;

export type EngineContext = {
  snapshot: Snapshot;
  /** Source label written to Sources and notes (PY label, 891). */
  sourceLabel: string;
  clock: Clock;
  /** APP_TIMEZONE, for "today" in notes and review dates. */
  timeZone: string;
  /**
   * `standard`: PY ingest_file rules. `app-export`: D9 identity mapping for a file
   * the app exported (no notes fill, Deals sheet skipped, no research).
   */
  mode: "standard" | "app-export";
};

/** Port of ingest_file (PY 877-954) followed by finalize. */
export function ingestRecords(rows: readonly RawRow[], mapping: ColumnMapping, ctx: EngineContext): ChangeSet {
  void rows;
  void mapping;
  void ctx;
  throw new NotImplementedError("ingestRecords");
}

/** Port of finalize (PY 776-856) on the snapshot as is (migration fixed point, M2.6e). */
export function finalize(ctx: EngineContext): ChangeSet {
  void ctx;
  throw new NotImplementedError("finalize");
}

/** Review "Yes" (PY merge_accounts 714 / merge_prospects 753, then finalize). */
export function mergeRecords(entity: "account" | "prospect", keepId: string, dropId: string, reviewId: string | null, ctx: EngineContext): ChangeSet {
  void entity;
  void keepId;
  void dropId;
  void reviewId;
  void ctx;
  throw new NotImplementedError("mergeRecords");
}

/** D13 result of step 1 when the edit would collide with another record's key. */
export type KeyCollision = { kind: "key_collision"; withId: string; withLabel: string; dataVersion: number };

/**
 * updateFields step 1 / step 2 (D13): applies an intentional patch (locks the
 * fields) and runs finalize. Without `confirmMergeWith` a key collision returns
 * KeyCollision and nothing else; with it, the edited record is merged into
 * `confirmMergeWith` and the patch is re-applied to the kept record.
 */
export function editFields(
  entity: "account" | "prospect",
  id: string,
  patch: Readonly<Record<string, string | null>>,
  opts: { confirmMergeWith?: string },
  ctx: EngineContext,
): ChangeSet | KeyCollision {
  void entity;
  void id;
  void patch;
  void opts;
  void ctx;
  throw new NotImplementedError("editFields");
}

export type InvariantReport = {
  ok: boolean;
  /** Counts only; never keys or values (logged and shown in migrate output). */
  counts: Record<string, number>;
};

/** Engine invariants used by migrate-excel step (d) and scripts/check-invariants.ts. */
export function checkInvariants(snapshot: Snapshot): InvariantReport {
  void snapshot;
  throw new NotImplementedError("checkInvariants");
}
