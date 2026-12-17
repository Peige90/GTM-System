#!/bin/zsh
# Installs the weekly backup and the daily freshness check for the current user.
set -euo pipefail
REPO="${0:A:h:h:h}"
mkdir -p "$HOME/Library/LaunchAgents" "$HOME/GTM-backups" && chmod 700 "$HOME/GTM-backups"
for name in weekly freshness; do
  src="$REPO/tools/backup/com.gtm.backup.$name.plist.template"
  dst="$HOME/Library/LaunchAgents/com.gtm.backup.$name.plist"
  sed -e "s#__REPO__#$REPO#g" -e "s#__HOME__#$HOME#g" "$src" > "$dst"
  launchctl bootout "gui/$(id -u)" "$dst" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$dst"
  echo "installed $dst"
done
