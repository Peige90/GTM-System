// Pure checks behind `pnpm setup:doctor` (setup plan §3.3): each takes the
// output of a read-only command and returns a row. No I/O here, so every rule
// is unit-tested. Rows never carry secret values.

import type { Decisions } from "../lib/decisions";

export type Status = "PASS" | "WARN" | "FAIL" | "TODO";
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

export function checkVercelCli(output: string | null, pin: string): Row {
  const name = `Vercel CLI ${pin} via pnpm vercel`;
  if (output === null) return row(name, "TODO", "could not run pnpm vercel --version", "Check the network, then rerun the doctor.");
  const version = /\d+\.\d+\.\d+/.exec(output)?.[0];
  return version === pin ? row(name, "PASS") : row(name, "FAIL", `got ${version ?? "unknown"}`, "Use pnpm vercel (pinned), not a global vercel.");
}

/**
 * The Vercel link: `.vercel/project.json` (directory link), or `.vercel/repo.json` (git-repo link, which the CLI picks
 * when the project is connected to the repo: `projects[{ id, name, directory, orgId }]`). In repo.json exactly one
 * project must have this app's directory (".", the repo root). Contents are null when the file is missing.
 */
export function checkVercelLinked(projectJson: string | null, repoJson: string | null = null): Row {
  const name = "Vercel project linked (.vercel/project.json or .vercel/repo.json)";
  if (projectJson !== null) {
    try {
      const p = JSON.parse(projectJson) as { projectId?: unknown; orgId?: unknown };
      if (typeof p.projectId === "string" && typeof p.orgId === "string") return row(name, "PASS", "project.json");
    } catch {
      /* fall through */
    }
    return row(name, "FAIL", "project.json unreadable", "Delete .vercel/ and run pnpm vercel link again.");
  }
  if (repoJson === null) return row(name, "TODO", "not linked", "pnpm vercel login, then pnpm vercel link (pick the GTM project).");
  let projects: Array<{ id?: unknown; name?: unknown; directory?: unknown; orgId?: unknown }>;
  try {
    const r = JSON.parse(repoJson) as { projects?: unknown };
    if (!Array.isArray(r.projects)) throw new Error("no projects");
    projects = r.projects as typeof projects;
  } catch {
    return row(name, "FAIL", "repo.json unreadable", "Delete .vercel/ and run pnpm vercel link again.");
  }
  const here = (d: unknown) => typeof d === "string" && ["", ".", "./"].includes(d.trim());
  const matches = projects.filter((p) => here(p.directory) && typeof p.id === "string" && typeof p.orgId === "string");
  if (matches.length === 1) return row(name, "PASS", `repo.json: ${typeof matches[0]!.name === "string" ? matches[0]!.name : "project"} (directory .)`);
  return matches.length === 0
    ? row(name, "FAIL", "repo.json links no project to this app's directory (.)", "Run pnpm vercel link again and pick the GTM project for the repository root.")
    : row(name, "FAIL", `repo.json links ${matches.length} projects to this app's directory (.): ambiguous`, "Delete .vercel/repo.json and run pnpm vercel link again, picking one project.");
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
/** The two variables the Blob store connection adds: checked by checkBlobStoreVar, not by the app-variables row. */
const BLOB_CONNECTION_VARS: ReadonlySet<string> = new Set(["BLOB_STORE_ID", "BLOB_WEBHOOK_PUBLIC_KEY"]);

const fmt = (e: VercelEnvEntry) => `${e.key} (${e.targets.join(",") || "?"})`;

/**
 * Neon integration variables (DATABASE_URL*, POSTGRES_*, PG*, NEON_*) under the
 * 17/12 decision (integration stays connected, build plan §3.2):
 *   in Production                 WARN, accepted 17/12;
 *   in Preview/Development        FAIL while no integration-scope decision is recorded,
 *                                 WARN when all-envs-accepted is recorded,
 *                                 FAIL when production-only is recorded (not applied yet).
 * Then: our own variables only in Production; the expected Production set present.
 */
export function checkVercelEnv(entries: VercelEnvEntry[], expected: readonly string[], decisions: Decisions = {}): Row[] {
  const rows: Row[] = [];
  const integration = entries.filter((e) => DB_VAR.test(e.key));
  const inProduction = integration.filter((e) => e.targets.includes("production"));
  rows.push(
    inProduction.length
      ? row("Vercel: Neon integration variables in Production", "WARN",
          `${inProduction.map(fmt).join(", ")} — accepted 17/12 (integration kept connected; owner connection string is in the app's runtime env until the G-PII gate)`)
      : row("Vercel: Neon integration variables in Production", "PASS", "none"),
  );

  const elsewhere = integration.filter((e) => e.targets.some((t) => t !== "production"));
  const scope = decisions.integrationScope;
  const name = "Vercel: Neon integration variables outside Production";
  if (!elsewhere.length) {
    rows.push(row(name, "PASS", scope ? `none (decision: ${scope.value}, ${scope.decidedAt})` : "none"));
  } else if (!scope) {
    rows.push(row(name, "FAIL", elsewhere.map(fmt).join(", "),
      "Decide: scope the integration to Production in Vercel and run pnpm setup:decide integration-scope production-only, or pnpm setup:decide integration-scope all-envs-accepted."));
  } else if (scope.value === "all-envs-accepted") {
    rows.push(row(name, "WARN", `${elsewhere.map(fmt).join(", ")} — accepted by decision all-envs-accepted (${scope.decidedAt})`));
  } else {
    rows.push(row(name, "FAIL", `${elsewhere.map(fmt).join(", ")} — decision production-only (${scope.decidedAt}) not applied`,
      "Vercel > Storage > database > Projects > the GTM project: environments Production only."));
  }

  const outside = entries.filter((e) => !DB_VAR.test(e.key) && !BLOB_CONNECTION_VARS.has(e.key) && e.targets.some((t) => t !== "production")).map(fmt);
  rows.push(
    outside.length
      ? row("Vercel: app variables only in Production", "FAIL", outside.join(", "), "Delete these from Preview/Development in the Vercel dashboard.")
      : row("Vercel: app variables only in Production", "PASS"),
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

/** "Sign in with Google" in Production (optional): WARN while missing, never FAIL. Names only. */
export function checkGoogleVercelEnv(entries: VercelEnvEntry[]): Row {
  const name = "Vercel: Google sign-in variables (optional)";
  const present = new Set(entries.filter((e) => e.targets.includes("production")).map((e) => e.key));
  const missing = ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"].filter((k) => !present.has(k));
  if (!missing.length) {
    return row(name, "PASS", present.has("GOOGLE_ADMIN_SUBS") ? "GOOGLE_ADMIN_SUBS set" : "GOOGLE_ADMIN_SUBS not set: Google links into an admin only for @gmail.com emails");
  }
  return row(name, "WARN", `missing ${missing.join(", ")}: the Google button stays hidden`, "SETUP.md (Google sign-in): pnpm setup:keychain --google, then pnpm setup:vercel-env --target production");
}

/** prod.env GTM_GOOGLE_ADMIN_SUBS entries that are not Google account ids are left out: WARN with the count, never the values. */
export function checkGoogleAdminSubs(dropped: number | undefined): Row | null {
  if (!dropped) return null;
  return row("prod.env GTM_GOOGLE_ADMIN_SUBS entries", "WARN", `${dropped} entr${dropped === 1 ? "y is" : "ies are"} not a Google account id (digits) and ${dropped === 1 ? "is" : "are"} ignored`, "Fix GTM_GOOGLE_ADMIN_SUBS in prod.env (SETUP.md phase 9, step 4b), then pnpm setup:vercel-env --target production");
}

/** prod.env GTM_BLOB_STORE_ID: backup:status / backup:pull download only from that store's host (a bad format already FAILs the prod.env row). */
export function checkBlobStoreIdEnv(id: string | undefined): Row {
  const name = "prod.env GTM_BLOB_STORE_ID (the only host backups are downloaded from)";
  return id ? row(name, "PASS", `${id}.private.blob.vercel-storage.com`) : row(name, "TODO", "not set: backup:status and backup:pull refuse to run", "Add GTM_BLOB_STORE_ID=store_… (Vercel > Storage > the backup store, its ID) to prod.env (SETUP.md phase 2)");
}

/** Keychain items of the Google OAuth client (optional): WARN while missing. */
export function checkGoogleKeychain(present: Record<string, boolean>): Row {
  const name = "Keychain: Google OAuth client (optional)";
  const missing = Object.entries(present).filter(([, ok]) => !ok).map(([s]) => s);
  if (!missing.length) return row(name, "PASS", "present");
  return row(name, "WARN", `missing ${missing.join(", ")}`, "SETUP.md (Google sign-in): pnpm setup:keychain --google");
}

/**
 * Env files the Vercel CLI (`env pull`, `pull`, `build`, `dev`, or `link` when its pull prompt
 * is answered Yes) writes: `.env`, `.env*.local` at the app root, `.env*` under `.vercel/`.
 * Takes directory listings (names only); contents are never read.
 */
export function findEnvFiles(rootNames: string[], vercelDirNames: string[]): string[] {
  const root = rootNames.filter((n) => n === ".env" || /^\.env(\..+)?\.local$/.test(n));
  const vercel = vercelDirNames.filter((n) => n.startsWith(".env")).map((n) => `.vercel/${n}`);
  return [...root, ...vercel].sort();
}

export function checkEnvFiles(found: string[]): Row {
  const name = "No env files written by the Vercel CLI (.env, .env*.local, .vercel/.env*)";
  return found.length
    ? row(name, "FAIL", found.join(", "),
        "Delete these files now (they may hold the owner connection string). Never run vercel env pull / pull / build / dev; answer No to the pull prompt of vercel link.")
    : row(name, "PASS");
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

/** gtm-admin, gtm-auth-secret, gtm-pre-pii-key, gtm-backup-private-key, gtm-backup-access-key, signing keys: no trusted app (ask on read). Others: readable by /usr/bin/security without a dialog. */
export function checkKeychainAcl(dump: string | null, askOnRead: string[], silent: string[]): Row {
  const name = "Keychain ACLs (admin/auth-secret/pre-pii-key/backup-private-key/backup-access-key ask; others readable by security)";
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

/** Backup keys in Keychain vs the ids pinned in src/server/backup/trust.ts (G6 security S3). Public values only. */
export function checkBackupPins(
  keychain: { encryptionKeyId: string | null; cronSignerId: string | null; macSignerId: string | null },
  pinned: { encryptionKeyId: string | null; signerIds: string[] },
  prodEnvReady = false,
): Row {
  const name = "Backup keys pinned in src/server/backup/trust.ts (encryption key id, cron and Mac signers)";
  // Before prod.env exists this is a TODO; once production is being set up, unpinned keys mean no backup at all.
  if (!pinned.encryptionKeyId || pinned.signerIds.length === 0) return row(name, prodEnvReady ? "FAIL" : "TODO", "nothing pinned yet: the cron writes no backup, restore refuses every file", "pnpm setup:keychain --backup-key, then commit src/server/backup/trust.ts, push main and redeploy");
  const bad: string[] = [];
  if (keychain.encryptionKeyId !== pinned.encryptionKeyId) bad.push(`encryption key id ${keychain.encryptionKeyId ?? "missing"} ≠ pinned ${pinned.encryptionKeyId}`);
  for (const [who, id] of [["cron", keychain.cronSignerId], ["mac", keychain.macSignerId]] as const) if (!id || !pinned.signerIds.includes(id)) bad.push(`${who} signer ${id ?? "missing"} not pinned`);
  return bad.length ? row(name, "FAIL", bad.join("; "), "The Keychain keys and trust.ts disagree: never replace a key silently; see SETUP.md phase 4.") : row(name, "PASS", `key id ${pinned.encryptionKeyId}`);
}

/** Result of the last `pnpm backup:status` (G6 review S4/C1). */
export function checkBackupStatus(s: { ok: boolean; count: number; newest: string | null; ageDays: number | null; checkedAt: string; newestSignedAt?: string | null; problem?: string } | null, now: Date, recordMaxAgeDays: number): Row {
  const name = "Daily backups in the Blob store (last pnpm backup:status)";
  if (!s) return row(name, "TODO", "never checked", "pnpm backup:status (weekly)");
  const recordAge = (now.getTime() - Date.parse(s.checkedAt)) / 86_400_000;
  if (!s.ok) return row(name, "FAIL", `${s.count} file(s), newest ${s.newest ?? "none"} (checked ${s.checkedAt.slice(0, 10)})${s.problem ? `: ${s.problem}` : ""}`, "Vercel logs: cron_backup_failed; SETUP.md phase 5b");
  if (recordAge > recordMaxAgeDays) return row(name, "WARN", `last check ${s.checkedAt.slice(0, 10)} is older than ${recordMaxAgeDays} days`, "pnpm backup:status");
  return row(name, "PASS", `${s.count} file(s), newest ${s.newest}${s.newestSignedAt ? ` (signed ${s.newestSignedAt})` : ""}`);
}

/** Newest encrypted copy on this Mac (~/GTM-backups): a WARN only (the daily copies live in Blob). */
export function checkLocalBackupCopy(ageDays: number | null, maxAgeDays: number): Row {
  const name = `Local backup copy in ~/GTM-backups (newest within ${maxAgeDays} days)`;
  if (ageDays === null) return row(name, "WARN", "none", "pnpm backup:pull (keeps a copy on this Mac in case the Blob store is lost)");
  return ageDays > maxAgeDays ? row(name, "WARN", `newest is ${Math.floor(ageDays)} days old`, "pnpm backup:pull") : row(name, "PASS", `${ageDays.toFixed(1)} days old`);
}

/**
 * The private backup store is connected to the project (28/12: Blob by OIDC, so the connection adds BLOB_STORE_ID and
 * no token; names only). Connected to other environments too: their deployments could delete or plant backups by OIDC (FAIL).
 * A BLOB_READ_WRITE_TOKEN left from the old design is a static key to the store: FAIL until deleted.
 */
export function checkBlobStoreVar(entries: VercelEnvEntry[]): Row {
  const name = "Backup Blob store connected to Production (BLOB_STORE_ID, OIDC)";
  const token = entries.find((x) => x.key === "BLOB_READ_WRITE_TOKEN");
  if (token) return row(name, "FAIL", `BLOB_READ_WRITE_TOKEN is set (${token.targets.join(",") || "?"}): a static key to the store`, "Delete BLOB_READ_WRITE_TOKEN in Vercel > project > Settings > Environment Variables; the app uses OIDC");
  const e = entries.find((x) => x.key === "BLOB_STORE_ID");
  if (!e || !e.targets.includes("production")) return row(name, "TODO", "BLOB_STORE_ID not in Production", "SETUP.md phase 5b: connect the private Blob store to the project");
  const others = [...new Set(entries.filter((x) => BLOB_CONNECTION_VARS.has(x.key)).flatMap((x) => x.targets.filter((t) => t !== "production")))];
  return others.length
    ? row(name, "FAIL", `also connected to ${others.join(", ")}: deployments there can delete or plant backups by OIDC`, "Vercel > Storage > backup store > Projects: Production only")
    : row(name, "PASS");
}
