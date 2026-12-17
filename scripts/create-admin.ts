// pnpm create-admin: create the first admin (plan §3.5, U9).
// Email, name and password are typed at the prompt; the password is hidden,
// never taken from argv and never logged. Local database only for now;
// `--target production` lands in M0.12.
import { createInterface } from "node:readline/promises";
import { createAdmin, validateNewAdmin } from "./lib/create-admin-core";
import { openTarget, readHashKey } from "./lib/target-db";

async function ask(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

/** Read a line from a TTY without echoing it. */
function askHidden(question: string): Promise<string> {
  const stdin = process.stdin;
  process.stdout.write(question);
  return new Promise((resolve, reject) => {
    let value = "";
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    const done = (err?: Error) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener("data", onData);
      process.stdout.write("\n");
      if (err) reject(err);
      else resolve(value);
    };
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") return done();
        if (ch === "\u0003") return done(new Error("Cancelled."));
        if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.on("data", onData);
  });
}

async function main() {
  if (!process.stdin.isTTY) throw new Error("Run this in an interactive terminal (the password prompt must be hidden).");
  const hashKey = readHashKey();
  const { pool } = openTarget();
  try {
    const email = await ask("Admin email: ");
    const name = (await ask("Display name: ")) || "Admin";
    const password = await askHidden("Password (12-128 characters, hidden): ");
    const confirm = await askHidden("Repeat password: ");
    if (password !== confirm) throw new Error("The passwords do not match.");
    const problem = validateNewAdmin({ email, name, password });
    if (problem) throw new Error(problem);
    await createAdmin(pool, { email, name, password }, hashKey);
    console.log("Admin created. Sign in at /login.");
  } finally {
    await pool.end();
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : "Failed.");
  process.exit(1);
});
