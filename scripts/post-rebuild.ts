// pnpm post-rebuild --target production --keep <email>   (also --target local)
// Run after rebuilding the database from a backup (docs/operations.md, PLAN
// M0.10): keeps only your approved admin account usable, disables every other
// account (other admins too) until you review and unlock them, revokes their
// sessions, writes user_audit and raises app_meta.data_version.
// Production: owner role via the direct host, HMAC key from Keychain
// "gtm-auth-secret", and you retype the database name.
import { confirmDatabase } from "./lib/prompt";
import { postRebuild } from "./lib/post-rebuild-core";
import { openTarget, readHashKey } from "./lib/target-db";

async function main() {
  const argv = process.argv.slice(2);
  const i = argv.indexOf("--keep");
  const keep = i === -1 ? undefined : argv[i + 1];
  if (!keep || keep.startsWith("--")) throw new Error("Usage: pnpm post-rebuild --target <production|local> --keep <your admin email>");
  if (!argv.includes("--target")) throw new Error("Give --target production or --target local explicitly.");
  const target = openTarget(argv);
  try {
    if (target.kind === "production") await confirmDatabase(target.database);
    const r = await postRebuild(target.pool, keep, readHashKey(target.kind));
    console.log(`Kept your admin account. Disabled ${r.disabled} other account(s), revoked ${r.sessionsRevoked} session(s); data_version is now ${r.dataVersion}.`);
    console.log(`Removed ${r.accountsRemoved} sign-in method(s) of your account (password, Google). Set a fresh password now: pnpm create-admin --target ${target.kind} (same email), or, for an @gmail.com admin, sign in with Google again (it links anew).`);
    if (r.failuresCleared === 0) {
      console.warn(
        "WARNING: 0 failure counters cleared for your admin email. That is expected right after a rebuild (backups carry no auth_failures rows). " +
          "If your admin account is locked out, the Keychain gtm-auth-secret may differ from BETTER_AUTH_SECRET on Vercel: check with pnpm check:db --target production --hmac-canary <email>.",
      );
    } else {
      console.log(`Cleared ${r.failuresCleared} failure counter(s) of your admin email.`);
    }
    console.log("Review the disabled accounts on the Users page and unlock them one by one. Then run pnpm check:db.");
  } finally {
    await target.pool.end();
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : "post-rebuild failed.");
  process.exit(1);
});
