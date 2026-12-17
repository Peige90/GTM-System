// Pure checks behind `pnpm setup:doctor` (setup plan §3.3): each takes the
// output of a read-only command and returns a row. No I/O here, so every rule
// is unit-tested. Rows never carry secret values.

export type Status = "PASS" | "FAIL" | "TODO";
export type Row = { check: string; status: Status; detail?: string; fix?: string };

const row = (check: string, status: Status, detail?: string, fix?: string): Row => ({
  check,
  status,
  ...(detail ? { detail } : {}),
  ...(fix ? { fix } : {}),
});

export function checkNode(version: string): Row {
  const major = Number(/^v?(\d+)\./.exec(version)?.[1]);
  return major === 22
    ? row("Node.js 22.x", "PASS", version)
    : row("Node.js 22.x", "FAIL", version, "Install Node 22 (package.json engines and CI use 22.x).");
}

/** `fdesetup status` output (null: the command failed). */
export function checkFileVault(output: string | null): Row {
  if (output === null) return row("FileVault on (U2)", "FAIL", "fdesetup status failed", "Run on the Mac; System Settings > Privacy & Security > FileVault.");
  return /FileVault is On/.test(output)
    ? row("FileVault on (U2)", "PASS")
    : row("FileVault on (U2)", "FAIL", output.trim().split("\n")[0], "Turn FileVault on: System Settings > Privacy & Security > FileVault.");
}

/** `pg_dump --version` output (null: not installed); requiredMajor from prod.env (null: prod.env not ready). */
export function checkPgDump(output: string | null, requiredMajor: number | null): Row {
  const name = "pg_dump (libpq) major >= GTM_PROD_PG_MAJOR (U6)";
  if (output === null) return row(name, "TODO", "pg_dump not found", "brew install libpq postgresql@17");
  const major = Number(/(\d+)(?:\.\d+)?/.exec(output)?.[1]);
  if (!Number.isFinite(major)) return row(name, "FAIL", "cannot read the pg_dump version");
  if (requiredMajor === null) return row(name, "TODO", `pg_dump ${major}; prod.env not ready, cannot compare`);
  return major >= requiredMajor
    ? row(name, "PASS", `pg_dump ${major} >= ${requiredMajor}`)
    : row(name, "FAIL", `pg_dump ${major} < ${requiredMajor}`, `brew install postgresql@${requiredMajor} and upgrade libpq.`);
}

export function checkVercelCli(output: string | null, pin: string): Row {
  const name = `Vercel CLI ${pin} via pnpm vercel`;
  if (output === null) return row(name, "TODO", "could not run pnpm vercel --version", "Check the network, then rerun the doctor.");
  const version = /\d+\.\d+\.\d+/.exec(output)?.[0];
  return version === pin ? row(name, "PASS") : row(name, "FAIL", `got ${version ?? "unknown"}`, "Use pnpm vercel (pinned), not a global vercel.");
}

/** Contents of .vercel/project.json (null: missing). */
export function checkVercelLinked(projectJson: string | null): Row {
  const name = "Vercel project linked (.vercel/project.json)";
  if (projectJson === null) return row(name, "TODO", "not linked", "pnpm vercel login, then pnpm vercel link (pick the GTM project).");
  try {
    const p = JSON.parse(projectJson) as { projectId?: unknown; orgId?: unknown };
    if (typeof p.projectId === "string" && typeof p.orgId === "string") return row(name, "PASS");
  } catch {
    /* fall through */
  }
  return row(name, "FAIL", "project.json unreadable", "Run pnpm vercel link again.");
}

export type VercelEnvEntry = { key: string; targets: string[] };

/**
 * Parse `vercel env ls --json`. Only names and target environments are kept;
 * values (the JSON carries readable ones) are dropped here. Tolerates an array
 * or an object holding the array under envs/data.
 */
