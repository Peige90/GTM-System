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
  /** Plain Backspaces that removed a character. Input methods (EVKey, OpenKey, Unikey…) rewrite keys by sending Backspaces. */
  deleted: number;
  /** Characters skipped so far inside a string sequence (capped). */
  skipped: number;
  /** An escape sequence that has started but not ended yet (it can span chunks). */
  pending: string;
  /** Inside a string sequence (OSC/DCS/APC: ESC ] … BEL or ESC \) or past an over-long CSI: skip until it ends. */
  skip: "" | "string" | "csi";
  state: "reading" | "done" | "cancelled";
}

export function hiddenInput(): HiddenInput {
  return { value: "", ignored: 0, deleted: 0, skipped: 0, pending: "", skip: "", state: "reading" };
}

const ESC = "\u001b";
// Complete once the final byte arrives:
//   CSI  ESC [ params intermediates final(@-~)   arrows, focus in/out (ESC[I / ESC[O), bracketed paste ESC[200~ / ESC[201~
//   SS3  ESC O x                                 arrows/F-keys in application mode
//   other ESC x (Alt+key), x not ESC, [, O, ], P, _ (those start longer sequences)
const COMPLETE_ESCAPE = /^\u001b(?:\[[0-?]*[ -/]*[@-~]|O[^\u001b]|[^\u001b[O\]P_])$/;
const STRING_START = /^\u001b[\]P_]$/;
const MAX_ESCAPE = 32;
const MAX_STRING = 512;
const LINE_END = new Set(["\r", "\n", "\u0003"]);

/** Option+Backspace / Ctrl-W: the word before the cursor, as a shell deletes it. */
function deleteWord(value: string): string {
  return value.replace(/\S*\s*$/u, "");
}

/**
 * Feed one chunk of raw keystrokes. Enter ends the line, Ctrl-C cancels,
 * Backspace deletes one character, Option+Backspace or Ctrl-W one word, Ctrl-U
 * the line. Escape sequences the terminal sends on its own (focus reports when
 * the pane is clicked, arrows, paste markers, replies to queries) and other
 * control characters are dropped and counted, never typed into the password;
 * Enter and Ctrl-C always work, even right after Esc. Better Auth hashes the
 * NFKC form (scrypt over password.normalize("NFKC")), so a browser and these
 * scripts agree whatever the form; NFC here only keeps the length shown and the
 * 12-character check honest.
 */
export function feedHidden(input: HiddenInput, chunk: string): HiddenInput {
  let { value, ignored, deleted, skipped, pending, skip } = input;
  const chars = Array.from(chunk);
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!;
    if (skip === "string") {
      // Ends at BEL or ST (ESC \); any other ESC ends it and starts a new sequence (ECMA-48).
      // Enter / Ctrl-C still end the line; a string longer than MAX_STRING stops being skipped.
      if (pending === ESC) {
        skip = "";
        skipped = 0;
        if (ch === "\\") pending = "";
        else i--; // re-read ch as the second byte of a new escape sequence
      } else if (ch === "\u0007") {
        skip = "";
        skipped = 0;
      } else if (ch === ESC) pending = ESC;
      else if (LINE_END.has(ch) || ++skipped > MAX_STRING) {
        skip = "";
        skipped = 0;
        if (LINE_END.has(ch)) i--;
      }
      continue;
    }
    if (skip === "csi") {
      if (LINE_END.has(ch) || ch === ESC) {
        skip = "";
        i--;
      } else if (/[@-~]/.test(ch)) skip = "";
      continue;
    }
    if (pending) {
      if (LINE_END.has(ch)) {
        // A lone Esc must not swallow Enter or Ctrl-C.
        ignored++;
        pending = "";
        i--;
        continue;
      }
      if (ch === ESC) {
        // ESC ESC [A (Alt+arrow): the first ESC alone, the second starts the sequence.
        ignored++;
        pending = ESC;
        continue;
      }
      if (pending === ESC && (ch === "\u007f" || ch === "\b")) {
        // Option+Backspace with "Use Option as Meta": delete a word, as the user meant.
        pending = "";
        value = deleteWord(value);
        continue;
      }
      if (pending.length > 1 && !/[\x20-\x7e]/.test(ch)) {
        // Not part of a CSI/SS3: the sequence was malformed; re-read ch as typed.
        ignored++;
        pending = "";
        i--;
        continue;
      }
      pending += ch;
      if (STRING_START.test(pending)) {
        ignored++;
        pending = "";
        // A terminal's reply arrives in one write; a typed Esc then "]", "P" or "_" (or
        // Option+] as Meta) comes alone, and is an Alt+key, not the start of a string.
        if (i < chars.length - 1) skip = "string";
      } else if (COMPLETE_ESCAPE.test(pending)) {
        ignored++;
        pending = "";
      } else if (pending.length > MAX_ESCAPE) {
        ignored++;
        pending = "";
        skip = "csi";
      }
      continue;
    }
    if (ch === ESC) {
      pending = ch;
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      // Keys after Enter in the same chunk belong to no line: count them, never keep them.
      const rest = chars.length - i - 1;
      return { value: value.normalize("NFC"), ignored: ignored + (rest > 0 ? 1 : 0), deleted, skipped: 0, pending: "", skip: "", state: "done" };
    }
    if (ch === "\u0003") return { value: "", ignored, deleted, skipped: 0, pending: "", skip: "", state: "cancelled" };
    if (ch === "\u007f" || ch === "\b") {
      if (value) deleted++;
      value = Array.from(value).slice(0, -1).join("");
      continue;
    }
    if (ch === "\u0017") {
      value = deleteWord(value);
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
  return { value, ignored, deleted, skipped, pending, skip, state: "reading" };
}

/**
 * A note shown after a hidden entry, never the entry itself. A browser turns
 * input methods off in password fields, a terminal does not. With a Vietnamese
 * input method on (Telex/VNI, EVKey, OpenKey, Unikey) the same keys can give
 * another password than at /login: "dd" → "đ", "s" after a vowel → a tone, and
 * a doubled tone key cancels itself ("pass" → "pas"), still plain ASCII. The
 * length and the Backspace count are the clues.
 */
export function hiddenEntryNote(input: HiddenInput): string {
  const parts = [`${Array.from(input.value).length} characters received: check that is the length you typed`];
  if (input.deleted) parts.push(`${input.deleted} Backspace(s): if you did not press Backspace, an input method rewrote your keys`);
  if (input.ignored) parts.push(`${input.ignored} terminal control sequence(s) ignored`);
  if (/[^\x20-\x7e]/.test(input.value)) parts.push("contains non-ASCII letters");
  if (input.deleted || /[^\x20-\x7e]/.test(input.value)) parts.push("if a Vietnamese input method is on, switch to ABC and type it again");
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
