# Runs $application with the scenario of the script that reads this file and
# ends with its result. The pictures and the log stay in $proof.
scenario="$here/$(basename "$0" .sh).mjs"
export HOME VERBOO_PROOF="$proof" VERBOO_TAURI_RUNTIME_CONFIG="$proof/runtime.json"
# The application keeps the switch and the answer of the user in its data directory.
HOME="$(mktemp -d)"
cat > "$VERBOO_TAURI_RUNTIME_CONFIG" <<JSON
{"node":"$(command -v node)","host":"$scenario","cliManifest":"$scenario","workingDirectory":"$here","home":"$HOME/host"}
JSON
"$application" > "$proof/application.log" 2>&1 &
for _ in $(seq 360); do [ -s "$proof/result" ] && break; sleep 0.25; done
grep -vE 'WARNING|^$' "$proof/application.log" || true
[ "$(cat "$proof/result" 2>/dev/null)" = passed ]