export function parseVercelEnvList(json: string): VercelEnvEntry[] {
  const start = json.search(/[[{]/);
  if (start === -1) throw new Error("no JSON in vercel env ls output");
  let data: unknown;
  try {
    data = JSON.parse(json.slice(start));
  } catch {
    // Fixed message: the parser's error quotes the input, which can hold values.
    throw new Error("vercel env ls did not return valid JSON");
  }
  const list = Array.isArray(data)
    ? data
    : ((data as { envs?: unknown; data?: unknown }).envs ?? (data as { data?: unknown }).data);
  if (!Array.isArray(list)) throw new Error("unexpected vercel env ls JSON shape");
  return list.map((e) => {
    const o = e as { key?: unknown; name?: unknown; target?: unknown; targets?: unknown; environments?: unknown };
    const key = typeof o.key === "string" ? o.key : typeof o.name === "string" ? o.name : "";
    const raw = o.target ?? o.targets ?? o.environments ?? [];
    const targets = (Array.isArray(raw) ? raw : [raw]).filter((t): t is string => typeof t === "string").map((t) => t.toLowerCase());
    return { key, targets };
  });
}

const DB_VAR = /^(DATABASE_URL.*|POSTGRES_.*|PG.*|NEON_.*)$/;

/** Phase 0 and phase 5: no DB variable but APP_DATABASE_URL anywhere, nothing outside Production, the expected variables present. */
export function checkVercelEnv(entries: VercelEnvEntry[], expected: readonly string[]): Row[] {
  const rows: Row[] = [];
  const stray = entries.filter((e) => DB_VAR.test(e.key)).map((e) => `${e.key} (${e.targets.join(",") || "?"})`);
  rows.push(
    stray.length
      ? row("Vercel: no DB variable except APP_DATABASE_URL (phase 0)", "FAIL", stray.join(", "),
          "Disconnect the database from the Vercel project (Storage), or delete these variables in every environment.")
      : row("Vercel: no DB variable except APP_DATABASE_URL (phase 0)", "PASS"),
  );
  const outside = entries.filter((e) => e.targets.some((t) => t !== "production")).map((e) => `${e.key} (${e.targets.join(",")})`);
  rows.push(
    outside.length
      ? row("Vercel: variables only in Production", "FAIL", outside.join(", "), "Delete these from Preview/Development in the Vercel dashboard.")
      : row("Vercel: variables only in Production", "PASS"),
  );
  const present = new Set(entries.filter((e) => e.targets.includes("production")).map((e) => e.key));
  const missing = expected.filter((k) => !present.has(k));
  rows.push(
    missing.length
      ? row("Vercel: Production variables set (phase 5)", "TODO", `missing ${missing.join(", ")}`, "pnpm setup:vercel-env --target production")
      : row("Vercel: Production variables set (phase 5)", "PASS"),
  );
  return rows;
}

export function checkKeychainItems(present: Record<string, boolean>, leftovers: string[]): Row[] {
  const rows = Object.entries(present).map(([service, ok]) =>
    ok
      ? row(`Keychain item ${service}`, "PASS", "present")
      : row(`Keychain item ${service}`, "TODO", "missing", "pnpm setup:keychain (phase 4)"),
  );
  if (leftovers.length) {
    rows.push(row("Keychain: no unfinished rotation", "FAIL", leftovers.join(", "), "pnpm setup:roles --target production --rotate <role> --resume"));
  }
  return rows;
}

/**
 * Parse `security dump-keychain -a` (attributes and ACLs only, never secrets).
 * Returns, per wanted service, the decrypt ACL's application list: [] means
 * no application is trusted (macOS asks on every read). Other items in the
 * dump are ignored and never reported.
 */
export function parseDecryptAcl(dump: string, services: string[]): Record<string, string[] | null> {
  const out: Record<string, string[] | null> = Object.fromEntries(services.map((s) => [s, null]));
  for (const block of dump.split(/^keychain: /m)) {
    const svc = /"svce"<blob>="([^"]*)"/.exec(block)?.[1];
    if (!svc || !(svc in out)) continue;
    const entries = block.split(/^\s+entry \d+:\s*$/m).slice(1);
    const decrypt = entries.find((e) => /authorizations \(\d+\):[^\n]*\bdecrypt\b/.test(e));
    if (!decrypt) continue;
    if (/applications: <null>/.test(decrypt)) {
      out[svc] = ["<any application>"];
      continue;
    }
    out[svc] = [...decrypt.matchAll(/^\s+\d+: (.+?)(?: \(OK\))?$/gm)].map((m) => m[1]!);
  }
  return out;
}

/** gtm-admin and gtm-auth-secret: no trusted app (ask on read). Others: readable by /usr/bin/security without a dialog. */
export function checkKeychainAcl(dump: string | null, askOnRead: string[], silent: string[]): Row {
  const name = "Keychain ACLs (admin/auth-secret ask; app/backup/cron readable by security)";
  if (dump === null) return row(name, "TODO", "ACLs not checked (dump-keychain unavailable)", "Do not click Always Allow in Keychain dialogs.");
  const acl = parseDecryptAcl(dump, [...askOnRead, ...silent]);
  const bad: string[] = [];
  for (const s of askOnRead) if (acl[s] && acl[s]!.length > 0) bad.push(`${s} trusts ${acl[s]!.join(", ")} (was Always Allow clicked?)`);
  for (const s of silent) if (acl[s] && !acl[s]!.includes("/usr/bin/security")) bad.push(`${s} does not trust /usr/bin/security`);
  const seen = Object.values(acl).filter((v) => v !== null).length;
  if (bad.length) return row(name, "FAIL", bad.join("; "), "Delete the item in Keychain Access and rerun pnpm setup:keychain (for gtm-app/gtm-backup: setup:roles --rotate).");
  return seen ? row(name, "PASS", `${seen} item(s) checked`) : row(name, "TODO", "no gtm item yet");
}

export function checkProdEnv(error: string | null): Row {
  return error === null
    ? row("prod.env valid (mode 600, all keys, pooled/direct hosts)", "PASS")
    : row("prod.env valid (mode 600, all keys, pooled/direct hosts)", error.includes("not found") ? "TODO" : "FAIL", error, "SETUP.md phase 2.");
}

export function formatRows(rows: Row[]): string[] {
  return rows.map((r) => `${r.status.padEnd(4)}  ${r.check}${r.detail ? ` — ${r.detail}` : ""}${r.status !== "PASS" && r.fix ? `\n      fix: ${r.fix}` : ""}`);
}
