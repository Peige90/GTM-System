// Gate M0.11 (plan §3.2, P-7): prove that pg_advisory_xact_lock serialises
// writers when the app connects through a transaction-mode pooler.
// Pure orchestration over two connection strings; no Keychain, no argv.
import { Pool } from "pg";

export type GateOptions = {
  /** Owner (direct) connection: creates and drops the scratch schema. */
  ownerUrl: string;
  /** App connection as gtm_app, through the pooler in production. */
  appUrl: string;
  clients?: number;
  sleepSeconds?: number;
  useLock: boolean;
  /** Scratch schema name; dropped afterwards. */
  schema?: string;
  /** Extra pg Pool options (e.g. ssl with servername) for the owner and the app pools. */
  ownerPoolOptions?: Record<string, unknown>;
  appPoolOptions?: Record<string, unknown>;
};

export type GateResult = {
  clients: number;
  finalCounter: number;
  distinctBackends: number;
  overlaps: number;
  intervalsMs: Array<{ start: number; end: number }>;
};

const LOCK_KEY = 7_700_011;

export async function runGate(opts: GateOptions): Promise<GateResult> {
  const clients = opts.clients ?? 5;
  const sleep = opts.sleepSeconds ?? 0.3;
  const schema = opts.schema ?? "gtm_gate";
  if (!/^[a-z_][a-z0-9_]*$/.test(schema)) throw new Error("invalid scratch schema name");

  const owner = new Pool({ connectionString: opts.ownerUrl, max: 1, ...opts.ownerPoolOptions });
  const pools: Pool[] = [];
  try {
    await owner.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await owner.query(`CREATE SCHEMA ${schema}`);
    await owner.query(`CREATE TABLE ${schema}.counter (id int PRIMARY KEY, value int NOT NULL)`);
    await owner.query(`INSERT INTO ${schema}.counter VALUES (1, 0)`);
    await owner.query(`GRANT USAGE ON SCHEMA ${schema} TO gtm_app`);
    await owner.query(`GRANT SELECT, UPDATE ON ${schema}.counter TO gtm_app`);

    for (let i = 0; i < clients; i++) {
      pools.push(new Pool({ connectionString: opts.appUrl, max: 1, ...opts.appPoolOptions }));
    }

    const runs = pools.map(async (pool) => {
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        if (opts.useLock) await c.query("SELECT pg_advisory_xact_lock($1)", [LOCK_KEY]);
        const start = await c.query<{ t: Date; pid: number; v: number }>(
          `SELECT clock_timestamp() AS t, pg_backend_pid() AS pid, value AS v FROM ${schema}.counter WHERE id = 1`,
        );
        await c.query("SELECT pg_sleep($1)", [sleep]);
        await c.query(`UPDATE ${schema}.counter SET value = $1 WHERE id = 1`, [start.rows[0]!.v + 1]);
        const end = await c.query<{ t: Date }>("SELECT clock_timestamp() AS t");
        await c.query("COMMIT");
        return { pid: start.rows[0]!.pid, start: start.rows[0]!.t.getTime(), end: end.rows[0]!.t.getTime() };
      } catch (err) {
        await c.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        c.release();
      }
    });
    const results = await Promise.all(runs);

    const final = await owner.query<{ value: number }>(`SELECT value FROM ${schema}.counter WHERE id = 1`);
    const intervals = results.map(({ start, end }) => ({ start, end })).sort((a, b) => a.start - b.start);
    let overlaps = 0;
    for (let i = 1; i < intervals.length; i++) if (intervals[i]!.start < intervals[i - 1]!.end) overlaps++;

    return {
      clients,
      finalCounter: final.rows[0]!.value,
      distinctBackends: new Set(results.map((r) => r.pid)).size,
      overlaps,
      intervalsMs: intervals,
    };
  } finally {
    await Promise.all(pools.map((p) => p.end()));
    await owner.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => {});
    await owner.end();
  }
}

/** P-7 pass rule: with the lock every update lands and holds never overlap; without it, updates are lost. */
export function judgeGate(locked: GateResult, control: GateResult): { pass: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (locked.distinctBackends < 2) reasons.push(`only ${locked.distinctBackends} backend(s): the test did not run in parallel`);
  if (locked.finalCounter !== locked.clients) reasons.push(`with lock: counter ${locked.finalCounter} ≠ ${locked.clients} clients`);
  if (locked.overlaps > 0) reasons.push(`with lock: ${locked.overlaps} overlapping hold(s)`);
  if (control.finalCounter >= control.clients) {
    reasons.push("control without lock lost no update: increase clients or sleep, the test cannot tell the difference");
  }
  return { pass: reasons.length === 0, reasons };
}
