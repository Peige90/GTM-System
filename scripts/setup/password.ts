// Random passwords and secrets that meet Neon's role password policy
// (setup plan §3.3): [A-Za-z0-9] from crypto.randomInt (~5.95 bits per
// character, 32 characters ≈ 190 bits), regenerated if any character repeats
// three times in a row.
import { randomInt } from "node:crypto";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
export const PASSWORD_LENGTH = 32;

export function meetsPolicy(value: string, length = PASSWORD_LENGTH): boolean {
  return value.length === length && /^[A-Za-z0-9]+$/.test(value) && !/(.)\1\1/.test(value);
}

export function generatePassword(length = PASSWORD_LENGTH): string {
  if (!Number.isInteger(length) || length < 24) throw new Error("password length must be an integer >= 24");
  for (;;) {
    let s = "";
    for (let i = 0; i < length; i++) s += ALPHABET[randomInt(ALPHABET.length)];
    if (meetsPolicy(s, length)) return s;
  }
}
