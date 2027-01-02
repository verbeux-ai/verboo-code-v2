#!/usr/bin/env bash
# Runs the desktop application on a GNOME Wayland desktop without a screen, with
# wayland.mjs in place of the Host and the interface.
# Usage: dbus-run-session -- wayland.sh APPLICATION PROOF_DIRECTORY
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
application=$1 proof=$2
[ -x "$application" ] || { echo "$application is not a program."; exit 1; }
. "$here/../../../src-tauri/computer-use/tests/wayland/desktop.sh"
. "$here/application.sh"
