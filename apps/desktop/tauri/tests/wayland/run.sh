#!/usr/bin/env bash
# Runs the desktop application on a GNOME Wayland desktop without a screen, with
# host.mjs in place of the Host and the interface.
# Usage: dbus-run-session -- run.sh APPLICATION PROOF_DIRECTORY
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
application=$1 proof=$2
[ -x "$application" ] || { echo "$application is not a program."; exit 1; }
. "$here/../../../src-tauri/computer-use/tests/wayland/desktop.sh"
export HOME VERBOO_PROOF="$proof" VERBOO_TAURI_RUNTIME_CONFIG="$proof/runtime.json"
# The application keeps the switch and the answer of the user in its data directory.
HOME="$(mktemp -d)"
cat > "$VERBOO_TAURI_RUNTIME_CONFIG" <<JSON
{"node":"$(command -v node)","host":"$here/host.mjs","cliManifest":"$here/host.mjs","workingDirectory":"$here","home":"$HOME/host"}
JSON
"$application" > "$proof/application.log" 2>&1 &
for _ in $(seq 360); do [ -s "$proof/result" ] && break; sleep 0.25; done
grep -vE 'WARNING|^$' "$proof/application.log" || true
[ "$(cat "$proof/result" 2>/dev/null)" = passed ]
