// Core of `pnpm setup:doctor` (setup plan §3.3): read-only probes feeding the
// pure checks. Probes are injected so tests run against a throwaway keychain
// and fake command output. No probe reads a secret value.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { type KeychainServices, SECURITY_BIN, googleKeychainServices, keychainHas } from "../lib/keychain";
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
  checkPgDump,
  checkProdEnv,
  checkVercelCli,
  checkEnvFiles,
  checkVercelEnv,
  findEnvFiles,
  checkVercelLinked,
  parseVercelEnvList,
} from "./checks";
import { PRODUCTION_VAR_NAMES, VERCEL_BASE, VERCEL_CLI_VERSION } from "./vercel-env-core";

export type DoctorProbes = {
  nodeVersion: string;
  fileVault: () => string | null;
  pgDumpVersion: () => string | null;
  prodEnv: () => ProdEnv;
  keychainHas: (service: string) => boolean;
  /** `security dump-keychain -a` output (attributes/ACLs, no secrets); null when unavailable. */
  keychainDump: () => string | null;
  vercelVersion: () => string | null;
  vercelProjectJson: () => string | null;
  /** `vercel env ls --json`; null when not logged in / not linked / failed. */
  vercelEnvJson: () => string | null;
  /** Names of env files in the app directory (see findEnvFiles); never their contents. */
  envFiles: () => string[];
  /** ~/.config/gtm/decisions.json (throws when unreadable). */
  decisions: () => Decisions;
};

export function runDoctor(probes: DoctorProbes, services: KeychainServices, google = googleKeychainServices()): Row[] {
  const rows: Row[] = [checkNode(probes.nodeVersion), checkFileVault(probes.fileVault())];

  let env: ProdEnv | null = null;
  try {
    env = probes.prodEnv();
    rows.push(checkProdEnv(null));
    const subs = checkGoogleAdminSubs(env.googleAdminSubsDropped);
    if (subs) rows.push(subs);
  } catch (err) {
    rows.push(checkProdEnv(err instanceof Error ? err.message : "prod.env invalid"));
  }
  rows.push(checkPgDump(probes.pgDumpVersion(), env?.pgMajor ?? null));

  const all = [services.admin, services.app, services.backup, services.authSecret, services.cronSecret];
  const present = Object.fromEntries(all.map((s) => [s, probes.keychainHas(s)]));
  const leftovers = [services.app, services.backup].map((s) => `${s}.next`).filter((s) => probes.keychainHas(s));
  rows.push(...checkKeychainItems(present, leftovers));
  rows.push(checkGoogleKeychain({ [google.clientId]: probes.keychainHas(google.clientId), [google.clientSecret]: probes.keychainHas(google.clientSecret) }));
  rows.push(
    checkKeychainAcl(probes.keychainDump(), [services.admin, services.authSecret, google.clientSecret], [services.app, services.backup, services.cronSecret, google.clientId]),
  );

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
  const linked = checkVercelLinked(probes.vercelProjectJson());
  rows.push(linked);
  if (linked.status === "PASS") {
    const json = probes.vercelEnvJson();
    if (json === null) {
      rows.push({ check: "Vercel environment variables", status: "TODO", detail: "vercel env ls failed", fix: "pnpm vercel login" });
    } else {
      try {
        const entries = parseVercelEnvList(json);
        rows.push(...checkVercelEnv(entries, PRODUCTION_VAR_NAMES, decisions), checkGoogleVercelEnv(entries));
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
    nodeVersion: process.version,
    fileVault: () => out("/usr/bin/fdesetup", ["status"]),
    pgDumpVersion: () => {
      for (const bin of ["/opt/homebrew/opt/libpq/bin/pg_dump", "/usr/local/opt/libpq/bin/pg_dump"]) {
        const v = out(bin, ["--version"]);
        if (v !== null) return v;
      }
      return null;
    },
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
    vercelEnvJson: () => out("pnpm", [...VERCEL_BASE, "env", "ls", "--json"], 120_000),
  };
}
