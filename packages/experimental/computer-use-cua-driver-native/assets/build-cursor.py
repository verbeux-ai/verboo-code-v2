"""Generate the Verboo dotLottie source for the pinned Cua Driver theme compiler.

Pass the output .lottie path, then run cua-cursor-theme build on that archive.
The arrow uses the same shape, size, and colors as the sidebar and Chrome extension.
"""
import json
import sys
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

THEME = "ai.verbeux.verboo"
ACTIONS = (
    "idle", "observe", "click", "drag", "scroll", "text", "key",
    "navigate", "app", "transfer", "record", "system",
)
HOTSPOT = [40, 40]
CANVAS_UNITS_PER_PIXEL = 128 / 42  # The SDK renders the 128-unit canvas at 42 points.
OUTLINE = [(1, 1), (19, 9.5), (10.5, 11.5), (6, 19)]


def fixed(value):
    return {"a": 0, "k": value}


def color(hex_code):
    return [int(hex_code[index:index + 2], 16) / 255 for index in (0, 2, 4)] + [1]


def stroke(hex_code, width, opacity):
    return {
        "ty": "st", "c": fixed(color(hex_code)), "o": fixed(opacity),
        "w": fixed(width * CANVAS_UNITS_PER_PIXEL), "lc": 2, "lj": 2, "ml": 4,
    }


def layer(frame_count, decorations, click):
    vertices = [
        [anchor + (coordinate - 1) * CANVAS_UNITS_PER_PIXEL
         for anchor, coordinate in zip(HOTSPOT, point)]
        for point in OUTLINE
    ]
    path = {"ty": "sh", "ks": fixed({
        "v": vertices, "i": [[0, 0]] * 4, "o": [[0, 0]] * 4, "c": True,
    })}
    # Scale about the pointer tip, keeping the target fixed during the click.
    scale = fixed([100, 100])
    if click:
        scale = {"a": 1, "k": [
            {"t": frame, "s": [amount, amount],
             "i": {"x": [0.33], "y": [1]}, "o": {"x": [0.67], "y": [0]}}
            for frame, amount in [(0, 100), (2, 88), (6, 100)]
        ]}
    return {
        "ind": 1, "ty": 4, "ip": 0, "op": frame_count, "st": 0,
        "ks": {"a": fixed(HOTSPOT), "p": fixed(HOTSPOT),
               "s": scale, "r": fixed(0), "o": fixed(100)},
        "shapes": [path, *decorations],
    }


def animation(action):
    frames = 7 if action == "click" else 1
    click = action == "click"
    # The compiler supports strokes. Layer translucent strokes to reproduce the
    # sidebar's soft purple SVG shadow.
    glows = [
        stroke(hex_code, width, opacity)
        for hex_code, width, opacity in [
            ("7e22ce", 18, 3), ("7e22ce", 15, 5), ("7e22ce", 13, 7),
            ("8b5cf6", 11, 10), ("8b5cf6", 9, 14), ("8b5cf6", 7, 22),
            ("a855f7", 5, 32), ("a855f7", 3.5, 54),
        ]
    ]
    head = layer(frames, [
        {"ty": "fl", "c": fixed(color("17151c")), "o": fixed(100), "r": 1},
        stroke("f5f3fa", 1.5, 100),
    ], click)
    layers = [head]
    for index, glow in enumerate(reversed(glows), start=2):
        layers.append({**layer(frames, [glow], click), "ind": index})
    return {"v": "5.12.2", "w": 128, "h": 128, "fr": 30,
            "ip": 0, "op": frames, "layers": layers}


def main(output):
    files = {
        "manifest.json": {"version": "2.0", "animations": [{"id": action} for action in ACTIONS]},
        "cua/theme.json": {
            "schema": "cua.cursor-theme/2", "id": THEME, "name": "Verboo",
            "version": "1.0.0", "author": "Verbeux", "license": "MIT",
            "compatibility": {"profile": "cua-driver-actions-v2", "semantics": 2},
            "canvas": {"width": 128, "height": 128, "fps": 30},
            "hotspot": dict(zip(("x", "y"), HOTSPOT)),
            "actions": {action: {"animation": action, "still_frame": 0} for action in ACTIONS},
        },
        **{f"a/{action}.json": animation(action) for action in ACTIONS},
    }
    with ZipFile(output, "w") as archive:
        for path, content in files.items():
            entry = ZipInfo(path)
            entry.compress_type = ZIP_DEFLATED
            archive.writestr(entry, json.dumps(content, separators=(",", ":")))


if __name__ == "__main__":
    main(sys.argv[1])
