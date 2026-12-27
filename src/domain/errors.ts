// Domain error codes. Messages and details never carry data values (names,
// emails, keys, cell contents): they end up in logs, `import_batches.error_code`
// and API responses (PLAN §3.3, §6-2).

export const ERROR_CODES = {
  /** Caller is not allowed (viewer calling a write service, P-4). */
  FORBIDDEN: "FORBIDDEN",
  UNAUTHENTICATED: "UNAUTHENTICATED",
  NOT_FOUND: "NOT_FOUND",
  /** Input failed validation (Zod). Details list field paths only. */
  VALIDATION: "VALIDATION",
  /** D13 step 1: the edit would collide with another record's key. */
  KEY_COLLISION: "KEY_COLLISION",
  /** D13 step 2: data_version changed since step 1. */
  STALE: "STALE",
  /** Import commit: data_version changed since preview; a new summary was stored (P-3). */
  STALE_PREVIEW: "STALE_PREVIEW",
  /** A deferred unique key (account_key / prospect_key) collided at COMMIT (23505). */
  DUPLICATE_KEY: "DUPLICATE_KEY",
  /** An alias already belongs to another record; a review was created instead (§3.3). */
  ALIAS_CONFLICT: "ALIAS_CONFLICT",
  INVARIANT_VIOLATION: "INVARIANT_VIOLATION",
  /** Upload larger than 4 MB. */
  IMPORT_TOO_LARGE: "IMPORT_TOO_LARGE",
  /** Upload with more than 5,000 rows. */
  IMPORT_TOO_MANY_ROWS: "IMPORT_TOO_MANY_ROWS",
  /** This admin already holds the maximum number of staged imports. */
  IMPORT_TOO_MANY_STAGED: "IMPORT_TOO_MANY_STAGED",
  /** No header row with a company column (PY 879-881). */
  IMPORT_NO_HEADER: "IMPORT_NO_HEADER",
  IMPORT_UNREADABLE: "IMPORT_UNREADABLE",
  /** The batch is not in the state the operation needs (e.g. commit of an expired batch). */
  BATCH_STATE: "BATCH_STATE",
  /** Users page: the last approved admin cannot be disabled, demoted or deleted. */
  LAST_ADMIN: "LAST_ADMIN",
  /** Users page: an admin cannot disable, demote or set a temporary password for themselves (G4 security S3). */
  SELF_CHANGE: "SELF_CHANGE",
  /** Source workbook / PY file SHA-256 differs from the pinned value (PLAN §1). */
  SOURCE_MISMATCH: "SOURCE_MISMATCH",
  /** Production import before migrate-excel (with its G-PII check) has run there (build plan §3.4, G3). */
  PII_GATE: "PII_GATE",
  /** A destructive script refused to run on this environment label (M2.1). */
  ENVIRONMENT_REFUSED: "ENVIRONMENT_REFUSED",
  /** The same user already has an export running (gate G5 security S1: one at a time). */
  BUSY: "BUSY",
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;

/** Safe detail values: identifiers, counts and field names only. */
export type ErrorDetails = Record<string, string | number | boolean | null | readonly (string | number)[]>;

export class DomainError extends Error {
  readonly code: ErrorCode;
  readonly details: ErrorDetails;
  constructor(code: ErrorCode, message: string, details: ErrorDetails = {}) {
    super(message);
    this.name = "DomainError";
    this.code = code;
    this.details = details;
  }
}

export function isDomainError(e: unknown, code?: ErrorCode): e is DomainError {
  return e instanceof DomainError && (code === undefined || e.code === code);
}
