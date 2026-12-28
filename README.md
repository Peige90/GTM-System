# GTM System

## Database and auth (M0)

Environment for `next dev` / `next start` (local only; the app refuses any non-local DB host unless `VERCEL_ENV=production`):

- `APP_DATABASE_URL` — the only DB variable the app reads (role `gtm_app` in production).
- `BETTER_AUTH_URL` — the app's own origin (the only trusted origin).
- `BETTER_AUTH_SECRET` — random, at least 32 characters.
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` — optional, server-only: "Sign in with Google" (SETUP.md phase 9). Unset: the button is hidden and the Google endpoints answer 404.
- `GOOGLE_ADMIN_SUBS` — optional, comma-separated Google account ids (`sub`) that may be linked into an admin whose email is not `@gmail.com`.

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
  `app_meta.environment = 'local'`. The label is checked before any migration runs: a database marked for
  another environment gets none. Production: `pnpm db:migrate:prod` (below).
- `pnpm create-admin` — prompts for email, name and a hidden password (12–128), creates an approved admin
  in one transaction with a `user_audit` row. Needs the app's `BETTER_AUTH_SECRET` in the environment
  (email hashes in `auth_failures` are keyed with it). Production: `--target production` (below).
  `--google-only --email <address>@gmail.com [--name <name>]` creates the admin with no password at all
  (no `auth_account` row); its first Google sign-in links into it (SETUP.md phase 7 step 4, phase 9).
  Both modes print the email and ask you to retype it before writing.
- `pnpm test` — unit tests. `pnpm test:integration` — starts a throwaway Postgres (`embedded-postgres`),
  creates `gtm_app` / `gtm_backup`, migrates, and runs the auth/grants tests as `gtm_app`.
- `pnpm test:macos` — macOS-only tests (Keychain through `/usr/bin/security`, each in a throwaway keychain
  file with `gtm-test-*` items; the login keychain is never touched). Run on the dev Mac; CI (Linux) does not.

## Deploy, cron and CI (M0.5–M0.9)

- `vercel.json`: functions in `cle1` (Cleveland, same AWS region as the Neon database in us-east-2 / Ohio);
  only `main` deploys (no preview deployments, so no preview database);
  daily cron `/api/cron/daily` at 19:00 UTC (02:00 Asia/Ho_Chi_Minh). The cron route answers 401 without
  `Authorization: Bearer $CRON_SECRET` (fail closed when the variable is missing) and removes expired
  sessions, verifications, rate-limit and failure rows, and `pending` accounts older than 14 days.
- Firewall: configure in the Vercel dashboard (plan U12), not in `vercel.json`.
- `.github/workflows/ci.yml`: lint, typecheck, unit tests, `pnpm audit`, build, and integration tests against
  Postgres 17 behind PgBouncer in transaction mode (like Neon's `-pooler`), as `gtm_app`, then `pnpm check:db`
  (P-6 catalog) over the owner connection.
  Passwords are generated per run; no real data or production secret reaches CI.

## Production from the Mac (M0.10–M0.12)

First-time setup is a step-by-step runbook in Vietnamese: **[SETUP.md](SETUP.md)** (phases 0–8).
Operations after bootstrap (restore runbook, Attack Mode, weekly CU-hour check, Instant Rollback, push rules):
**[docs/operations.md](docs/operations.md)**.

User decisions of 17/12: the Neon integration stays connected to the Vercel project and the leaked `neondb_owner`
password is not reset; the owner connection string therefore sits in the app's runtime env until the G-PII gate
(before real customer data). Never run `vercel env pull`, `vercel pull`, `vercel build` or `vercel dev`, and answer
No when `vercel link` offers to pull variables into `.env.local` (all of these can write that connection string
to disk; the doctor FAILs when `.env`, `.env*.local` or `.vercel/.env*` exists).

Non-secret coordinates live in `~/.config/gtm/prod.env` (mode 600; `GTM_PROD_POOLER_HOST`, `GTM_PROD_DIRECT_HOST`,
`GTM_PROD_DATABASE`, `GTM_PROD_OWNER_ROLE`, `GTM_PROD_URL`, `GTM_PROD_PG_MAJOR`; optional `GTM_BLOB_STORE_ID`, the only
host backups are downloaded from), read by one loader
(`scripts/lib/prod-env.ts`). Secrets only in Keychain, account `gtm`: `gtm-admin` (owner role) and
`gtm-auth-secret` (`BETTER_AUTH_SECRET`), `gtm-pre-pii-key`, `gtm-backup-private-key` and `gtm-backup-access-key` ask on every read; `gtm-app`, `gtm-backup`, `gtm-cron-secret`, `gtm-backup-public-key` do not.
Evidence logs go to `~/GTM-evidence/`. Every `--target production` command refuses a non-default
`GTM_KEYCHAIN_PREFIX`; write commands ask you to retype the database name (no bypass flag).

- `pnpm setup:doctor` — read-only PASS/WARN/FAIL/TODO of everything checkable from the Mac (FileVault,
  prod.env, Keychain items and ACLs, Vercel CLI/link/variables, recorded decisions). Never prints a secret.
  Neon integration variables: WARN in Production (accepted 17/12); in Preview/Development FAIL until a decision is
  recorded, WARN under `all-envs-accepted`, FAIL under `production-only` while they remain.
- `pnpm setup:decide integration-scope <production-only|all-envs-accepted>` — records the choice with a timestamp in
  `~/.config/gtm/decisions.json` (mode 600; `GTM_DECISIONS_FILE` overrides the path for tests).
- `pnpm setup:keychain` — creates missing random secrets straight into Keychain (never overwrites) and stores the
  owner password (copied from the Vercel integration variable `PGPASSWORD`) from the clipboard, then clears it.
  Writes go through `security -i` on stdin.
- `pnpm setup:roles --target production [--rotate gtm_app|gtm_backup [--resume]]` — creates `gtm_app` /
  `gtm_backup` by SQL over TLS with the Keychain passwords; rotation is crash-safe via `<service>.next`.
- `pnpm setup:vercel-env --target production [--direct]` — retype the database name, then pushes the Production
  variables through the pinned Vercel CLI, values on stdin.
- `pnpm vercel:install` then `pnpm vercel …` — the Vercel CLI pinned to 69.2.0 in `tools/vercel-cli/` with its own lockfile (integrity hashes for every dependency). It is not an app dependency: its tree has audit findings (tar, undici, …) that must stay out of the app, CI and Vercel builds. Used only on the Mac during setup.
- `pnpm db:migrate:prod` — production backup first (stops if it fails), label check, migrations, label `production`.
- `pnpm check:db [--target production] [--roles-only | --cron | --hmac-canary <email> | --pre-pii]` — P-6, read-only;
  `--pre-pii` adds the forensic comparison with a freshly migrated baseline and writes the signed G-PII PASS record.
- `pnpm smoke:prod --target production (--mode pre-data|with-data [--viewer <email>] | --perf --admin <email>)` — M7.3/M7.5 smoke; `--perf` previews a synthetic 10,000-row app export and discards it (never committed).
- `pnpm create-admin --target production`, `pnpm unlock-user [--target production] <email>` — HMAC key from
  Keychain `gtm-auth-secret`; unlock-user clears every failure scope of the email (warns when 0 rows).
- Table groups (`src/server/db/table-groups.ts`, every gtm table classified; unit-tested) give the explicit,
  CASCADE-free `TRUNCATE` of a business-only restore (`pnpm restore --business-only`).
- `pnpm post-rebuild --target <production|local> --keep <admin email>` — after rebuilding the database from a backup:
  refuses unless the email is an approved admin; in one transaction disables and bans every other account (other
  admins too), revokes their sessions, writes `user_audit`, and raises `app_meta.data_version`.
- `pnpm gate:pooler-lock --target production` — gate M0.11, once, before any customer data: TLS checks and
  proof that `pg_advisory_xact_lock` serialises writers through the pooler. Log in `~/GTM-evidence/`.
- **Backups (user decisions 27/12, no pg_dump):** the daily cron (`/api/cron/daily`, one entry) also writes an
  app-made backup (`src/server/backup/`): one REPEATABLE READ snapshot read as `gtm_backup`
  (`GTM_BACKUP_DATABASE_URL`, direct host), every gtm table as sorted `row_to_json` NDJSON + manifest (rows and
  sha256 per table; session/verification/rate-limit/failure/trusted-IP data left out), gzip, encrypted with
  `GTM_BACKUP_PUBLIC_KEY` (RSA-OAEP-256 wrapping a per-file AES-256-GCM key) and signed with
  `GTM_BACKUP_SIGNING_KEY` (Ed25519; readers accept only the signers pinned in `src/server/backup/trust.ts`), into the private Blob store
  (`gtm-backups/gtm-YYYY-MM-DD.gtmbak`, no overwrite, 14 daily + 8 weekly kept), reached by OIDC (`BLOB_STORE_ID`, no static
  token). Vercel can write backups, never decrypt them.
- `POST /api/backup/access` — the Mac's read-only door to the store (`src/server/backup/access.ts`): no session; each request
  is HMAC-signed with `BACKUP_ACCESS_KEY` (= Keychain `gtm-backup-access-key`), ±120 s, no replay, 20 per IP per 10 minutes;
  `list` or `get` (a presigned GET URL, 10 minutes). Missing key: 503.
- `pnpm backup:now [--host <child branch direct host>]` — the same backup from the Mac into `~/GTM-backups`
  (FileVault, mode 600); run first by `db:migrate:prod` and `migrate-excel --target production`.
- `pnpm backup:status` — weekly: count and newest date of the daily files in Blob, through `/api/backup/access` (FAIL when older than 2 days); the doctor reads the result.
- `pnpm backup:pull [--date YYYY-MM-DD]` — fetch a daily backup through `/api/backup/access` and its presigned URL (Keychain `gtm-backup-access-key`), decrypt
  (Keychain `gtm-backup-private-key`, asks), check it whole.
- `pnpm restore <file> [--scratch | --target local|production] [--business-only]` — into an empty database
  (scratch = temporary embedded cluster), same migrations required, one transaction in FK order, every table
  re-checked against the manifest before COMMIT, then check-invariants + P-6. `--business-only` reloads only
  the business tables of the running database (access tables kept, data_version raised).

## Business schema, contracts and synthetic data (G0b)

- Business tables (PLAN §3.3) live in `gtm` with uuid keys; `account_key` / `prospect_key` are
  `UNIQUE DEFERRABLE INITIALLY DEFERRED` (hand-written `drizzle/0005_deferrable_keys.sql`; `pnpm check:db` checks
  `condeferrable`). `campaign_audit`, `goal_audit` and `user_audit` are append-only for `gtm_app` (grants block v3).
  The daily cron also clears `staged_rows` of `staged`/`failed` import batches older than 24 h (`staged` → `expired`).
- Domain contracts in `src/domain/` (pure, no I/O): timeline event registry + shared constructors (`timeline.ts`),
  status history (`status-history.ts`), `rollup()`, `today()`/day bounds in `APP_TIMEZONE` with an injectable `Clock`
  (`time.ts`), `ChangeSet` (`changeset.ts`), `Snapshot`, engine signatures (`engine/`, throw `NOT_IMPLEMENTED` until
  G2), error codes, `AccountFilter`/`ProspectFilter` and sort/column allowlists (`filters.ts`), URL codecs (`url.ts`).
- `pnpm changeset:schema` — regenerates `src/domain/changeset.schema.json` (the PY wrapper's contract, B′); a unit
  test fails when it is stale.
- `pnpm seed:synthetic [--today YYYY-MM-DD] [--seed N] [--reset --confirm]` — loads the synthetic real-size dataset
  (`scripts/lib/synthetic/`) into the local database (`GTM_LOCAL_DATABASE_URL`, label `local`/`test` only; no
  production target). Built from the PLAN §1 sizes only; never reads real data.
- `pnpm synthetic:workbook --out <file.xlsx>` — writes the synthetic 6-sheet workbook in the shape `gtm_merge.py` reads
  (no real data); prints row counts and the rows digest recorded in `tests/oracle/synthetic/expected-counts.json`.
  `exceljs` runs with `unzipper` overridden to 0.12.5; its streaming reader/writer is banned by lint.
- `pnpm seed-goals --target <local|production> [--year 2027]` — draft goals of SPEC §3.8; idempotent, never changes an
  existing row. Production: owner role via the direct host, retype the database name, evidence in `~/GTM-evidence/`.
- `pnpm test:e2e [playwright args]` — throwaway Postgres, `next build && next start` connected as `gtm_app`, then
  Playwright (Chromium 1248, `@playwright/test` 1.64.1). `E2E_SKIP_BUILD=1` reuses `.next`. In CI the e2e job uses the
  Postgres service (`TEST_PG_OWNER_URL`).
- PII canary (B-4): commands that read real customer data (`parity:real`, `migrate-excel`) print only through
  `scripts/lib/diagnostics.ts` (counts, code labels, row numbers, HMACs, character classes); app logs go through
  `src/server/log.ts`. Each such command gets a canary test with `tests/support/pii-canary.ts` (`canaryRows()`,
  `runCanary()`), which must pass before the first run on real data.
- CI runs on every branch push; the `python-oracle` job pins Python 3.9 with `unicodedata` 13.0.0.

## Read pages and queries (M4, M5 read part)

Pages (every one calls a guard; the registry in `src/server/auth/registry.ts` lists them):

| Page | Who | What |
|---|---|---|
| `/` | everyone | Dashboard in SPEC §3.2 order. URL: `campaign`, `tags`, `country`, `region`, `industry`, `businessLine`; Follow up now uses `tk`/`ts`/`td`, the campaign table `cdim`/`ccount`/`csort`/`cdir` |
| `/accounts`, `/accounts?mode=prospects` | everyone | The list. Mode, filters, sort and page are the URL (`src/domain/url.ts`) |
| `/accounts/[id]` | everyone | Detail: Prospects / Deals / Timeline tabs and a side panel (`?prospect=<id>`) |
| `/campaigns` | everyone | Campaign results over time; a name opens the dashboard with that campaign |
| `/goals`, `/admin/users` | admin | Goals table; users, waiting list and audit log |

These pages only read. Editing, tagging, import, review, export, user actions and saving columns come with G4.

Queries (`src/server/queries/`):

- Every query takes a `ReadCtx` from `readCtx(actor)`. Only the guards create an `Actor`, so a page without a guard does not typecheck. `today` is fixed once per request in `APP_TIMEZONE`.
- `where.ts` (`buildAccountWhere`, `buildProspectWhere`) is the only place that turns a filter into SQL. A dashboard number is `{ count, filter }`; the link opens the list with that filter, so the number equals the list's `total`.
- `campaign-sql.ts` holds the campaign window and result rules, used for both the table cells and the `campaignResult` filter.
- `reach.ts` holds "first time a record reached a status". `IMPORT_RAISED_STATUS_COUNTS = false` means a status raised by an import is not a Call, QL or campaign Meeting; change that one constant to count them.

- Database handle: build it only with `createDb()` in `src/server/db/safe-db.ts` (a unit test checks this). If a query fails, the log line is `db_error` with the SQLSTATE, constraint, table and routine only. The error thrown is a `DbError` with the same fields (`isDbError(e, "23505")`). It never carries the query, its values or Postgres's `detail`.
- Sidebar colour: one token, `--color-sidebar` in `src/app/tokens.css`. `--color-forest` stays for text and headings.

See them locally: `pnpm db:migrate`, `pnpm seed:synthetic`, `pnpm seed-goals --target local`, `pnpm dev`.
Tests: `tests/integration/queries-*.test.ts` (number = total, rules, speed) and `tests/e2e/` (`pnpm test:e2e` saves screenshots in `test-results/screens/`).

## Known limitations

- `setup:roles` sends role passwords inside `CREATE/ALTER ROLE` text (no bind parameters exist for these, and Neon
  rejects pre-hashed SCRAM verifiers). The text is never logged locally, and `pg_roles` is checked just before each
  statement so foreseeable errors do not happen, but if such a statement still fails on the server its text may
  remain in Neon's server logs or `pg_stat_statements`. Remedy: `pnpm setup:roles --target production --rotate <role>`.
- SCRAM channel binding (`enableChannelBinding`) is on for every remote connection but cannot be exercised by the
  local/CI tests (no TLS there); it is first used against Neon.

- Concurrent wrong-password requests can overshoot the 10-failure lock slightly before it lands (bounded by the
  per-IP rate limit); accepted.
- Sign-up for an existing email is a few milliseconds faster than for a new one, which could hint that an
  account exists; accepted (sign-in timing is equalised).
- Integration tests run locally against Postgres directly; the PgBouncer path is exercised in CI only.
