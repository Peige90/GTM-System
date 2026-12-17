#!/bin/zsh
# Double-click to back up GTM production (plan M0.10). Needs FileVault on,
# Keychain item "gtm-backup", and ~/.config/gtm/prod.env (non-secret hosts).
set -euo pipefail
REPO="${0:A:h:h:h}"
[[ -f "$HOME/.config/gtm/prod.env" ]] && source "$HOME/.config/gtm/prod.env"
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
cd "$REPO"
exec pnpm --silent exec tsx tools/backup/backup.ts --target production
