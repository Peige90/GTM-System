// Small hand-made Snapshots for engine unit tests (synthetic values only).
import type { EngineTable } from "../../src/domain/engine/index";
import type { Snapshot, SnapshotAccount, SnapshotProspect } from "../../src/domain/snapshot";
import type { Status } from "../../src/domain/vocab";

let n = 0;
const uuid = (kind: number) => `0000000${kind}-0000-4000-8000-${(++n).toString(16).padStart(12, "0")}`;

export function acc(fields: Record<string, string | null>, extra: Partial<SnapshotAccount> = {}): SnapshotAccount {
  const id = extra.id ?? uuid(1);
  return {
    id,
    key: extra.key ?? `k-${id.slice(-4)}`,
    seq: extra.seq ?? n,
    fields: { business_line: "GEM", account_type: "Direct client", outcome: "Not started", ...fields },
    ownStatus: (extra.ownStatus ?? "Target") as Status,
    status: (extra.status ?? extra.ownStatus ?? "Target") as Status,
    lastTouch: extra.lastTouch ?? fields.own_last_touch ?? null,
    sources: extra.sources ?? [],
    dataFlags: extra.dataFlags ?? [],
    lockedFields: extra.lockedFields ?? [],
    tags: extra.tags ?? [],
  };
}

export function pro(account: SnapshotAccount, fields: Record<string, string | null>, extra: Partial<SnapshotProspect> = {}): SnapshotProspect {
  const id = extra.id ?? uuid(2);
  return {
    id,
    key: extra.key ?? `p-${id.slice(-4)}`,
    accountId: account.id,
    seq: extra.seq ?? n,
    fields: { outcome: "Not started", ...fields },
    status: (extra.status ?? "Target") as Status,
    sources: extra.sources ?? [],
    dataFlags: extra.dataFlags ?? [],
    lockedFields: extra.lockedFields ?? [],
    tags: extra.tags ?? [],
  };
}

export function snap(parts: Partial<Snapshot>): Snapshot {
  return { dataVersion: 7, accounts: [], prospects: [], accountAliases: [], prospectAliases: [], reviews: [], conflicts: [], researchHashes: [], ...parts };
}

/** One CSV-like table: header row + rows of text, PY field mapping by header name. */
export function table(mapping: Record<string, string>, headers: string[], rows: (string | number | null)[][], sheet = ""): EngineTable {
  const m = new Map<number, string>();
  headers.forEach((h, i) => {
    if (mapping[h]) m.set(i, mapping[h]!);
  });
  return { sheet, headers, mapping: m, body: rows };
}

/** Header → PY alias field for the columns the tests use. */
export const MAP: Record<string, string> = {
  Company: "company",
  Website: "website",
  Country: "country",
  Industry: "industry",
  Segment: "segment",
  Employees: "employees",
  "Business line": "business_line",
  Type: "account_type",
  Location: "location",
  "Full name": "full_name",
  "First name": "first_name",
  "Last name": "last_name",
  Title: "title",
  Email: "email",
  LinkedIn: "linkedin",
  Phone: "phone",
  Status: "status",
  Owner: "owner",
  "Why now": "signal",
  "Outreach angle": "angle",
  "Next action": "next",
  Notes: "notes",
  Source: "source",
  "Last touch": "last_touch",
};
