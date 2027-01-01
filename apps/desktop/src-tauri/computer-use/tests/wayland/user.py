"""Acts as the user of a GNOME desktop: `click=X,Y`, `key=KEYSYM`, `wait=SECONDS`, `picture=FILE`.

`end-sharing=FILE` clicks the sign of a shared screen, found in a picture that it writes to the file.

The compositor itself moves the pointer, so the portal under test is not involved.
"""
import sys
import time

import dbus
from PIL import Image

REMOTE = 'org.gnome.Mutter.RemoteDesktop'
PICTURE = 'org.gnome.Shell.Screenshot'
WIDTH, HEIGHT = 1280, 800
SIGN = (255, 120, 0)

bus = dbus.SessionBus()


def session():
    path = dbus.Interface(bus.get_object(REMOTE, '/org/gnome/Mutter/RemoteDesktop'), REMOTE).CreateSession()
    started = dbus.Interface(bus.get_object(REMOTE, path), REMOTE + '.Session')
    started.Start()
    time.sleep(0.3)
    return started


def click(user, x, y):
    # From the lower right corner, because the upper left one opens the overview.
    user.NotifyPointerMotionRelative(9000.0, 9000.0)
    time.sleep(0.1)
    user.NotifyPointerMotionRelative(x - WIDTH + 1, y - HEIGHT + 1)
    time.sleep(0.15)
    user.NotifyPointerButton(0x110, True)
    try:
        time.sleep(0.05)
        user.NotifyPointerButton(0x110, False)
    except dbus.DBusException:
        # The sign of a shared screen ends every session, this one included.
        pass


def picture(file):
    shell = dbus.Interface(bus.get_object(PICTURE, '/org/gnome/Shell/Screenshot'), PICTURE)
    shell.Screenshot(True, False, file)


def sign(file):
    """The middle of the sign, which moves with the other symbols of the bar."""
    picture(file)
    image = Image.open(file).convert('RGB')
    columns = [x for x in range(WIDTH) if all(abs(a - b) < 12 for a, b in zip(image.getpixel((x, 6)), SIGN))]
    if not columns:
        raise SystemExit('The desktop shows no sign of a shared screen.')
    return sum(columns) / len(columns), 16


def main():
    user = None
    for argument in sys.argv[1:]:
        name, value = argument.split('=', 1)
        if name == 'wait':
            time.sleep(float(value))
        elif name == 'picture':
            picture(value)
        else:
            user = user or session()
            if name == 'end-sharing':
                click(user, *sign(value))
            elif name == 'click':
                click(user, *map(float, value.split(',')))
            elif name == 'key':
                for down in (True, False):
                    user.NotifyKeyboardKeysym(dbus.UInt32(int(value, 16)), down)
                    time.sleep(0.03)
            time.sleep(0.25)


main()
