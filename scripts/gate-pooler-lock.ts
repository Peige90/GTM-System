// Gate M0.11, run ONCE from the Mac against production BEFORE any customer data
// exists (plan M0.11). Usage: pnpm gate:pooler-lock --target production
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "pg";
import { judgeGate, runGate } from "./lib/gate-core";
import { writeEvidence } from "./lib/evidence";
import { KEYCHAIN, assertProductionPrefix, keychainPassword, pgUrl } from "./lib/keychain";
import { loadProdEnv } from "./lib/prod-env";

async function tlsProbe(url: string, host: string, ca?: string): Promise<boolean> {
  const client = new Client({
    connectionString: url,
    ssl: { rejectUnauthorized: true, servername: host, ...(ca ? { ca } : {}) },
    enableChannelBinding: true,
  });
  try {
    await client.connect();
    await client.query("SELECT 1");
    return true;
  } catch {
    return false;
  } finally {
    await client.end().catch(() => {});
  }
}

function throwawayCa(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "gtm-ca-"));
  try {
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=gtm-wrong-ca",
      "-keyout", path.join(dir, "k.pem"), "-out", path.join(dir, "c.pem")], { stdio: "ignore" });
    return readFileSync(path.join(dir, "c.pem"), "utf8");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv[argv.indexOf("--target") + 1] !== "production" || !argv.includes("--target")) {
    throw new Error("Run with --target production.");
  }
  assertProductionPrefix();
  // loadProdEnv refuses a pooled host without -pooler and a direct host with it.
  const hosts = loadProdEnv();

  const ownerUrl = pgUrl(hosts.ownerRole, keychainPassword(KEYCHAIN.admin), hosts.directHost, hosts.database);
  const appUrl = pgUrl("gtm_app", keychainPassword(KEYCHAIN.app), hosts.poolerHost, hosts.database);
  // SCRAM channel binding (SCRAM-SHA-256-PLUS) on top of TLS verify-full.
  const ssl = (host: string) => ({ ssl: { rejectUnauthorized: true, servername: host }, enableChannelBinding: true });

  const log: string[] = [];
  const say = (line: string) => {
    log.push(line);
    console.log(line);
  };

  const tlsPooled = await tlsProbe(appUrl, hosts.poolerHost);
  const tlsDirect = await tlsProbe(ownerUrl, hosts.directHost);
  const tlsWrongCa = await tlsProbe(appUrl, hosts.poolerHost, throwawayCa());
  say(`TLS verify-full pooled: ${tlsPooled ? "ok" : "FAILED"}; direct: ${tlsDirect ? "ok" : "FAILED"}; wrong CA refused: ${tlsWrongCa ? "NO" : "yes"}`);

  // Owner pool talks to the direct host, app pools to the pooler; each needs its own servername.
  const base = { ownerUrl, appUrl, clients: 5, sleepSeconds: 0.3 };
  const withSsl = { ownerPoolOptions: ssl(hosts.directHost), appPoolOptions: ssl(hosts.poolerHost) };
  const locked = await runGate({ ...base, ...withSsl, useLock: true });
  let control = await runGate({ ...base, ...withSsl, useLock: false });
  if (control.finalCounter >= control.clients) control = await runGate({ ...base, ...withSsl, clients: 10, sleepSeconds: 0.6, useLock: false });
  say(`with lock: counter ${locked.finalCounter}/${locked.clients}, backends ${locked.distinctBackends}, overlaps ${locked.overlaps}`);
  say(`control without lock: counter ${control.finalCounter}/${control.clients}`);

  const verdict = judgeGate(locked, control);
  const tlsOk = tlsPooled && tlsDirect && !tlsWrongCa;
  const pass = verdict.pass && tlsOk;
  say(pass ? "GATE M0.11 PASSED (P-7)" : `GATE M0.11 FAILED: ${[...verdict.reasons, ...(tlsOk ? [] : ["TLS check failed"])].join("; ")}`);
  if (!pass) say("If the lock fails through the pooler, switch the app to the direct connection string (plan §3.2) and rerun.");

  const file = writeEvidence("gate-m0.11", log);
  console.log(`Evidence saved to ${file}`);
  process.exitCode = pass ? 0 : 1;
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : "gate failed");
  process.exitCode = 1;
});
