// Core of `pnpm setup:roles` (setup plan §2 sub-decision U7, §3.3): create
// gtm_app / gtm_backup BY SQL (so they are not neon_superuser members) with the
// passwords already in Keychain, and rotate a role's password safely.
//
// CREATE/ALTER ROLE cannot take bind parameters, so the password is inside the
// statement text (escaped literal, and restricted to [A-Za-z0-9] anyway). The
// statement is never logged, and pg errors are reduced to code + a scrubbed
// message (no query, detail or stack).
//
// Residual risk (documented in SETUP.md phase 4 and README): the text of a
// statement that FAILS may still land in Neon's server logs or in
// pg_stat_statements. To keep foreseeable failures from happening at all,
// pg_roles is checked immediately before every CREATE/ALTER ROLE. Pre-hashed
// SCRAM verifiers are not an option: Neon rejects them.
import { escapeIdentifier, escapeLiteral } from "pg";
import type { SecretStore } from "./keychain-write";
import { generatePassword } from "./password";

/** gtm_app / gtm_backup in production; tests use throwaway gtm_t* names. */
export type AppRole = string;
export type RoleSpec = { role: AppRole; service: string };

/** What the core needs from the owner connection (a pg Pool in production). */
export type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> };

export type RolesDeps = {
  owner: Queryable;
  store: SecretStore;
  roles: RoleSpec[];
  /** Sign in as `role` with `password` and run SELECT 1; throws on failure. */
  loginTest: (role: AppRole, password: string) => Promise<void>;
  generate?: () => string;
  log: (line: string) => void;
};

const PASSWORD_RE = /^[A-Za-z0-9]{24,128}$/;
const ROLE_RE = /^gtm_[a-z0-9_]{1,40}$/;

export const nextService = (service: string) => `${service}.next`;

