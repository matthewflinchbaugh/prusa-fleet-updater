#!/bin/sh
# Used by the Mac app: start, alive, stop, error.
here="$(cd "$(dirname "$0")" && pwd)"; home="$HOME/Library/Application Support/Fleet Updater"; info="$home/running.json"
command_of() { ps -o command= -p "$1" 2>/dev/null; }
ours() { case "$(command_of "$1")" in *"$here/app/webapp/server.js"*) return 0;; esac; return 1; }
# Also true for a copy started in a terminal: this app shows its page but never stops it.
any() { case "$(command_of "$1")" in *webapp/server.js*) return 0;; esac; return 1; }
value() { sed -n "s/.*\"$1\":\"\{0,1\}\([0-9a-f]*\).*/\1/p" "$info" 2>/dev/null; }
address() { found="$(value pid)"; [ -n "$found" ] && any "$found" && printf '%s\nhttp://127.0.0.1:%s/dashboard.html#key=%s\n' "$found" "$(value port)" "$(value key)"; }
find_node() {
  for n in "$(cat "$here/node-path")" /opt/homebrew/bin/node /usr/local/bin/node; do
    [ -x "$n" ] && [ "$("$n" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" -ge 22 ] && { echo "$n"; return; }
  done
  echo "Fleet Updater needs Node.js 22 or newer and cannot find it. Install it from https://nodejs.org, then run the Fleet Updater installer again." >&2; exit 1
}
case "$1" in
  start) address && exit 0
    node="$(find_node)" || exit 1; mkdir -p "$home"
    FLEET_APP=1 FLEET_NO_OPEN=1 nohup "$node" "$here/app/webapp/server.js" >/dev/null 2>&1 & p=$!
    i=0; while [ $i -lt 100 ]; do
      address && exit 0
      kill -0 $p 2>/dev/null || { cat "$home/error.txt" >&2 2>/dev/null || echo "Fleet Updater could not start." >&2; exit 1; }
      sleep 0.1; i=$((i+1))
    done
    echo "Fleet Updater is taking too long to start. Details are in $home/log.txt" >&2; kill -TERM $p; exit 1 ;;
  alive) any "$2" && echo yes || echo no ;;
  stop) ours "$2" || exit 0; kill -TERM "$2"; i=0; while ours "$2" && [ $i -lt 60 ]; do sleep 0.25; i=$((i+1)); done ;;
  error) cat "$home/error.txt" 2>/dev/null; exit 0 ;;
esac
