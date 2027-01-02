#!/usr/bin/env bash
# Runs the desktop application on an X11 desktop without a screen, with
# x11.mjs in place of the Host and the interface.
# Usage: dbus-run-session -- x11.sh APPLICATION PROOF_DIRECTORY
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
application=$1 proof=$2
[ -x "$application" ] || { echo "$application is not a program."; exit 1; }
mkdir -p "$proof"
trap 'kill $(jobs -p) 2>/dev/null || true' EXIT
export DISPLAY=:8 XDG_SESSION_TYPE=x11
unset WAYLAND_DISPLAY
Xvfb :8 -screen 0 1280x800x24 > /dev/null 2>&1 &
sleep 2
openbox > /dev/null 2>&1 &
. "$here/application.sh"
