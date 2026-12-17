#!/bin/zsh
# Double-click to back up GTM production (plan M0.10). Needs FileVault on,
# Keychain item "gtm-backup", and ~/.config/gtm/prod.env (non-secret hosts, mode 600;
# backup.ts reads it itself).
set -euo pipefail
REPO="${0:A:h:h:h}"
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
cd "$REPO"
exec pnpm --silent exec tsx tools/backup/backup.ts --target production
