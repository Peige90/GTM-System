# Synthetic fixtures (no customer data)

The only place in the repo where `.csv` / `.xlsx` files are allowed (`.gitignore`, `scripts/ci/check-no-data-files.sh`).
Everything here is generated or hand-written; nothing is copied from the real workbook or inbox files.

- `Mau_research.csv` — header row only, in the shape of the research template (`tools/Mau_research.csv`) used by AC-3.
  The header names are the canonical PY `ALIASES` names (gtm_merge.py 266-299); the real template was not opened.
- `expected-counts.json` — counts of `scripts/lib/synthetic/dataset.ts` for the recorded seed and day (PLAN §1 sizes).
  `tests/unit/synthetic-dataset.test.ts` fails when the generator drifts. A future `migrate-excel` test mode checks a
  migrated synthetic workbook against these counts.

The 6-sheet synthetic workbook (sheet names and headers of `src/domain/fields.ts`, as read by PY `DB.__init__`) is
generated with `exceljs`; it is not committed and has no recorded SHA-256 yet because `exceljs` is not installed (G0b
report: `exceljs` 4.4.0 pulls `unzipper` with a HIGH advisory).
