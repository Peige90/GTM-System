// Function duration of the import path (G3, build plan §4 perf). Vercel Hobby
// with Fluid compute: default and maximum 300 s per function (docs
// vercel.com/docs/functions/configuring-functions/duration, updated 2026-12-16).
// Next.js needs a literal `export const maxDuration` in the route / page file;
// tests/unit/import-limits.test.ts checks that every import entry point exports
// this value. The engine must stay under half of it (perf test).
export const IMPORT_MAX_DURATION_S = 300;
export const IMPORT_ENGINE_BUDGET_MS = (IMPORT_MAX_DURATION_S * 1000) / 2;

/** PLAN M3b / §8: upload limits. */
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
export const MAX_IMPORT_ROWS = 5_000;
/**
 * Re-import of a file the app exported (D9), decided by the user 27/12 (gate G5, PLAN §8 changed): only the
 * Accounts and Prospects rows count (D9 skips Deals). Cap lowered from 20,000 to 10,000 by the user on 27/12
 * (G6: the 20,000-row run could not be measured on Vercel before the data migration; 10,000 is ≈ 2× a full export
 * of the real database, ≈ 4,750 such rows). Perf: tests/integration/perf-app-export.test.ts; on production,
 * `pnpm smoke:prod --perf` (preview only, discarded).
 */
export const MAX_APP_EXPORT_ROWS = 10_000;
/** Staged (not yet committed) imports one admin may hold at a time (G3 security review). */
export const MAX_STAGED_PER_ADMIN = 5;

/** Export route (G5, PLAN M6): same Vercel Hobby maximum; the real-size export must stay well under it (perf test). */
export const EXPORT_MAX_DURATION_S = 300;
/** Request body of POST /api/export: a selection of ≤ 5,000 ids is ≈ 200 KB of JSON. */
export const MAX_EXPORT_BODY_BYTES = 256 * 1024;
