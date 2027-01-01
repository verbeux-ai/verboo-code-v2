#!/usr/bin/env bash
# Controls a real application on a GNOME Wayland desktop without a screen.
# Usage: dbus-run-session -- run.sh LIVE_EXAMPLE PROOF_DIRECTORY
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
live=$1 proof=$2
user() { python3 "$here/user.py" "$@"; }
fail() { echo "$1"; user picture="$proof/failure.png" || true; exit 1; }
until_line() { for _ in $(seq 60); do grep -q "$1" "$2" && return; sleep 0.25; done; cat "$2"; fail "'$1' did not appear."; }

mkdir -p "$proof"
export XDG_RUNTIME_DIR; XDG_RUNTIME_DIR="$(mktemp -d)"
export XDG_SESSION_TYPE=wayland XDG_CURRENT_DESKTOP=GNOME LIBGL_ALWAYS_SOFTWARE=1 GSK_RENDERER=cairo LANG=C.UTF-8
export VERBOO_SCREEN_CHOICE="$XDG_RUNTIME_DIR/choice"
trap 'kill $(jobs -p) 2>/dev/null || true' EXIT
gsettings set org.gnome.desktop.interface enable-animations false
gsettings set org.gnome.shell welcome-dialog-last-shown-version 99
pipewire > "$proof/pipewire.log" 2>&1 & sleep 0.5
wireplumber > "$proof/wireplumber.log" 2>&1 &
gnome-shell --unsafe-mode --headless --wayland --no-x11 --wayland-display verboo-test --virtual-monitor 1280x800 > "$proof/gnome.log" 2>&1 &
export WAYLAND_DISPLAY=verboo-test
dbus-update-activation-environment --all
for _ in $(seq 60); do user picture="$proof/start.png" 2>/dev/null && break; sleep 0.5; done
sleep 2
# The desktop starts in its overview.
user key=FF1B wait=0.5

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
user picture="$proof/sign.png" click=1221,16
until_line 'the user ended sharing' "$proof/stop.log"
echo 'done'
