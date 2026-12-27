// Core of scripts/migrate-excel.ts (PLAN M2, D10: a direct loader, not DB.__init__).
// Reads the six sheets like PY's read_sheet_table (header row 1, s() headers,
// empty rows skipped; data_only=False, so a formula cell reads as its formula),
// runs the preflight (counts only), loads everything in ONE transaction in
// write_workbook order (seq = sheet row), and self-checks before COMMIT:
//   (a) counts, (b) field_conflict events / Sources rows / batches, (c) every
//   field of every account, prospect and deal re-read from the workbook,
//   (d) check-invariants, (e) the engine's fixed point: a non-empty finalize
//   ChangeSet is applied as the batch "Migration normalization", then (d) again.
// A dry run rolls back at the end. Output is counts only (scripts/lib/diagnostics.ts).
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import ExcelJS from "exceljs";
import type { PoolClient } from "pg";
import { checkInvariants, finalize } from "../../src/domain/engine/index";
import { isEmptyChangeSet } from "../../src/domain/changeset";
import {
  ACCOUNT_FIELDS,
  DEAL_FIELDS,
  EXCLUDED_COLS,
  LOG_COLS,
  PROSPECT_FIELDS,
  PROSPECT_TAGS_COL,
  REVIEW_STATUS_KEPT_PREFIX,
  REVIEW_STATUS_MERGED_PREFIX,
  REVIEW_STATUS_PENDING,
  SOURCES_COLS,
  WORKBOOK_SHEETS,
  type FieldDef,
} from "../../src/domain/fields";
import { accountKey, prospectKey } from "../../src/domain/keys";
import { loadXlsx } from "../../src/domain/xlsx";
import { type Cell, num, pyFloat, s, todate } from "../../src/domain/normalize";
import { DEFAULT_TIMEZONE, wallTimeInZone } from "../../src/domain/time";
import { TEXT_MAX, actors, events as E, parseHistoryLine, sourceLabels, type TimelineEventInput } from "../../src/domain/timeline";
import { OUTCOMES, STATUSES, type Status } from "../../src/domain/vocab";
import { createDb } from "../../src/server/db/safe-db";
import * as schema from "../../src/server/db/schema";
import { applyChangeSet, insertEvents } from "../../src/server/services/apply";
import type { Tx } from "../../src/server/services/context";
import { recomputeRollup } from "../../src/server/services/rollup";
import { loadSnapshot } from "../../src/server/services/snapshot";
import { invariantReport } from "./invariants";
import { businessRestorePlan } from "./restore-sql";
import { BUSINESS_TABLES } from "../../src/server/db/table-groups";

export const HISTORY_COL = "History (dữ liệu khác nhau)";
export const KEY_ALIAS_COL = "Key phụ (đã gộp)";
export const TAGS_COL = "Campaign / List";
/** llm_source of the batch row every migrate-excel run writes (app import gate in production, ingest.ts). */
export const MIGRATE_MARKER = "migrate-excel";
export const NORMALIZATION_NOTE = "Migration normalization";

export type SheetTable = { headers: string[]; rows: Record<string, Cell>[] };
export type Workbook = { sheets: Map<string, SheetTable>; sourcesGrid: Cell[][]; formulaCells: number; formulaColumns: Map<string, number>; sheetNames: string[] };

function cellOf(v: ExcelJS.CellValue, onFormula: () => void): Cell {
  if (v === null || v === undefined) return null;
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean" || v instanceof Date) return v;
  const o = v as unknown as Record<string, unknown>;
  if (Array.isArray(o.richText)) return (o.richText as { text: string }[]).map((t) => t.text).join("");
  if (typeof o.formula === "string" || typeof o.sharedFormula === "string") {
    onFormula();
    return `=${(o.formula ?? o.sharedFormula) as string}`;
  }
  if (typeof o.text === "string") return o.text;
  if (typeof o.error === "string") return o.error;
  return null;
}

