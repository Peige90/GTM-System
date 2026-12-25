# Python oracle (PLAN §3.1 `tests/oracle/`)

`vendor/gtm_merge.py` is a byte copy of `Consolidated Database/tools/gtm_merge.py`, pinned by SHA-256 in PLAN §1
(`vendor/SHA256SUMS`, `tests/unit/oracle-vendor.test.ts`). Never edit it; a new PY version means a new pin in the PLAN.
The oracle runs on Python 3.9 (`.python-version`), whose `unicodedata` is Unicode 13.0.0; fixtures stay within
Unicode 13.0. Inputs are synthetic only (`synthetic/`, or generated into a temp dir) — never customer files, with one
declared exception: `pnpm parity:real` (build plan Principle 2a, below).

## Local setup (dev Mac, system Python 3.9)

```sh
python3 -m venv ~/.venvs/gtm-oracle
~/.venvs/gtm-oracle/bin/pip install --require-hashes -r tests/oracle/requirements.txt
```

The TypeScript runners use `GTM_ORACLE_PYTHON` if set, else `~/.venvs/gtm-oracle/bin/python`, else `python3`, and
fail (never skip) unless the oracle reports Python 3.9 and Unicode 13.0.0.

## Commands

- `pnpm parity:functions` — P-1. Builds the cases (`cases.ts`: hand-picked edge cases, seeded fuzz, an exhaustive
  sweep over every Unicode 13 code point for title/lower/strip_accents/`\W`/headers/name tokens, and `read_table_rows`
  on the files in `synthetic/` plus generated edge files), runs them through `run_engine.py --mode=functions` and
  through the port in `src/domain/` (`port.ts`), and compares typed values (`typed.ts`, `compare.ts`). Deviations
  registered in PLAN §3.4 are proved by rule and counted apart from `exact`: `d6` (a value derived from an integral
  float: PY reads `"250.0"`, the port `"250"`, so size band and keys can differ), `d6ReaderFiles`/`d6ReaderCells`
  (xlsx cells that PY reads as such a float and the port as the equal number), `d12` (the port maps Last touch
  headers; PY leaves them unmapped), `d17` (a wrong `<dimension>` tag: the port reads every cell, PY what the tag
  covers). Options: `--fuzz N` (cases per function, default 150),
  `--seed N`, `--dump <file>` (raw values of mismatches, mode 600, for local debugging).
- `pnpm parity:workbook-load` — the synthetic 6-sheet workbook (`pnpm synthetic:workbook`) loads under PY
  `DB.__init__` with the counts of `synthetic/expected-counts.json`.
- `pnpm parity:mutations` — local only, about a minute: applies each source mutation of `mutation-list.ts` to a temp
  copy of `src/domain` and reruns the P-1 cases against the same PY results. Fails when a mutant survives that is not
  documented as equivalent. Run it after changing `src/domain` or the cases; when it reports a survivor, add a case.
  Options: `--jobs N`, `--only <text>`.
- `pnpm parity:synthetic` — P-2 (G2): the synthetic workbook plus synthetic inbox files (the `synthetic/inbox/`
  fixtures and files built from the loaded state by `engine/inbox.ts`: matches, conflicts, reviews, subdomain key
  collisions, rows without a company, ESG, two sheets, …). Per run (review answers + finalize; each file) the vendored
  PY engine runs in state mode and in B′ mode (`engine_wrapper.py`), the TS engine on the Snapshot equivalent to
  PY's loaded DB (`engine/dump.ts`). Compared: state after finalize (`engine/compare-state.ts`) and the ChangeSets
  (`engine/compare-changeset.ts`), Deviation-Register-aware (D1, D5, D8 counted; D12 proved by a second TS run with
  the app's aliases); every ChangeSet passes Zod and `changeset.schema.json` (`schema_check.py`). `--dump <file>`
  writes raw mismatch values (synthetic only, mode 600).
- `pnpm parity:real` — the same on `~/gtm-oracle-real/GTM_Prospect_Database.xlsx` (Mac with FileVault on; fails,
  never skips, when the file is missing; SHA-256 must match PLAN §1 unless `--accept-new-source`). Inbox files are
  built from the loaded real state plus any file in `~/gtm-oracle-real/Inbox/`; all dumps live in
  `~/gtm-oracle-real/tmp/run-*` (mode 700) and are deleted at the end (`tmp_deleted`). Output and the evidence file
  (`~/GTM-evidence/parity-real-*.log`) carry counts, classes, character-class signatures, lengths and row ordinals
  only; `G2-repro-*.json` holds synthetic strings with the signature of each mismatch class. `--show-row <n>` writes
  that row's mismatching values to `~/GTM-evidence/show-row-<n>.txt` (mode 600) for the user to open — not for Claude.
- `pnpm parity:canary` — B-4 for `parity:real`: runs it on a marker fixture with forced mismatches; fails if a marker
  reaches stdout, stderr or evidence (other than the `--show-row` file), or if the temp dir survives.
- `pnpm parity:mutations` also mutates `src/domain/engine` (`engine/` entries of `mutation-list.ts`): each engine
  mutant is replayed against cached PY runs (state + ChangeSet parity), then against the engine unit tests.
- `python3 make_xlsx_fixtures.py` — rewrites `synthetic/xlsx/` (byte-identical on every run).
- `python run_engine.py --mode=meta|functions|workbook|load-state|state|changeset|schema-check` — see the docstring.

The CI commands print through `scripts/lib/diagnostics.ts` (counts and labels only). CI runs them in the
`python-oracle` job.
