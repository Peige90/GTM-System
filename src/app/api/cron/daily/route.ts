import { runDailyBackup } from "@/server/backup/daily";
import { blobStore } from "@/server/backup/store";
import { runDailyCleanupNow } from "@/server/cron/daily";
import { isCronAuthorized } from "@/server/cron/secret";

// The only route that skips requireUser(): Vercel Cron calls it with
// `Authorization: Bearer <CRON_SECRET>` (plan M0.9). Responses carry no body.
// One cron entry runs both daily jobs, each with its own result: the cleanup (as
// gtm_app) and the encrypted backup to the private Blob store (as gtm_backup,
// src/server/backup/daily.ts; user decision 27/12), reached by OIDC per request
// (blobStore(), no static token). Either failing answers 500.
export const maxDuration = 300;

export async function GET(request: Request): Promise<Response> {
  if (!isCronAuthorized(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return new Response(null, { status: 401 });
  }
  let ok = true;
  try {
    const result = await runDailyCleanupNow();
    console.info(JSON.stringify({ event: "cron_daily", ...result }));
  } catch (err) {
    ok = false;
    console.error(JSON.stringify({ event: "cron_daily_failed", message: err instanceof Error ? err.message : "unknown" }));
  }
  try {
    const result = await runDailyBackup({
      connectionString: process.env.GTM_BACKUP_DATABASE_URL,
      publicKey: process.env.GTM_BACKUP_PUBLIC_KEY,
      signingKey: process.env.GTM_BACKUP_SIGNING_KEY,
      store: blobStore(),
      vercelEnv: process.env.VERCEL_ENV,
    });
    console.info(JSON.stringify({ event: "cron_backup", ...result }));
  } catch (err) {
    ok = false;
    console.error(JSON.stringify({ event: "cron_backup_failed", message: err instanceof Error ? err.message : "unknown" }));
  }
  return new Response(null, { status: ok ? 200 : 500 });
}
