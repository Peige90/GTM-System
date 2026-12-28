// pnpm create-admin [--target production]: create the first admin (plan §3.5, U9).
// Email, name and password are typed at the prompt; the password is hidden,
// never taken from argv and never logged. Production: owner role via the
// direct host, HMAC key from Keychain "gtm-auth-secret", and you retype the
// database name.
//
// pnpm create-admin --google-only --email <address>@gmail.com --name <name> [--target production]
// (user request 28/12): an admin with no password at all, who signs in with
// Google once Google sign-in is configured (SETUP.md phase 9).
import { createAdmin, createGoogleOnlyAdmin, parseCreateAdminArgs, validateGoogleOnlyAdmin, validateNewAdmin } from "./lib/create-admin-core";
import { ask, askHidden, confirmAdminEmail, confirmDatabase } from "./lib/prompt";
import { openTarget, readHashKey } from "./lib/target-db";

async function main() {
  const args = parseCreateAdminArgs(process.argv.slice(2));
  if (args.googleOnly) {
    const problem = validateGoogleOnlyAdmin(args);
    if (problem) throw new Error(problem);
  }
  if (!process.stdin.isTTY) throw new Error("Run this in an interactive terminal (the email is retyped and the password prompt must be hidden).");
  const target = openTarget();
  try {
    if (target.kind === "production") await confirmDatabase(target.database);
    const hashKey = readHashKey(target.kind);
    const signIn = target.kind === "production" ? "GTM_PROD_URL/login" : "/login";
    if (args.googleOnly) {
      await confirmAdminEmail(args.email);
      await createGoogleOnlyAdmin(target.pool, { email: args.email, name: args.name }, hashKey);
      console.log(`Google-only admin created (no password). Sign in with Google at ${signIn} once Google sign-in is configured (SETUP.md phase 9).`);
      return;
    }
    const email = await ask("Admin email: ");
    await confirmAdminEmail(email);
    const name = (await ask("Display name: ")) || "Admin";
    const password = await askHidden("Password (12-128 characters, hidden): ");
    const confirm = await askHidden("Repeat password: ");
    if (password !== confirm) throw new Error("The passwords do not match.");
    const problem = validateNewAdmin({ email, name, password });
    if (problem) throw new Error(problem);
    await createAdmin(target.pool, { email, name, password }, hashKey);
    console.log(`Admin created. Sign in at ${signIn}.`);
  } finally {
    await target.pool.end();
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : "Failed.");
  process.exit(1);
});
