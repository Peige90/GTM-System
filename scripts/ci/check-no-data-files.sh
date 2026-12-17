#!/bin/sh
# Blocks customer data files from entering git. Synthetic fixtures under
# tests/oracle/synthetic/ are the only allowed exception.
# Usage: check-no-data-files.sh [file ...]  (defaults to staged files)
set -eu
if [ "$#" -eq 0 ]; then
  set -- $(git diff --cached --name-only --diff-filter=ACMR)
fi
bad=""
for f in "$@"; do
  case "$f" in
    tests/oracle/synthetic/*) continue ;;
  esac
  case "$f" in
    *.xlsx|*.XLSX|*.xls|*.XLS|*.csv|*.CSV|*.dump|.env|.env.*) bad="$bad\n  $f" ;;
  esac
done
if [ -n "$bad" ]; then
  printf "Blocked: data or secret files must not be committed:%b\n" "$bad" >&2
  printf "Keep real data outside the repo (e.g. ~/gtm-oracle-real/).\n" >&2
  exit 1
fi
