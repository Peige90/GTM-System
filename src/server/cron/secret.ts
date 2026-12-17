import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Fail-closed check of Vercel Cron's `Authorization: Bearer <CRON_SECRET>`.
 * No secret configured → always false. Compares fixed-length digests in
 * constant time so neither length nor content leaks through timing.
 */
export function isCronAuthorized(authorization: string | null, secret: string | undefined): boolean {
  if (!secret || secret.length < 16 || !authorization) return false;
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(authorization), digest(`Bearer ${secret}`));
}
