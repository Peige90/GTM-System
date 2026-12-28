import { backupAccessDeps } from "@/server/auth/backup-access";
import { handleBackupAccess } from "@/server/backup/access";

// The Mac's read-only door to the private backup store (src/server/backup/access.ts): no browser
// session; every request is signed with BACKUP_ACCESS_KEY (HMAC, ±120 s, no replay, per-IP limit).
// Answers backup names or a 10-minute presigned GET URL, never the bytes; always no-store.
// POST handlers run per request on the Node.js runtime (Cache Components forbids the `dynamic` and
// `runtime` segment exports), so the Blob SDK sees this request's OIDC token.
export async function POST(request: Request): Promise<Response> {
  return handleBackupAccess(request, backupAccessDeps(process.env.BACKUP_ACCESS_KEY));
}
