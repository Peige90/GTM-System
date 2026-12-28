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

/** What a hidden-input buffer holds while keys arrive (pure: unit-tested). */
export interface HiddenInput {
  value: string;
  /** Terminal control sequences or control characters that were dropped, not typed into the value. */
  ignored: number;
  /** Bytes of an escape sequence that has started but not ended yet (it can span chunks). */
  pending: string;
  state: "reading" | "done" | "cancelled";
}

export function hiddenInput(): HiddenInput {
  return { value: "", ignored: 0, pending: "", state: "reading" };
}

// An escape sequence is complete once its final byte arrives:
//   CSI  ESC [ params intermediates final(@-~)   arrows, focus in/out (ESC[I / ESC[O), bracketed paste ESC[200~ / ESC[201~
//   SS3  ESC O x                                 arrows/F-keys in application mode
//   other ESC x (Alt+key)
const COMPLETE_ESCAPE = /^\u001b(?:\[[0-?]*[ -/]*[@-~]|O.|[^[O])$/;
const MAX_ESCAPE = 32;

/**
 * Feed one chunk of raw keystrokes. Enter ends the line, Ctrl-C cancels,
 * Backspace deletes one character, Ctrl-U clears the line. Escape sequences the
 * terminal sends on its own (focus reports when the pane is clicked, arrows,
 * paste markers) and other control characters are dropped and counted, never
 * typed into the password. The value is NFC-normalized when the line ends, as
 * a browser form submits it.
 */
export function feedHidden(input: HiddenInput, chunk: string): HiddenInput {
  let { value, ignored, pending } = input;
  for (const ch of chunk) {
    if (pending) {
      pending += ch;
      if (COMPLETE_ESCAPE.test(pending) || pending.length > MAX_ESCAPE) {
        ignored++;
        pending = "";
      }
      continue;
    }
    if (ch === "\u001b") {
      pending = ch;
      continue;
    }
    if (ch === "\r" || ch === "\n") return { value: value.normalize("NFC"), ignored, pending: "", state: "done" };
    if (ch === "\u0003") return { value: "", ignored, pending: "", state: "cancelled" };
    if (ch === "\u007f" || ch === "\b") {
      value = Array.from(value).slice(0, -1).join("");
      continue;
    }
    if (ch === "\u0015") {
      value = "";
      continue;
    }
    const code = ch.codePointAt(0)!;
    if (code < 0x20 || (code >= 0x7f && code < 0xa0)) {
      ignored++;
      continue;
    }
    value += ch;
  }
  return { value, ignored, pending, state: "reading" };
}

/**
 * A note shown after a hidden entry, never the entry itself. A browser turns
 * input methods off in password fields, a terminal does not: with a Vietnamese
 * input method on (Telex/VNI), keys like "w", "dd" or "s" after a vowel arrive as
 * "ư", "đ", "é", so the same keys give a different password than at /login.
 */
export function hiddenEntryNote(input: HiddenInput): string {
  const parts = [`${Array.from(input.value).length} characters`];
  if (input.ignored) parts.push(`${input.ignored} terminal control sequence(s) ignored`);
  if (/[^\x20-\x7e]/.test(input.value)) parts.push("contains non-ASCII letters: if a Vietnamese input method (Telex/VNI) is on, switch to ABC and type it again");
  return `(${parts.join("; ")})`;
}

/** Read a line from a TTY without echoing it. */
export function askHidden(question: string): Promise<string> {
  const stdin = process.stdin;
  process.stdout.write(question);
  return new Promise((resolve, reject) => {
    let input = hiddenInput();
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    const finish = () => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener("data", onData);
      // Never the value: only its length and what was dropped, so a mangled entry can be spotted.
      process.stdout.write(input.state === "done" ? ` ${hiddenEntryNote(input)}\n` : "\n");
      if (input.state === "cancelled") reject(new Error("Cancelled."));
      else resolve(input.value);
    };
    const onData = (chunk: string) => {
      input = feedHidden(input, chunk);
      if (input.state !== "reading") finish();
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
