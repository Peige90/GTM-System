// pnpm create-admin [--target production]: create the first admin (plan §3.5, U9).
// Email, name and password are typed at the prompt; the password is hidden,
// never taken from argv and never logged. Production: owner role via the
// direct host, HMAC key from Keychain "gtm-auth-secret", and you retype the
// database name.
import { createAdmin, validateNewAdmin } from "./lib/create-admin-core";
import { ask, askHidden, confirmDatabase } from "./lib/prompt";
import { openTarget, readHashKey } from "./lib/target-db";

async function main() {
  if (!process.stdin.isTTY) throw new Error("Run this in an interactive terminal (the password prompt must be hidden).");
  const target = openTarget();
  try {
    if (target.kind === "production") await confirmDatabase(target.database);
    const hashKey = readHashKey(target.kind);
    const email = await ask("Admin email: ");
    const name = (await ask("Display name: ")) || "Admin";
    const password = await askHidden("Password (12-128 characters, hidden): ");
    const confirm = await askHidden("Repeat password: ");
    if (password !== confirm) throw new Error("The passwords do not match.");
    const problem = validateNewAdmin({ email, name, password });
    if (problem) throw new Error(problem);
    await createAdmin(target.pool, { email, name, password }, hashKey);
    console.log(target.kind === "production" ? "Admin created. Sign in at GTM_PROD_URL/login." : "Admin created. Sign in at /login.");
  } finally {
    await target.pool.end();
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : "Failed.");
  process.exit(1);
});