/** All sheets as grids (exceljs, non-streaming load). */
export async function readWorkbook(buf: Uint8Array): Promise<Workbook> {
  const wb = await loadXlsx(buf);
  let formulaCells = 0;
  const formulaColumns = new Map<string, number>();
  const grids = new Map<string, Cell[][]>();
  wb.eachSheet((ws) => {
    const grid: Cell[][] = [];
    for (let r = 1; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const cells: Cell[] = [];
      for (let c = 1; c <= row.cellCount; c++) {
        cells.push(
          cellOf(row.getCell(c).value, () => {
            formulaCells++;
            const k = `${ws.name}\u0000${s(grid[0]?.[c - 1] ?? null)}`;
            formulaColumns.set(k, (formulaColumns.get(k) ?? 0) + 1);
          }),
        );
      }
      grid.push(cells);
    }
    grids.set(ws.name, grid);
  });
  const sheets = new Map<string, SheetTable>();
  for (const [name, grid] of grids) {
    if (name === "Sources") continue;
    // PY read_sheet_table (397).
    const hdr = (grid[0] ?? []).map((h) => s(h));
    const rows: Record<string, Cell>[] = [];
    for (const r of grid.slice(1)) {
      if (!r.some((x) => s(x))) continue;
      const o: Record<string, Cell> = {};
      hdr.forEach((h, i) => {
        if (h) o[h] = i < r.length ? r[i] : null;
      });
      rows.push(o);
    }
    sheets.set(name, { headers: hdr.filter((h) => h), rows });
  }
  return { sheets, sourcesGrid: grids.get("Sources") ?? [], formulaCells, formulaColumns, sheetNames: [...grids.keys()] };
}

const sheet = (wb: Workbook, name: string): SheetTable => wb.sheets.get(name) ?? { headers: [], rows: [] };

// ---------------------------------------------------------------- preflight (counts only)

export type Preflight = Record<string, number>;
const isStatus = (v: string): v is Status => (STATUSES as readonly string[]).includes(v);
const isOutcome = (v: string) => (OUTCOMES as readonly string[]).includes(v);

/**
 * Build plan G3 preflight, before the transaction, after PY's s(): Status / Outcome
 * outside the vocabulary, date cells todate() cannot read, Amount cells num()
 * cannot read (per column), plus what the load would trip on. A non-zero
 * `blocking*` count stops the real dry run (the user decides).
 */
export function preflight(wb: Workbook): Preflight {
  const out: Preflight = {};
  const add = (k: string, n = 1) => (out[k] = (out[k] ?? 0) + n);
  const check = (sheetName: string, prefix: string, rows: Record<string, Cell>[]) => {
    for (const r of rows) {
      const st = s(r.Status);
      if (st && !isStatus(st)) add(`blocking_${prefix}_status_out_of_vocab`);
      const oc = s(r.Outcome);
      if (oc && !isOutcome(oc)) add(`blocking_${prefix}_outcome_out_of_vocab`);
      for (const f of [...ACCOUNT_FIELDS, ...PROSPECT_FIELDS, ...DEAL_FIELDS]) {
        if (!(f.excel in r)) continue;
        const v = r[f.excel];
        if (f.kind === "date" && s(v) && todate(v) === null) add(`blocking_${prefix}_${f.id}_unreadable_date`);
        if (f.kind === "number" && s(v) && typeof v !== "number" && pyFloat(s(v)) === null) add(`blocking_${prefix}_${f.id}_unreadable_number`);
        if (typeof v === "string" && v.length > TEXT_MAX) add(`blocking_${prefix}_over_text_max`);
      }
    }
    void sheetName;
  };
  // All six sheets DB.__init__ reads must be there: a missing one would load 0 rows silently.
  for (const name of WORKBOOK_SHEETS) if (!wb.sheetNames.includes(name)) add(`blocking_missing_sheet_${WORKBOOK_SHEETS.indexOf(name) + 1}`);
  const acc = sheet(wb, "Accounts").rows;
  const pro = sheet(wb, "Prospects").rows;
  const deals = sheet(wb, "Deals").rows;
  check("Accounts", "accounts", acc);
  check("Prospects", "prospects", pro);
  check("Deals", "deals", deals);
  const keys = acc.map((a) => s(a["Account key"]));
  const keySet = new Set(keys);
  out.blocking_accounts_duplicate_key = keys.length - keySet.size;
  out.accounts_empty_key = keys.filter((k) => !k).length;
  const pkeys = pro.map((p) => s(p["Prospect key"]));
  out.blocking_prospects_duplicate_key = pkeys.filter((k) => k).length - new Set(pkeys.filter((k) => k)).size;
  out.prospects_empty_key = pkeys.filter((k) => !k).length;
  out.blocking_prospects_orphan = pro.filter((p) => !keySet.has(s(p["Account key"]))).length;
  out.blocking_deals_orphan = deals.filter((d) => !keySet.has(s(d["Account key"]))).length;
  const dealIds = deals.map((d) => s(d["Deal ID"])).filter((x) => x);
  out.blocking_deals_duplicate_id = dealIds.length - new Set(dealIds).size;
  out.formula_cells = wb.formulaCells;
  // Formula cells per column, named only when the column is a known workbook column (constants, never data).
  const known = new Set<string>([...ACCOUNT_FIELDS, ...PROSPECT_FIELDS, ...DEAL_FIELDS].map((f) => f.excel).concat(["# Prospects", "# Deals", "Deal value USD", "# Sources", HISTORY_COL, KEY_ALIAS_COL, TAGS_COL, "Account key", "Company"]));
  const stored = new Set<string>([...ACCOUNT_FIELDS, ...PROSPECT_FIELDS, ...DEAL_FIELDS].map((f) => f.excel).concat([HISTORY_COL, KEY_ALIAS_COL, TAGS_COL]));
  for (const [k, n] of wb.formulaColumns) {
    const [sh, col] = k.split("\u0000") as [string, string];
    const slug = (x: string) => x.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/gi, "d").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || "x";
    const name = known.has(col) ? `${slug(sh)}_${slug(col)}` : `${slug(sh).slice(0, 20)}_other`;
    add(`formula_${stored.has(col) ? "stored" : "computed"}_${name}`.slice(0, 64), n);
  }
  for (const k of Object.keys(out)) if (out[k] === 0 && !k.startsWith("blocking_")) delete out[k];
  for (const k of Object.keys(out)) if (out[k] === 0) delete out[k];
  return out;
}

