// Core of `pnpm setup:doctor` (setup plan §3.3): read-only probes feeding the
// pure checks. Probes are injected so tests run against a throwaway keychain
// and fake command output. No probe reads a secret value.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { type KeychainServices, SECURITY_BIN, googleKeychainServices, keychainHas, keychainPassword } from "../lib/keychain";
import { type Decisions, readDecisions } from "../lib/decisions";
import { type ProdEnv, loadProdEnv } from "../lib/prod-env";
import {
  type Row,
  checkFileVault,
  checkGoogleAdminSubs,
  checkGoogleKeychain,
  checkGoogleVercelEnv,
  checkKeychainAcl,
  checkKeychainItems,
  checkNode,
  checkProdEnv,
  checkVercelCli,
  checkEnvFiles,
  checkVercelEnv,
  findEnvFiles,
  checkVercelLinked,
  checkBackupPins,
  checkBackupStatus,
  checkBlobStoreIdEnv,
  checkBlobStoreVar,
  checkLocalBackupCopy,
  parseVercelEnvList,
} from "./checks";
import { PRODUCTION_VAR_NAMES, VERCEL_BASE, VERCEL_CLI_VERSION } from "./vercel-env-core";
import { keyIdOfPublicKey, signerIdOf } from "../../src/server/backup/envelope";
import { BACKUP_ENCRYPTION_KEY_ID, BACKUP_SIGNERS } from "../../src/server/backup/trust";
import { type BackupStatus, LOCAL_COPY_MAX_AGE_DAYS, STATUS_RECORD_MAX_AGE_DAYS, readStatusRecord } from "../lib/backup-status";
import { newestLocalBackupAgeDays } from "../lib/backup-files";

export type DoctorProbes = {
  nodeVersion: string;
  fileVault: () => string | null;
  prodEnv: () => ProdEnv;
  keychainHas: (service: string) => boolean;
  /** `security dump-keychain -a` output (attributes/ACLs, no secrets); null when unavailable. */
  keychainDump: () => string | null;
  vercelVersion: () => string | null;
  vercelProjectJson: () => string | null;
  /** Contents of .vercel/repo.json (git-repo link of the Vercel CLI); null when missing. */
  vercelRepoJson?: () => string | null;
  /** `vercel env ls --json`; null when not logged in / not linked / failed. */
  vercelEnvJson: () => string | null;
  /** Names of env files in the app directory (see findEnvFiles); never their contents. */
  envFiles: () => string[];
  /** ~/.config/gtm/decisions.json (throws when unreadable). */
  decisions: () => Decisions;
  /** Silent (not secret) Keychain values: backup public key and the two verify keys; null when absent. */
  keychainPublic?: (service: string) => string | null;
  /** Last `pnpm backup:status` record. */
  backupStatus?: () => BackupStatus | null;
  /** Age in days of the newest ~/GTM-backups/*.gtmbak (null: none). */
  localBackupAgeDays?: () => number | null;
  /** What src/server/backup/trust.ts pins (default: the repo's file; tests inject). */
  pinnedTrust?: () => { encryptionKeyId: string | null; signerIds: string[] };
};

