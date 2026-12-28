// Terminal prompts for Mac scripts. Hidden input never echoes, never comes
// from argv and is never logged.
import { createInterface } from "node:readline/promises";

export type Ask = (question: string) => Promise<string>;

export function requireTty(): void {
  if (!process.stdin.isTTY) throw new Error("Run this in an interactive terminal.");
}

export const ask: Ask = async (question) => {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
};

/** Read a line from a TTY without echoing it. */
export function askHidden(question: string): Promise<string> {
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

/**
 * Production write commands ask the user to retype the database name
 * (setup plan Principle 5). There is deliberately no flag to skip this.
 */
export async function confirmDatabase(expected: string, prompt: Ask = askOnTty): Promise<void> {
  const typed = await prompt(`This writes to the PRODUCTION database. Type its name (${expected}) to continue: `);
  if (typed !== expected) throw new Error("The database name does not match. Nothing was changed.");
}

/**
 * create-admin (security review 28/12): the admin email is printed and must be
 * retyped (trimmed, case-insensitive) before anything is written. A mistyped
 * Gmail would otherwise make whoever owns it an admin at its first Google sign-in.
 */
export async function confirmAdminEmail(email: string, prompt: Ask = askOnTty, print: (line: string) => void = console.log): Promise<void> {
  const expected = email.trim().toLowerCase();
  print(`Admin email: ${expected}. Whoever owns this address gets admin rights (with --google-only, at its first Google sign-in).`);
  const typed = await prompt("Retype the admin email to continue: ");
  if (typed.trim().toLowerCase() !== expected) throw new Error("The emails do not match. Nothing was changed.");
}

const askOnTty: Ask = async (question) => {
  requireTty();
  return ask(question);
};
