// pnpm test:e2e [playwright args] — PLAN §7 E2E: a throwaway Postgres
// (tests/support/test-db.ts: embedded locally, the CI service in CI), the app
// as a local production build (`next build`, then `next start`) connected as
// gtm_app, then `playwright test`. Everything is torn down afterwards.
// E2E_SKIP_BUILD=1 reuses an existing .next build.
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { freePort, startTestDatabase } from "../../tests/support/test-db";

const root = path.resolve(import.meta.dirname, "../..");
const bin = (name: string) => path.join(root, "node_modules/.bin", name);

function run(cmd: string, args: string[], env: NodeJS.ProcessEnv): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: root, env, stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
}

async function waitForServer(url: string, child: ChildProcess, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`next start exited early (code ${child.exitCode}).`);
    try {
      const res = await fetch(url, { redirect: "manual" });
      if (res.status < 500) return;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error("next start did not answer in time.");
}

async function main() {
  const db = await startTestDatabase({ viaPooler: false });
  let server: ChildProcess | undefined;
  // Server output also goes to a file, so a test can prove what is not logged (H1).
  const logDir = await mkdtemp(path.join(tmpdir(), "gtm-e2e-"));
  const serverLog = path.join(logDir, "server.log");
  try {
    const port = await freePort();
    const baseURL = `http://localhost:${port}`;
    const appEnv: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: "production",
      APP_DATABASE_URL: db.appUrl,
      BETTER_AUTH_URL: baseURL,
      BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
      CRON_SECRET: randomBytes(24).toString("hex"),
      APP_TIMEZONE: "Asia/Ho_Chi_Minh",
    };
    // Never point a local server at a Vercel environment.
    delete appEnv.VERCEL_ENV;

    if (process.env.E2E_SKIP_BUILD !== "1") {
      const code = await run(bin("next"), ["build"], appEnv);
      if (code !== 0) throw new Error(`next build failed (exit ${code}).`);
    }
    server = spawn(bin("next"), ["start", "-p", String(port), "-H", "127.0.0.1"], { cwd: root, env: appEnv, stdio: ["ignore", "pipe", "pipe"] });
    const logFile = createWriteStream(serverLog);
    server.stdout!.on("data", (d: Buffer) => (process.stdout.write(d), logFile.write(d)));
    server.stderr!.on("data", (d: Buffer) => (process.stderr.write(d), logFile.write(d)));
    await waitForServer(`http://127.0.0.1:${port}/login`, server);

    const code = await run(bin("playwright"), ["test", ...process.argv.slice(2)], {
      ...process.env,
      E2E_BASE_URL: baseURL,
      E2E_CRON_SECRET: appEnv.CRON_SECRET,
      E2E_OWNER_URL: db.ownerUrl,
      E2E_SERVER_LOG: serverLog,
    });
    process.exitCode = code;
  } finally {
    if (server && server.exitCode === null) {
      server.kill("SIGTERM");
      await new Promise((r) => server!.once("exit", r));
    }
    await db.stop();
    await rm(logDir, { recursive: true, force: true });
  }
}

// Exit explicitly: embedded-postgres registers async-exit-hook, whose beforeExit
// handler calls process.exit(0) and would turn a failed Playwright run into a pass.
main().then(
  () => process.exit(process.exitCode ?? 0),
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : "e2e run failed");
    process.exit(1);
  },
);
