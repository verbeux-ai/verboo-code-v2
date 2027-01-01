#!/usr/bin/env bash
# Controls a real application on a GNOME Wayland desktop without a screen.
# Usage: dbus-run-session -- run.sh LIVE_EXAMPLE PROOF_DIRECTORY
set -euo pipefail
live=$1 proof=$2
fail() { echo "$1"; user picture="$proof/failure.png" || true; exit 1; }
until_line() { for _ in $(seq 60); do grep -q "$1" "$2" && return; sleep 0.25; done; cat "$2"; fail "'$1' did not appear."; }

. "$(dirname "$0")/desktop.sh"
export VERBOO_SCREEN_CHOICE="$XDG_RUNTIME_DIR/choice"

echo '--- the user allows the screen and its input'
"$live" share > "$proof/share.log" 2>&1 &
sleep 4
user picture="$proof/question.png" click=897,323 click=922,189
until_line 'shared: true' "$proof/share.log"

echo '--- the agent writes a note'
expected='Olá, Verboo 123 ж 😀'
: > "$proof/note.txt"
gnome-text-editor -s "$proof/note.txt" > "$proof/editor.log" 2>&1 &
sleep 4
cd "$proof"
"$live" do screen \
  '{"kind":"click","at":{"size":{"width":100,"height":100},"x":50,"y":50},"button":"left","count":1}' \
  "{\"kind\":\"text\",\"text\":\"$expected\"}" \
  '{"kind":"keys","keys":["ctrl","s"]}'
sleep 1
written="$(cat note.txt)"
[ "$written" = "$expected" ] || fail "The note holds '$written' instead of '$expected'."

echo '--- the user ends sharing in the desktop'
"$live" share 20 > "$proof/stop.log" 2>&1 &
until_line 'shared: true' "$proof/stop.log"
user end-sharing="$proof/sign.png"
until_line 'the user ended sharing' "$proof/stop.log"
echo 'done'
