// pnpm unlock-user [--target production] <email>
// Clears every sign-in failure counter of the email (plan §3.5), optionally sets
// a new password (hidden prompt, never argv), in one transaction with user_audit.
// Production: owner role via the direct host, HMAC key from Keychain
// "gtm-auth-secret", and you retype the database name.
import { ask, askHidden, confirmDatabase, requireTty } from "./lib/prompt";
import { openTarget, readHashKey } from "./lib/target-db";
import { unlockUser } from "./lib/unlock-user-core";

async function main() {
  requireTty();
  const argv = process.argv.slice(2);
  const email = argv.filter((a, i) => !a.startsWith("--") && argv[i - 1] !== "--target")[0];
  if (!email) throw new Error("Usage: pnpm unlock-user [--target production] <email>");
  const target = openTarget(argv);
  try {
    if (target.kind === "production") await confirmDatabase(target.database);
    const hashKey = readHashKey(target.kind);
    let newPassword: string | undefined;
    if ((await ask("Also set a new password? (y/N): ")).toLowerCase() === "y") {
      newPassword = await askHidden("New password (12-128 characters, hidden): ");
      if (newPassword !== (await askHidden("Repeat password: "))) throw new Error("The passwords do not match.");
    }
    const r = await unlockUser(target.pool, { email, newPassword }, hashKey);
    console.log(`Cleared ${r.failuresCleared} failure counter(s).${r.userFound ? "" : " No user has this email."}`);
    if (r.passwordReset) console.log("Password set; the user's sessions were revoked and must_change_password is off.");
    if (r.failuresCleared === 0) {
      console.warn(
        "WARNING: 0 rows deleted. If this email was locked or just failed a sign-in, the Keychain gtm-auth-secret may differ from BETTER_AUTH_SECRET on Vercel (SETUP.md phase 7). Stop and check.",
      );
    }
  } finally {
    await target.pool.end();
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : "Failed.");
  process.exit(1);
});
