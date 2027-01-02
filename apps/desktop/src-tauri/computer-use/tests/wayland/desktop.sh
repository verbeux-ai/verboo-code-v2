# Starts a GNOME Wayland desktop without a screen for a test. The caller runs in
# its own session bus, sets `proof` to a directory for pictures and logs, and
# acts as the user with `user`; see user.py.
# shellcheck shell=bash
VERBOO_TEST_USER="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/user.py"
export VERBOO_TEST_USER
user() { python3 "$VERBOO_TEST_USER" "$@"; }

mkdir -p "$proof"
export XDG_RUNTIME_DIR; XDG_RUNTIME_DIR="$(mktemp -d)"
export XDG_SESSION_TYPE=wayland XDG_CURRENT_DESKTOP=GNOME LIBGL_ALWAYS_SOFTWARE=1 GSK_RENDERER=cairo LANG=C.UTF-8
unset DISPLAY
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