export function runDoctor(probes: DoctorProbes, services: KeychainServices, google = googleKeychainServices()): Row[] {
  const rows: Row[] = [checkNode(probes.nodeVersion), checkFileVault(probes.fileVault())];

  let prodEnvReady = false;
  try {
    const env = probes.prodEnv();
    prodEnvReady = true;
    rows.push(checkProdEnv(null));
    const subs = checkGoogleAdminSubs(env.googleAdminSubsDropped);
    if (subs) rows.push(subs);
    rows.push(checkBlobStoreIdEnv(env.blobStoreId));
  } catch (err) {
    rows.push(checkProdEnv(err instanceof Error ? err.message : "prod.env invalid"));
  }

  const all = [
    services.admin, services.app, services.backup, services.authSecret, services.cronSecret, services.prePiiKey,
    services.backupPrivateKey, services.backupPublicKey, services.backupAccessKey,
    services.backupCronSigningKey, services.backupCronVerifyKey, services.backupMacSigningKey, services.backupMacVerifyKey,
  ];
  const present = Object.fromEntries(all.map((s) => [s, probes.keychainHas(s)]));
  const leftovers = [services.app, services.backup].map((s) => `${s}.next`).filter((s) => probes.keychainHas(s));
  rows.push(...checkKeychainItems(present, leftovers));
  rows.push(checkGoogleKeychain({ [google.clientId]: probes.keychainHas(google.clientId), [google.clientSecret]: probes.keychainHas(google.clientSecret) }));
  rows.push(
    checkKeychainAcl(
      probes.keychainDump(),
      [services.admin, services.authSecret, services.prePiiKey, services.backupPrivateKey, services.backupAccessKey, services.backupCronSigningKey, services.backupMacSigningKey, google.clientSecret],
      [services.app, services.backup, services.cronSecret, services.backupPublicKey, services.backupCronVerifyKey, services.backupMacVerifyKey, google.clientId],
    ),
  );
  const pub = probes.keychainPublic ?? (() => null);
  const safely = <T,>(f: () => T): T | null => {
    try {
      return f();
    } catch {
      return null;
    }
  };
  const encPub = pub(services.backupPublicKey);
  const cronV = pub(services.backupCronVerifyKey);
  const macV = pub(services.backupMacVerifyKey);
  rows.push(
    checkBackupPins(
      { encryptionKeyId: encPub ? safely(() => keyIdOfPublicKey(encPub)) : null, cronSignerId: cronV ? safely(() => signerIdOf(cronV)) : null, macSignerId: macV ? safely(() => signerIdOf(macV)) : null },
      (probes.pinnedTrust ?? (() => ({ encryptionKeyId: BACKUP_ENCRYPTION_KEY_ID, signerIds: BACKUP_SIGNERS.map((x) => signerIdOf(x.publicKey)) })))(),
      prodEnvReady,
    ),
  );
  rows.push(checkBackupStatus((probes.backupStatus ?? (() => null))(), new Date(), STATUS_RECORD_MAX_AGE_DAYS));
  rows.push(checkLocalBackupCopy((probes.localBackupAgeDays ?? (() => null))(), LOCAL_COPY_MAX_AGE_DAYS));

  let decisions: Decisions = {};
  try {
    decisions = probes.decisions();
    const scope = decisions.integrationScope;
    rows.push({
      check: "Decision integration-scope (setup:decide)",
      status: scope ? "PASS" : "TODO",
      detail: scope ? `${scope.value} (${scope.decidedAt})` : "not recorded",
      ...(scope ? {} : { fix: "pnpm setup:decide integration-scope <production-only|all-envs-accepted> (SETUP.md phase 0)" }),
    });
  } catch (err) {
    rows.push({ check: "Decision integration-scope (setup:decide)", status: "FAIL", detail: err instanceof Error ? err.message : "unreadable" });
  }

  rows.push(checkVercelCli(probes.vercelVersion(), VERCEL_CLI_VERSION));
  rows.push(checkEnvFiles(probes.envFiles()));
  const linked = checkVercelLinked(probes.vercelProjectJson(), (probes.vercelRepoJson ?? (() => null))());
  rows.push(linked);
  if (linked.status === "PASS") {
    const json = probes.vercelEnvJson();
    if (json === null) {
      rows.push({ check: "Vercel environment variables", status: "TODO", detail: "vercel env ls failed", fix: "pnpm vercel login" });
    } else {
      try {
        const entries = parseVercelEnvList(json);
        rows.push(...checkVercelEnv(entries, PRODUCTION_VAR_NAMES, decisions), checkGoogleVercelEnv(entries), checkBlobStoreVar(entries));
      } catch (err) {
        rows.push({ check: "Vercel environment variables", status: "TODO", detail: err instanceof Error ? err.message : "unreadable" });
      }
    }
  }
  rows.push({
    check: "MFA on GitHub, Vercel and email (U1)",
    status: "TODO",
    detail: "cannot be checked from the Mac",
    fix: "Confirm it yourself in each account's security settings.",
  });
  return rows;
}

function out(cmd: string, args: string[], timeoutMs = 20_000): string | null {
  const r = spawnSync(cmd, args, { encoding: "utf8", timeout: timeoutMs, stdio: ["ignore", "pipe", "ignore"] });
  return r.status === 0 ? r.stdout : null;
}

/** Real probes. `keychain` (a keychain file) and `prodEnvFile` are injectable for tests. */
export function realProbes(opts: { repoDir: string; keychain?: string; prodEnvFile?: string; decisionsFile?: string }): DoctorProbes {
  const kc = opts.keychain ? [opts.keychain] : [];
  return {
    // Only public (silent, not secret) items: a public key or a verify key, never a password or a private key.
    keychainPublic: (service) => {
      if (!/-(backup-public-key|backup-cron-verify-key|backup-mac-verify-key)$/.test(service) || !keychainHas(service, { keychain: opts.keychain })) return null;
      try {
        return keychainPassword(service, { keychain: opts.keychain });
      } catch {
        return null;
      }
    },
    backupStatus: () => readStatusRecord(),
    localBackupAgeDays: () => newestLocalBackupAgeDays(),
    nodeVersion: process.version,
    fileVault: () => out("/usr/bin/fdesetup", ["status"]),
    prodEnv: () => loadProdEnv(opts.prodEnvFile),
    decisions: () => readDecisions(opts.decisionsFile),
    keychainHas: (service) => keychainHas(service, { keychain: opts.keychain }),
    // A timeout guards against a Keychain dialog: the ACL check is then skipped.
    keychainDump: () => out(SECURITY_BIN, ["dump-keychain", "-a", ...kc], 15_000),
    vercelVersion: () => out("pnpm", [...VERCEL_BASE, "--version"], 180_000),
    envFiles: () => {
      const list = (dir: string) => {
        try {
          return readdirSync(dir);
        } catch {
          return [];
        }
      };
      return findEnvFiles(list(opts.repoDir), list(path.join(opts.repoDir, ".vercel")));
    },
    vercelProjectJson: () => {
      const file = path.join(opts.repoDir, ".vercel", "project.json");
      return existsSync(file) ? readFileSync(file, "utf8") : null;
    },
    vercelRepoJson: () => {
      const file = path.join(opts.repoDir, ".vercel", "repo.json");
      return existsSync(file) ? readFileSync(file, "utf8") : null;
    },
    vercelEnvJson: () => out("pnpm", [...VERCEL_BASE, "env", "ls", "--json"], 120_000),
  };
}
