"""Glue between the browser worker and the unmodified pipeline in /pipeline/trail.py.

Decoding mirrors palette/src/render.py (PIL, photo as RGB, depth as L) so results
match the reference renders.
"""
import io
import json
import sys
import time

sys.path.insert(0, "/pipeline")

import numpy as np
from PIL import Image, ImageOps

import trail

MAX_SIDE = 4096


def _hex(c):
    return "#%02x%02x%02x" % tuple(int(round(float(v) * 255)) for v in c)


def presets():
    out = []
    for name, pal in trail.PALETTES.items():
        stops = pal["stops"]
        species = {
            k: [{"density": float(d), "color": _hex(stops[s])} for d, s in ramp]
            for k, ramp in pal["ramps"].items()
        }
        out.append({"name": name, "species": species})
    return json.dumps({"presets": out, "default": trail.DEFAULTS["palette"]})


def _open(data):
    # JS Uint8Arrays arrive as JsProxy objects.
    return Image.open(io.BytesIO(data.to_bytes() if hasattr(data, "to_bytes") else data))


def _photo(data):
    im = ImageOps.exif_transpose(_open(data))
    scaled = max(im.size) > MAX_SIDE
    if scaled:
        f = MAX_SIDE / max(im.size)
        im = im.resize((round(im.width * f), round(im.height * f)), Image.LANCZOS)
    return np.asarray(im.convert("RGB")), scaled


def _depth(data):
    im = _open(data)
    if im.mode.startswith("I"):
        # 16-bit depth: keep full precision instead of clipping through "L".
        d = np.asarray(im).astype(np.float32)
        return d / max(float(d.max()), 1.0)
    return np.asarray(im.convert("L"))


def render(photo, depth, palette):
    img, scaled = _photo(photo)
    dep = _depth(depth)
    t = time.perf_counter()
    out = trail.run(img, dep, {"palette": palette})
    ms = (time.perf_counter() - t) * 1000
    no_subject = bool(np.array_equal(out, img))
    h, w = out.shape[:2]
    rgba = np.empty((h, w, 4), np.uint8)
    rgba[..., :3] = out
    rgba[..., 3] = 255
    return w, h, scaled, no_subject, ms, rgba.tobytes()
