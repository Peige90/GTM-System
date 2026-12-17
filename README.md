# GTM System

## Database and auth (M0)

Environment for `next dev` / `next start` (local only; the app refuses any non-local DB host unless `VERCEL_ENV=production`):

- `APP_DATABASE_URL` — the only DB variable the app reads (role `gtm_app` in production).
- `BETTER_AUTH_URL` — the app's own origin (the only trusted origin).
- `BETTER_AUTH_SECRET` — random, at least 32 characters.

Commands:

- `pnpm db:generate` — `drizzle-kit generate`, then `scripts/db/finalize-migrations.ts` appends the
  re-runnable grants block (`scripts/db/grants.ts`: REVOKE PUBLIC, privileges for `gtm_app` / `gtm_backup`
  if those roles exist) to every migration that does not end with it yet. For a hand-written migration run
  `pnpm drizzle-kit generate --custom --name <name>`, write the SQL, then `pnpm db:generate` (or
  `pnpm tsx scripts/db/finalize-migrations.ts`). To name a generated migration use
  `pnpm drizzle-kit generate --name <name> && pnpm tsx scripts/db/finalize-migrations.ts`
  (`pnpm db:generate --name x` passes the flag to the second command). Never edit a migration that has been applied.
  `tests/unit/registry.test.ts` fails if a migration lacks the block.
- `pnpm db:migrate` — applies `drizzle/` to `GTM_LOCAL_DATABASE_URL` (must be localhost) and marks
  `app_meta.environment = 'local'`. `--target production` is refused until M0.12.
- `pnpm create-admin` — prompts for email, name and a hidden password (12–128), creates an approved admin
  in one transaction with a `user_audit` row. Needs the app's `BETTER_AUTH_SECRET` in the environment
  (email hashes in `auth_failures` are keyed with it). Local only until M0.12.
- `pnpm test` — unit tests. `pnpm test:integration` — starts a throwaway Postgres (`embedded-postgres`),
  creates `gtm_app` / `gtm_backup`, migrates, and runs the auth/grants tests as `gtm_app`.

## Deploy, cron and CI (M0.5–M0.9)

- `vercel.json`: functions in `sin1`; only `main` deploys (no preview deployments, so no preview database);
  daily cron `/api/cron/daily` at 19:00 UTC (02:00 Asia/Ho_Chi_Minh). The cron route answers 401 without
  `Authorization: Bearer $CRON_SECRET` (fail closed when the variable is missing) and removes expired
  sessions, verifications, rate-limit and failure rows, and `pending` accounts older than 14 days.
- Firewall: configure in the Vercel dashboard (plan U12), not in `vercel.json`.
- `.github/workflows/ci.yml`: lint, typecheck, unit tests, `pnpm audit`, build, and integration tests against
  Postgres 17 behind PgBouncer in transaction mode (like Neon's `-pooler`), as `gtm_app`.
  Passwords are generated per run; no real data or production secret reaches CI.

## Production from the Mac (M0.10–M0.12)

Non-secret coordinates live in `~/.config/gtm/prod.env` (`GTM_PROD_POOLER_HOST`, `GTM_PROD_DIRECT_HOST`,
`GTM_PROD_DATABASE`, `GTM_PROD_OWNER_ROLE`); passwords only in Keychain (`gtm-admin`, `gtm-app`, `gtm-backup`).

- `pnpm gate:pooler-lock --target production` — gate M0.11, once, before any customer data: TLS checks and
  proof that `pg_advisory_xact_lock` serialises writers through the pooler. Saves an evidence log.
- `tools/backup/Backup_GTM.command` — refuses to run with FileVault off; one REPEATABLE READ snapshot for the
  row counts and `pg_dump`; writes `~/GTM-backups/gtm-<date>.dump` + `.manifest.json` (mode 600, excluded
  from Time Machine, newest 12 kept). Skips cleanly before the first migration.
- `tools/backup/Restore_GTM.command <dump>` — restores into a NEW local database following the runbook
  (sha256 and migration checks, migrations, `TRUNCATE gtm.app_meta`, data-only restore, row counts).
- `tools/backup/install-launchd.sh` — weekly backup plus a daily warning when the newest backup is over 8 days old.
- Needs `brew install libpq postgresql@17` (plan U6).

## Known limitations

- Concurrent wrong-password requests can overshoot the 10-failure lock slightly before it lands (bounded by the
  per-IP rate limit); accepted.
- Sign-up for an existing email is a few milliseconds faster than for a new one, which could hint that an
  account exists; accepted (sign-in timing is equalised).
- Integration tests run locally against Postgres directly; the PgBouncer path is exercised in CI only.