export const blockingCount = (p: Preflight): number => Object.entries(p).filter(([k]) => k.startsWith("blocking_")).reduce((n, [, v]) => n + v, 0);

// ---------------------------------------------------------------- load

const text = (v: Cell): string | null => s(v) || null;
const list = (v: Cell): string[] => s(v).split(";").map((x) => x.trim()).filter((x) => x);
function valueOf(f: FieldDef, v: Cell): string | string[] | null {
  if (f.kind === "list") return list(v);
  if (f.kind === "date") return todate(v);
  if (f.kind === "number") return s(v) ? String(num(v)) : null;
  return text(v);
}
const camel = (id: string) => id.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

export type LoadCounts = Record<string, number>;

export type MigrateOptions = {
  /** Expected counts (check a); a mismatch fails the run. */
  expected?: Partial<Record<"accounts" | "prospects" | "deals" | "dealsWithoutId" | "pendingReviews" | "tags" | "fieldConflicts" | "batches", number>>;
  dryRun: boolean;
  /** Empty the business tables first, inside the same transaction (local/test only; the CLI checks the label). */
  reset?: boolean;
  at: Date;
  /** Note on the marker batch (production: the G-PII choice). */
  markerNote?: string;
  /** APP_TIMEZONE: PY writes "Ngày chạy" as local "YYYY-MM-DD HH:MM" (default Asia/Ho_Chi_Minh). */
  tz?: string;
};

/**
 * "Ngày chạy" of a merge-log row: a date cell as is; PY's text "YYYY-MM-DD HH:MM" (main, 1191) as that wall time
 * in APP_TIMEZONE, so the recovery file (M6) writes the same text back (gate G5 C4); a bare date at local midnight.
 */
export function logRunAt(v: Cell, tz: string): Date | null {
  if (v instanceof Date) return v;
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}):(\d{2})/.exec(s(v));
  if (m) return wallTimeInZone(m[1]!, Number(m[2]), Number(m[3]), tz);
  const d = todate(v);
  return d ? wallTimeInZone(d, 0, 0, tz) : null;
}

export type MigrateResult = { counts: LoadCounts; checks: Record<string, number>; normalization: Record<string, number>; ok: boolean };

class Rollback extends Error {}