/** A pg error without anything that could carry the statement text. */
export function sanitizePgError(err: unknown, secret?: string): Error {
  const e = (err ?? {}) as { code?: unknown; message?: unknown };
  let msg = typeof e.message === "string" ? e.message : "unknown error";
  if (secret) msg = msg.split(secret).join("[redacted]");
  msg = msg.replace(/ at or near "[\s\S]*$/, "");
  const code = typeof e.code === "string" ? ` ${e.code}` : "";
  return new Error(`Postgres error${code}: ${msg.slice(0, 200)}`);
}

async function setPassword(owner: Queryable, verb: "CREATE" | "ALTER", role: AppRole, password: string): Promise<void> {
  if (!ROLE_RE.test(role)) throw new Error("unexpected role name");
  if (!PASSWORD_RE.test(password)) {
    throw new Error(`The Keychain password for ${role} is not 24-128 letters/digits; refusing to use it.`);
  }
  // Checked right before the DDL so "already exists" / "does not exist" never reaches the server as a failing statement.
  const exists = await roleExists(owner, role);
  if (verb === "CREATE" && exists) throw new Error(`${role} already exists (created meanwhile?). Nothing sent; run setup:roles again.`);
  if (verb === "ALTER" && !exists) throw new Error(`${role} does not exist. Nothing sent.`);
  const text = `${verb} ROLE ${escapeIdentifier(role)} ${verb === "CREATE" ? "LOGIN " : ""}PASSWORD ${escapeLiteral(password)}`;
  try {
    await owner.query(text);
  } catch (err) {
    throw sanitizePgError(err, password);
  }
}

async function roleExists(owner: Queryable, role: AppRole): Promise<boolean> {
  const { rows } = await owner.query("SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = $1", [role]);
  return rows.length > 0;
}

async function login(deps: RolesDeps, role: AppRole, password: string): Promise<void> {
  try {
    await deps.loginTest(role, password);
  } catch (err) {
    throw sanitizePgError(err, password);
  }
  deps.log(`${role}: signs in with the Keychain password`);
}

/** Create the missing roles from their Keychain passwords; existing roles are left as they are. Then sign in as each. */
export async function ensureRoles(deps: RolesDeps): Promise<{ created: AppRole[]; existing: AppRole[] }> {
  const created: AppRole[] = [];
  const existing: AppRole[] = [];
  for (const { role, service } of deps.roles) {
    if (await deps.store.has(nextService(service))) {
      throw new Error(`An unfinished rotation of ${role} exists (${nextService(service)}). Run: pnpm setup:roles --target production --rotate ${role} --resume`);
    }
    const hasItem = await deps.store.has(service);
    if (await roleExists(deps.owner, role)) {
      if (!hasItem) throw new Error(`${role} exists but Keychain has no ${service}. Run: pnpm setup:roles --target production --rotate ${role}`);
      existing.push(role);
      deps.log(`${role}: exists, password unchanged`);
      continue;
    }
    if (!hasItem) throw new Error(`Keychain has no ${service}. Run pnpm setup:keychain first.`);
    await setPassword(deps.owner, "CREATE", role, await deps.store.get(service));
    created.push(role);
    deps.log(`${role}: created by SQL (LOGIN, no other attribute)`);
  }
  for (const { role, service } of deps.roles) await login(deps, role, await deps.store.get(service));
  return { created, existing };
}

/**
 * Rotate one role's password, in an order that survives a failure at any step:
 * (1) new password into `<service>.next`; (2) ALTER ROLE; (3) sign in with it;
 * (4) replace `<service>` with it and delete `<service>.next`. After a failure
 * the new password is still in `<service>.next`; `resume` finishes from there.
 */
export async function rotateRole(deps: RolesDeps, spec: RoleSpec, opts: { resume: boolean }): Promise<void> {
  const { store } = deps;
  const next = nextService(spec.service);
  const hasNext = await store.has(next);
  if (!opts.resume && hasNext) {
    throw new Error(`${next} already exists: a previous rotation did not finish (its ALTER ROLE may have run). Run again with --resume.`);
  }
  if (opts.resume && !hasNext) throw new Error(`Nothing to resume: ${next} does not exist.`);
  if (!(await roleExists(deps.owner, spec.role))) throw new Error(`${spec.role} does not exist; run setup:roles without --rotate first.`);

  if (!opts.resume) {
    await store.add(next, (deps.generate ?? generatePassword)());
    deps.log(`${spec.role}: new password stored in ${next}`);
  }
  const password = await store.get(next);
  await setPassword(deps.owner, "ALTER", spec.role, password);
  deps.log(`${spec.role}: password changed in the database`);
  await login(deps, spec.role, password);
  if (await store.has(spec.service)) await store.remove(spec.service);
  await store.add(spec.service, password);
  if ((await store.get(spec.service)) !== password) {
    throw new Error(`${spec.service} does not read back the new password; ${next} is kept. Run again with --resume.`);
  }
  await store.remove(next);
  deps.log(`${spec.role}: ${spec.service} now holds the new password; ${next} removed`);
}

/**
 * pg_stat_statements may keep the text of CREATE/ALTER ROLE ... PASSWORD.
 * Look for such entries and reset the statistics; degrade to a warning when
 * the extension is absent or the owner lacks the privilege. Never prints query text.
 */
export async function scrubStatementStats(owner: Queryable, log: (line: string) => void): Promise<"absent" | "clean" | "reset" | "warned"> {
  const ext = await owner.query(
    "SELECT n.nspname AS schema FROM pg_catalog.pg_extension e JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'pg_stat_statements'",
  );
  if (!ext.rows.length) {
    log("pg_stat_statements: extension not installed, nothing to clean");
    return "absent";
  }
  const schema = escapeIdentifier(String(ext.rows[0]!.schema));
  try {
    const { rows } = await owner.query(
      `SELECT count(*)::int AS n FROM ${schema}.pg_stat_statements WHERE query ~* '(create|alter)\\s+(role|user)' AND query ~* 'password'`,
    );
    if (Number(rows[0]!.n) === 0) {
      log("pg_stat_statements: no CREATE/ALTER ROLE ... PASSWORD entry");
      return "clean";
    }
    await owner.query(`SELECT ${schema}.pg_stat_statements_reset()`);
    log("pg_stat_statements: entries with a role password found and statistics reset");
    return "reset";
  } catch (err) {
    log(
      `WARNING pg_stat_statements: could not check or reset (${sanitizePgError(err).message}). ` +
        "Reset the statement statistics from the Neon console (Monitoring) if they are visible to you.",
    );
    return "warned";
  }
}
