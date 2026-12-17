import { runDailyCleanupNow } from "@/server/cron/daily";
import { isCronAuthorized } from "@/server/cron/secret";

// The only route that skips requireUser(): Vercel Cron calls it with
// `Authorization: Bearer <CRON_SECRET>` (plan M0.9). Responses carry no body.
export async function GET(request: Request): Promise<Response> {
  if (!isCronAuthorized(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return new Response(null, { status: 401 });
  }
  try {
    const result = await runDailyCleanupNow();
    console.info(JSON.stringify({ event: "cron_daily", ...result }));
    return new Response(null, { status: 200 });
  } catch (err) {
    console.error(JSON.stringify({ event: "cron_daily_failed", message: err instanceof Error ? err.message : "unknown" }));
    return new Response(null, { status: 500 });
  }
}