/** Loads the workbook in one transaction on `client` (owner). Throws on a failed self-check (rolled back). */
export async function migrateWorkbook(client: PoolClient, wb: Workbook, opts: MigrateOptions): Promise<MigrateResult> {
  const db = createDb(client);
  let result: MigrateResult | null = null;
  try {
    await db.transaction(async (tx) => {
      if (opts.reset) await tx.execute(sql.raw(businessRestorePlan().truncate));
      // Every business table must be empty, except the goals seeded before the cutover (G7 bootstrap: seed-goals).
      const tables = BUSINESS_TABLES.filter((x) => x !== "goals" && x !== "goal_audit");
      const { rows } = await tx.execute<{ n: number }>(sql.raw(`SELECT (${tables.map((x) => `(SELECT count(*) FROM gtm.${x})`).join(" + ")})::int AS n`));
      if (rows[0]!.n > 0) throw new Error("gtm.accounts is not empty: business tables already hold rows (use --reset --confirm on a local database).");
      result = await load(tx, wb, opts);
      if (!result.ok || opts.dryRun) throw new Rollback("rollback");
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return result!;
}

async function load(tx: Tx, wb: Workbook, opts: MigrateOptions): Promise<MigrateResult> {
  const counts: LoadCounts = {};
  const mig = { actor: actors.migration, sourceLabel: sourceLabels.migration, at: opts.at };
  const evRows: TimelineEventInput[] = [];
  const accRows = sheet(wb, "Accounts").rows;
  const proRows = sheet(wb, "Prospects").rows;
  const dealRows = sheet(wb, "Deals").rows;

  // Accounts (seq = sheet order = write_workbook order, PY 1017).
  const accIdOfKey = new Map<string, string>();
  const accounts = accRows.map((r, i) => {
    const id = randomUUID();
    const key = s(r["Account key"]) || accountKey(r as Record<string, Cell>);
    accIdOfKey.set(key, id);
    const row: Record<string, unknown> = { id, accountKey: key, seq: i + 1 };
    for (const f of ACCOUNT_FIELDS) if (f.id !== "account_key") row[camel(f.id)] = valueOf(f, r[f.excel] ?? null);
    const own = s(r.Status);
    row.ownStatus = isStatus(own) ? own : "Target";
    row.status = row.ownStatus;
    row.outcome = text(r.Outcome);
    return row;
  });
  const aliasRows: { aliasKey: string; accountId: string; reason: string }[] = [];
  const tagNames = new Set<string>();
  const accountTagPairs: [string, string][] = [];
  accRows.forEach((r, i) => {
    const id = accounts[i]!.id as string;
    for (const al of list(r[KEY_ALIAS_COL] ?? null)) aliasRows.push({ aliasKey: al, accountId: id, reason: "migration" });
    for (const t of list(r[TAGS_COL] ?? null)) {
      tagNames.add(t);
      accountTagPairs.push([id, t]);
    }
  });
  const prospects = proRows.map((r, i) => {
    const id = randomUUID();
    const accountId = accIdOfKey.get(s(r["Account key"]))!;
    const row: Record<string, unknown> = { id, accountId, seq: i + 1 };
    for (const f of PROSPECT_FIELDS) if (f.id !== "prospect_key") row[camel(f.id)] = valueOf(f, r[f.excel] ?? null);
    const st = s(r.Status);
    row.status = isStatus(st) ? st : "Target";
    row.outcome = text(r.Outcome);
    row.prospectKey = s(r["Prospect key"]) || prospectKey(r as Record<string, Cell>, s(r["Account key"]));
    return row;
  });
  const prospectTagPairs: [string, string][] = [];
  const hasProspectTags = sheet(wb, "Prospects").headers.includes(PROSPECT_TAGS_COL);
  if (hasProspectTags) {
    proRows.forEach((r, i) => {
      for (const t of list(r[PROSPECT_TAGS_COL] ?? null)) {
        tagNames.add(t);
        prospectTagPairs.push([prospects[i]!.id as string, t]);
      }
    });
  }
  const deals = dealRows.map((r, i) => {
    const row: Record<string, unknown> = { accountId: accIdOfKey.get(s(r["Account key"]))!, seq: i + 1 };
    for (const f of DEAL_FIELDS) row[camel(f.id)] = valueOf(f, r[f.excel] ?? null);
    return row;
  });

  const chunk = async <T>(rows: T[], fn: (part: T[]) => Promise<unknown>) => {
    for (let i = 0; i < rows.length; i += 500) await fn(rows.slice(i, i + 500));
  };
  await chunk(accounts, (p) => tx.insert(schema.accounts).values(p as (typeof schema.accounts.$inferInsert)[]));
  await chunk(prospects, (p) => tx.insert(schema.prospects).values(p as (typeof schema.prospects.$inferInsert)[]));
  await chunk(deals, (p) => tx.insert(schema.deals).values(p as (typeof schema.deals.$inferInsert)[]));
  await chunk(aliasRows, (p) => tx.insert(schema.accountAliases).values(p));
  const tagId = new Map<string, string>();
  for (const name of [...tagNames].sort()) {
    const id = randomUUID();
    tagId.set(name, id);
  }
  await chunk([...tagId].map(([name, id]) => ({ id, name })), (p) => tx.insert(schema.campaignTags).values(p));
  await chunk(
    accountTagPairs.map(([accountId, t]) => ({ accountId, tagId: tagId.get(t)! })),
    (p) => tx.insert(schema.accountTags).values(p).onConflictDoNothing(),
  );
  await chunk(
    prospectTagPairs.map(([prospectId, t]) => ({ prospectId, tagId: tagId.get(t)! })),
    (p) => tx.insert(schema.prospectTags).values(p).onConflictDoNothing(),
  );

  // Events: `created` for every record, one field_conflict per History line (D1).
  let conflicts = 0;
  accounts.forEach((a, i) => {
    evRows.push(E.created(mig, { accountId: a.id as string }, { status: a.ownStatus as Status }));
    for (const line of s(accRows[i]![HISTORY_COL]).split("\n").filter((x) => x.trim())) {
      evRows.push(E.fieldConflict(mig, { accountId: a.id as string }, parseHistoryLine(line)));
      conflicts++;
    }
  });
  prospects.forEach((p, i) => {
    const t = { accountId: p.accountId as string, prospectId: p.id as string };
    evRows.push(E.created(mig, t, { status: p.status as Status }));
    for (const line of s(proRows[i]![HISTORY_COL]).split("\n").filter((x) => x.trim())) {
      evRows.push(E.fieldConflict(mig, t, parseHistoryLine(line)));
      conflicts++;
    }
  });
  await insertEvents(tx, evRows);

  // Reviews (M2.4): pending / Đã gộp → yes / Giữ riêng → no. A pending row whose keys do not
  // both resolve is skipped and counted; a decided one keeps the ids that resolve (history).
  const proIdOfKey = new Map(prospects.map((p) => [p.prospectKey as string, p.id as string]));
  const aliasOwner = new Map(aliasRows.map((a) => [a.aliasKey, a.accountId]));
  let reviewsSkipped = 0;
  const reviewRows: (typeof schema.mergeReviews.$inferInsert)[] = [];
  for (const r of sheet(wb, "Cần kiểm tra").rows) {
    const kind = s(r["Loại"]).toLowerCase() === "prospect" ? "prospect" : "account";
    const st = s(r["Trạng thái"]);
    const decision = st === REVIEW_STATUS_PENDING ? "pending" : st.startsWith(REVIEW_STATUS_MERGED_PREFIX) ? "yes" : st.startsWith(REVIEW_STATUS_KEPT_PREFIX) ? "no" : null;
    const ka = s(r["Key A"]);
    const kb = s(r["Key B"]);
    const resolve = (k: string) => (kind === "account" ? (accIdOfKey.get(k) ?? aliasOwner.get(k) ?? null) : (proIdOfKey.get(k) ?? null));
    const a = resolve(ka);
    const b = resolve(kb);
    if (decision === null || !ka || !kb || (decision === "pending" && (!a || !b)) || (a !== null && a === b)) {
      reviewsSkipped++;
      continue;
    }
    const detected = r["Ngày phát hiện"];
    reviewRows.push({
      kind,
      decision,
      reason: text(r["Lý do gợi ý"]),
      detectedAt: detected instanceof Date ? detected : opts.at,
      decidedAt: decision === "pending" ? null : opts.at,
      ...(kind === "account" ? { aAccountId: a, bAccountId: b } : { aProspectId: a, bProspectId: b }),
      aKey: ka,
      bKey: kb,
      aLabel: s(r["Bản ghi A (giữ lại)"]).slice(0, 1000),
      bLabel: s(r["Bản ghi B (gộp vào A)"]).slice(0, 1000),
    });
  }
  let reviewsDuplicate = 0;
  for (const r of reviewRows) {
    const res = await tx.insert(schema.mergeReviews).values(r).onConflictDoNothing().returning({ id: schema.mergeReviews.id });
    if (!res.length) reviewsDuplicate++;
  }

  // "Lịch sử gộp" → committed batches; Sources sheet → sources (M2.5).
  const logRows = sheet(wb, "Lịch sử gộp").rows;
  for (const [i, r] of logRows.entries()) {
    const runAt = logRunAt(r[LOG_COLS[0]] ?? null, opts.tz ?? DEFAULT_TIMEZONE);
    const n = (c: string) => (s(r[c]) ? Math.trunc(num(r[c])) : null);
    await tx.insert(schema.importBatches).values({
      status: "committed",
      runAt,
      fileName: text(r[LOG_COLS[1]]),
      llmSource: text(r[LOG_COLS[2]]),
      rowsRead: n(LOG_COLS[3]),
      accountsNew: n(LOG_COLS[4]),
      accountsMatched: n(LOG_COLS[5]),
      prospectsNew: n(LOG_COLS[6]),
      prospectsMatched: n(LOG_COLS[7]),
      reviewPairs: n(LOG_COLS[8]),
      rowsSkipped: n(LOG_COLS[9]),
      note: text(r[LOG_COLS[10]]),
      sourceLabel: sourceLabels.migration,
      // Sheet order among rows of the same minute (the recovery file lists by run time, then this).
      createdAt: new Date(opts.at.getTime() + i),
    });
  }
  let mode: "source" | "excluded" | null = null;
  const sourceRows: (typeof schema.sources.$inferInsert)[] = [];
  for (const raw of wb.sourcesGrid) {
    const r = raw.map((x) => s(x));
    if (r[0] === SOURCES_COLS[0] && r[1] === SOURCES_COLS[1]) {
      mode = "source";
      continue;
    }
    if (r[0] === EXCLUDED_COLS[0] && r[1] === EXCLUDED_COLS[1]) {
      mode = "excluded";
      continue;
    }
    if (!r.some((x) => x) || (r[0] ?? "").startsWith("Nguồn")) continue;
    const seq = sourceRows.length + 1;
    if (mode === "source") sourceRows.push({ kind: "source", name: r[0] ?? "", type: r[1] || null, rowsUsed: r[2] || null, trust: r[3] || null, link: r[4] || null, note: r[5] || null, seq });
    else if (mode === "excluded") sourceRows.push({ kind: "excluded", name: r[0] ?? "", reason: r[1] || null, seq });
  }
  if (sourceRows.length) await tx.insert(schema.sources).values(sourceRows);
  await tx.insert(schema.importBatches).values({ status: "committed", runAt: opts.at, fileName: null, llmSource: MIGRATE_MARKER, note: opts.markerNote ?? MIGRATE_MARKER, sourceLabel: sourceLabels.migration });
  await recomputeRollup(tx, accounts.map((a) => a.id as string));

  Object.assign(counts, {
    accounts: accounts.length,
    prospects: prospects.length,
    deals: deals.length,
    dealsWithoutId: deals.filter((d) => !d.dealId).length,
    aliases: aliasRows.length,
    tags: tagId.size,
    accountTags: accountTagPairs.length,
    prospectTags: prospectTagPairs.length,
    fieldConflicts: conflicts,
    events: evRows.length,
    reviewsLoaded: reviewRows.length - reviewsDuplicate,
    pendingReviews: reviewRows.filter((r) => r.decision === "pending").length - reviewsDuplicate,
    reviewsSkipped,
    reviewsDuplicate,
    batches: logRows.length,
    sources: sourceRows.filter((x) => x.kind === "source").length,
    sourcesExcluded: sourceRows.filter((x) => x.kind === "excluded").length,
  });

  // ---- self-checks
  const checks: Record<string, number> = {};
  for (const [k, v] of Object.entries(opts.expected ?? {})) if (counts[k] !== v) checks[`a_count_${k}`] = 1;
  const db = await tx.execute<{ fc: number; src: number; b: number }>(sqlCounts);
  const c0 = db.rows[0]!;
  if (c0.fc !== conflicts) checks.b_field_conflict_events = 1;
  if (c0.src !== sourceRows.length) checks.b_sources_rows = 1;
  if (c0.b !== logRows.length) checks.b_batches = 1;
  Object.assign(checks, prefixed("c_", await compareFields(tx, wb, accIdOfKey, hasProspectTags)));
  const inv1 = await invariantReport(tx);
  for (const [k, v] of Object.entries(inv1.failures)) if (v) checks[`d_${k}`] = v;

  // (e) fixed point of finalize.
  const snapshot = await loadSnapshot(tx);
  const cs = finalize({ snapshot, sourceLabel: sourceLabels.migration, clock: { now: () => opts.at }, timeZone: "UTC", mode: "standard" });
  const normalization: Record<string, number> = {};
  if (!isEmptyChangeSet(cs)) {
    const [batch] = await tx
      .insert(schema.importBatches)
      .values({ status: "committed", runAt: opts.at, llmSource: MIGRATE_MARKER, note: NORMALIZATION_NOTE, sourceLabel: sourceLabels.migration })
      .returning({ id: schema.importBatches.id });
    const applied = await applyChangeSet(tx, cs, { actor: actors.migration, sourceLabel: sourceLabels.migration, importBatchId: batch!.id, at: opts.at });
    Object.assign(normalization, { accountUpdates: cs.accounts.update.length, prospectUpdates: cs.prospects.update.length, merges: cs.merges.length, aliases: cs.aliases.account.length + cs.aliases.prospect.length, reviews: cs.reviews.create.length, events: applied.counts.events });
    const again = finalize({ snapshot: await loadSnapshot(tx), sourceLabel: sourceLabels.migration, clock: { now: () => opts.at }, timeZone: "UTC", mode: "standard" });
    if (!isEmptyChangeSet(again)) checks.e_not_fixed_point = 1;
    const inv2 = await invariantReport(tx);
    for (const [k, v] of Object.entries(inv2.failures)) if (v) checks[`e_${k}`] = v;
  }
  const engineInv = checkInvariants(await loadSnapshot(tx));
  if (!engineInv.ok) checks.d_engine_invariants = 1;
  return { counts, checks, normalization, ok: Object.values(checks).every((v) => v === 0) };
}

const sqlCounts = sql`SELECT
  (SELECT count(*)::int FROM gtm.timeline_events WHERE type = 'field_conflict') AS fc,
  (SELECT count(*)::int FROM gtm.sources) AS src,
  (SELECT count(*)::int FROM gtm.import_batches WHERE llm_source IS DISTINCT FROM ${MIGRATE_MARKER}) AS b`;

const prefixed = (p: string, o: Record<string, number>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [`${p}${k}`, v]));

/**
 * (c) Every field of every account, prospect and deal against the workbook
 * (Status / Last touch against own_status / own_last_touch). Returns mismatch
 * counts per field id (zero counts omitted).
 */
async function compareFields(tx: Tx, wb: Workbook, accIdOfKey: Map<string, string>, prospectTags: boolean): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  const miss = (k: string) => (out[k] = (out[k] ?? 0) + 1);
  const cmp = (prefix: string, defs: readonly FieldDef[], expectRow: Record<string, Cell>, dbRow: Record<string, unknown>, skip: Set<string>) => {
    for (const f of defs) {
      if (skip.has(f.id)) continue;
      let want = valueOf(f, expectRow[f.excel] ?? null);
      let got = dbRow[f.id] as unknown;
      if (f.id === "own_status" || f.id === "status") want = isStatus(s(expectRow.Status)) ? s(expectRow.Status) : "Target";
      if (f.kind === "number") {
        want = want === null ? null : String(Number(want));
        got = got === null ? null : String(Number(got));
      }
      if (JSON.stringify(want ?? null) !== JSON.stringify(got ?? null)) miss(`${prefix}_${f.id}`);
    }
  };
  const dateCols = (defs: readonly FieldDef[], alias: string) => defs.map((f) => (f.kind === "date" ? `${alias}.${f.id}::text AS ${f.id}` : f.kind === "number" ? `${alias}.${f.id}::text AS ${f.id}` : `${alias}.${f.id}`)).join(", ");
  const accDb = await tx.execute<Record<string, unknown>>(sql.raw(`SELECT a.account_key, ${dateCols(ACCOUNT_FIELDS.filter((f) => f.id !== "account_key"), "a")} FROM gtm.accounts a`));
  const accByKey = new Map(accDb.rows.map((r) => [String(r.account_key), r]));
  for (const r of sheet(wb, "Accounts").rows) {
    const key = s(r["Account key"]) || accountKey(r as Record<string, Cell>);
    const d = accByKey.get(key);
    if (!d) miss("accounts_missing");
    else cmp("accounts", ACCOUNT_FIELDS, r, d, new Set(["account_key"]));
  }
  const proDb = await tx.execute<Record<string, unknown>>(
    sql.raw(`SELECT p.prospect_key, a.account_key AS acc, ${dateCols(PROSPECT_FIELDS.filter((f) => f.id !== "prospect_key"), "p")},
      coalesce((SELECT string_agg(t.name, '; ' ORDER BY t.name) FROM gtm.prospect_tags pt JOIN gtm.campaign_tags t ON t.id = pt.tag_id WHERE pt.prospect_id = p.id), '') AS tags
      FROM gtm.prospects p JOIN gtm.accounts a ON a.id = p.account_id`),
  );
  const proByKey = new Map(proDb.rows.map((r) => [String(r.prospect_key), r]));
  for (const r of sheet(wb, "Prospects").rows) {
    const key = s(r["Prospect key"]) || prospectKey(r as Record<string, Cell>, s(r["Account key"]));
    const d = proByKey.get(key);
    if (!d) {
      miss("prospects_missing");
      continue;
    }
    cmp("prospects", PROSPECT_FIELDS, r, d, new Set(["prospect_key"]));
    if (String(d.acc) !== s(r["Account key"]) && accIdOfKey.has(s(r["Account key"]))) miss("prospects_account");
    if (prospectTags && String(d.tags) !== [...list(r[PROSPECT_TAGS_COL] ?? null)].sort().join("; ")) miss("prospects_tags");
  }
  const dealDb = await tx.execute<Record<string, unknown>>(sql.raw(`SELECT d.seq::int AS seq, a.account_key AS acc, ${dateCols(DEAL_FIELDS, "d")} FROM gtm.deals d JOIN gtm.accounts a ON a.id = d.account_id`));
  const dealBySeq = new Map(dealDb.rows.map((r) => [Number(r.seq), r]));
  sheet(wb, "Deals").rows.forEach((r, i) => {
    const d = dealBySeq.get(i + 1);
    if (!d) miss("deals_missing");
    else {
      cmp("deals", DEAL_FIELDS, r, d, new Set());
      if (String(d.acc) !== s(r["Account key"])) miss("deals_account");
    }
  });
  return out;
}

// ---------------------------------------------------------------- one run (CLI and real dry run)

/** PLAN §1: the pinned workbook and its counts (public numbers of the PLAN, not data). */
export const PINNED_WORKBOOK_SHA = "5c05d226a100875ab27b10a5d508c919384ab2c134cf7884949b8aaa9651e598";
export const PINNED_COUNTS = { accounts: 3407, prospects: 1338, deals: 368, dealsWithoutId: 51, pendingReviews: 32, tags: 16, fieldConflicts: 199, batches: 1 } as const;

type Diag = { line(event: string, record?: Record<string, import("./diagnostics").SafeValue>): void };

/** Prints a count table one line per name (names are code labels; counts only). */
export function printCounts(d: Diag, event: string, values: Record<string, number>, mk: { count: (n: number) => import("./diagnostics").SafeValue; label: (s: string) => import("./diagnostics").SafeValue }): void {
  for (const [k, v] of Object.entries(values).sort(([a], [b]) => (a < b ? -1 : 1))) d.line(event, { name: mk.label(k.toLowerCase()), n: mk.count(v) });
}
