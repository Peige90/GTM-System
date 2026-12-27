#!/bin/zsh
# Restore a backup into a NEW local database and check it (plan M0.10, AC-19).
# Usage: Restore_GTM.command ~/GTM-backups/gtm-YYYY-MM-DD-HHmm.dump
set -euo pipefail
REPO="${0:A:h:h:h}"
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/Applications/Postgres.app/Contents/Versions/latest/bin:$HOME/Applications/Postgres.app/Contents/Versions/latest/bin:$PATH"
: "${GTM_LOCAL_RESTORE_URL:=postgres://$USER@localhost:5432/postgres}"
export GTM_LOCAL_RESTORE_URL
cd "$REPO"
exec pnpm --silent exec tsx tools/backup/restore.ts "$1"
