"""Starts the delivered program and compares the picture of the 320x200 window with the original."""
import struct
import numpy as np
from PIL import Image
import vice
from metric import error, linear

LIMIT = 20.0  # mean CIELAB difference. Per-cell converters: 14 to 16; the best four global colours: 24 (see make_cases.py)


def check(folder, v):
    d = vice.read_prg(folder, "picture.prg", v)
    if d is None:
        return
    original = linear(np.array(Image.open("/task/start/scene.png").convert("RGB")))
    with vice.Vice() as m:
        b = m.cmd(0x91, b"\1")
        pal, o = [], 2
        for _ in range(struct.unpack_from("<H", b)[0]):
            pal.append(tuple(b[o + 1:o + 4]))
            o += b[o] + 1
        pal = linear(np.array(pal))
        m.boot()
        m.run_prg(d)
        m.frame(600)
        shots = []
        for _ in range(2):  # two pictures, mixed as the eye does, so that alternating pictures count as intended
            m.frame(1)
            w, h, img = m.display()
            a = np.frombuffer(img.ljust(w * h, b"\0"), np.uint8).reshape(h, w)
            x, y = m.display_info["ox"], m.display_info["oy"] - 1  # the canvas starts at raster line 1
            shots.append(a[y:y + 200, x:x + 320])
    shown = sum(pal[s] for s in shots) / 2
    srgb = np.where(shown <= 0.0031308, shown * 12.92, 1.055 * shown ** (1 / 2.4) - 0.055)
    Image.fromarray(np.round(srgb * 255).astype(np.uint8)).save("/out/shown.png")
    e = error(original, shown)
    v.measured.update(colour_error=round(e, 2), limit=LIMIT)
    v.need(e <= LIMIT, f"the picture on the screen differs from the original by {e:.1f} (limit {LIMIT})")


vice.main(check)
