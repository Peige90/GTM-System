# Python oracle (PLAN §3.1 `tests/oracle/`)

`vendor/gtm_merge.py` is a byte copy of `Consolidated Database/tools/gtm_merge.py`, pinned by SHA-256 in PLAN §1
(`vendor/SHA256SUMS`, `tests/unit/oracle-vendor.test.ts`). Never edit it; a new PY version means a new pin in the PLAN.
The oracle runs on Python 3.9 (`.python-version`), whose `unicodedata` is Unicode 13.0.0; fixtures stay within
Unicode 13.0. Inputs are synthetic only (`synthetic/`, or generated into a temp dir) — never customer files.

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
  through the port in `src/domain/` (`port.ts`), and compares typed values (`typed.ts`). Counted, allowed
  differences: **D6** (`s()` of an integral float: PY `"5.0"`, port `"5"`) and **D12** (the port maps Last touch
  headers to `last_touch`; PY leaves them unmapped). Options: `--fuzz N` (cases per function, default 150),
  `--seed N`, `--dump <file>` (raw values of mismatches, mode 600, for local debugging).
- `pnpm parity:workbook-load` — the synthetic 6-sheet workbook (`pnpm synthetic:workbook`) loads under PY
  `DB.__init__` with the counts of `synthetic/expected-counts.json`.
- `python run_engine.py --mode=meta|functions|workbook` — see the docstring.

Both commands print through `scripts/lib/diagnostics.ts` (counts and labels only). CI runs them in the
`python-oracle` job.
