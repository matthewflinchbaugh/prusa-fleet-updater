#!/bin/sh
# Double-click to add the Fleet Updater app to this Mac.
cd "$(dirname "$0")/.." || exit 1
PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
  echo "Fleet Updater needs Node.js 22 or newer. Get it from https://nodejs.org, then start again."
  exit 1
fi
exec node webapp/install.js install
