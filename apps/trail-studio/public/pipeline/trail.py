"""Depth-driven motion-trail look: photo + depth -> image.

Pipeline (all NumPy / OpenCV, no learned models):
  1. Subject mask: depth minus per-row median (removes curved ground planes),
     then residual above a morphological-opening background, Otsu threshold,
     dominant connected components, hole fill; finally grown into nearby
     pixels whose colour clearly differs from an inpainted background
     (recovers paws/feet where depth merges with the floor).
  2. Motion direction: auto from lead room in the frame + mass distribution
     (appendages like tails trail the mass), or `direction` parameter.
  3. Sharp zone: leading-side coordinate normalised by the subject's largest
     extent (so upright subjects stay mostly sharp) plus a thickness bonus
     from the distance transform (torso/head stay, thin limbs/tails ghost).
  4. Dye: four species (core, top fringe, front and rear undersides; named
     core/cyan/orange/pink after the original palette) emitted from the silhouette and advected backward through a
     velocity field (trail direction + growing upward lift + curl noise) with
     a semi-Lagrangian accumulate/decay/diffuse loop, each species travelling
     a slightly different distance.
  5. Composite: subject region behind the sharp zone is replaced by an
     inpainted background; dye colour is a density-weighted mix of species
     colours from the palette's per-species density ramps (overlaps blend
     instead of darkening), laid over with alpha
     from total density so the pale background shows through thin dye;
     dye is faded out at the leading edge; sharp subject on top.
  6. Fine soft grain modulating dye alpha only at mid-alpha trail edges.
"""
import cv2
import numpy as np

DEFAULTS = dict(
    work_long_side=1200,     # simulation resolution (long side, px)
    direction="auto",        # "auto", "left", "right", or angle in degrees (0 = right, 90 = up)
    open_frac=0.30,          # opening element size, fraction of min(H, W)
    sharp_lo=0.72,           # leading coordinate where the sharp zone starts fading in
    sharp_hi=0.90,           # leading coordinate where the subject is fully sharp
    thick_gain=0.75,         # how much body thickness extends the sharp zone
    steps=3,                 # advection steps
    step_frac=0.085,         # displacement per step, fraction of subject length
    decay=0.50,              # dye retained per step
    lift=0.35,               # upward velocity relative to trail speed at full distance
    curl_amp=0.35,           # curl-noise velocity relative to step
    diffuse_frac=0.006,      # per-step blur sigma, fraction of subject length
    emit_base=0.55,          # emission from the sharp part of the silhouette
    density=1.80,            # overall dye density scale
    grain=0.10,              # grain strength at trail edges
    grain_sigma=0.5,         # grain blur in simulation pixels
    seed=7,
    palette="waves-cream",   # preset name from PALETTES, or a palette dict (see below);
                             # "original" reproduces attempt 7 exactly
)

# Palettes only change colour; dye shape, opacity, dissolve and grain are untouched.
#   stops: named RGB colours in 0..1 (values are composited as-is, i.e. sRGB-ish).
#   ramps: per dye species ("core" = body ghosts, "cyan" = rising top-edge plume,
#          "orange" = front undersides, "pink" = rear undersides), a list of
#          (density, stop) pairs with increasing density. Below the first density the
#          species has the first colour; between pairs it eases (smoothstep) to the next.
#          Density is the species' dye density after the `density` scale (~0.2 at faint
#          trail edges, 1-3 in solid ghosts, >4 only in the densest core).
#   tint:  optional colour weight per species in the overlap mix (defaults to TINT).
#          It changes how strongly a species colours overlaps, not its opacity.
def rgb(r, g, b):
    return [r / 255, g / 255, b / 255]


# Colours sampled from media/palette-waves.jpg (sRGB 0-255).
WAVE_STOPS = {
    "cobalt":    rgb(35, 80, 240),    # electric blue band
    "royal":     rgb(25, 28, 150),    # deep royal blue in the band's shadow
    "navy":      rgb(14, 14, 70),     # darkest core shading
    "violet":    rgb(110, 70, 200),   # saturated purple between the blue bands
    "lavender":  rgb(140, 125, 222),  # soft periwinkle/purple haze
    "red":       rgb(245, 75, 80),    # red-orange streaks
    "coral":     rgb(250, 140, 115),  # coral edges of the red streaks
    "peach":     rgb(238, 185, 155),  # soft peach background
    "cream":     rgb(242, 222, 190),  # cream highlights
    "champagne": rgb(225, 198, 155),  # gold/champagne ribbons
}

PALETTES = {
    # Default. Softer and warmer: lavender/cobalt body, warm dye fading through coral
    # to peach and cream, and a champagne halo on the plume's outer edge.
    "waves-cream": {
        "stops": WAVE_STOPS,
        "ramps": {
            "core":   [(0.4, "lavender"), (1.6, "cobalt"), (4.6, "royal")],
            "cyan":   [(0.2, "champagne"), (1.0, "lavender")],
            "orange": [(0.3, "peach"), (1.6, "coral"), (3.0, "red")],
            "pink":   [(0.3, "cream"), (1.6, "peach"), (3.0, "coral")],
        },
        "tint": {"orange": 1.2, "pink": 1.4},
    },
    # Each species gets the closest sampled wave colour; same structure as original.
    "waves-faithful": {
        "stops": WAVE_STOPS,
        "ramps": {
            "core":   [(1.6, "cobalt"), (4.6, "royal")],
            "cyan":   [(0.0, "violet")],
            "orange": [(0.0, "red")],
            "pink":   [(0.0, "coral")],
        },
    },
    # The wave's layering: electric-blue top band, purple mass, a red line underneath,
    # then peach/cream below.
    "waves-banded": {
        "stops": WAVE_STOPS,
        "ramps": {
            "core":   [(1.0, "violet"), (2.4, "royal"), (4.6, "navy")],
            "cyan":   [(0.0, "cobalt")],
            "orange": [(0.0, "red")],
            "pink":   [(0.3, "peach"), (1.5, "coral")],
        },
        "tint": {"cyan": 0.9},
    },
    # Pure cobalt against red-orange; no pinks or purples.
    "waves-contrast": {
        "stops": {**WAVE_STOPS, "cobalt": rgb(20, 60, 245), "red": rgb(255, 85, 40),
                  "orange": rgb(255, 135, 55)},
        "ramps": {
            "core":   [(1.6, "cobalt"), (4.6, "navy")],
            "cyan":   [(0.0, "cobalt")],
            "orange": [(0.0, "red")],
            "pink":   [(0.0, "orange")],
        },
        "tint": {"orange": 1.1, "pink": 1.1},
    },
    # Attempt 7's palette, bit-identical to its output.
    "original": {
        "stops": {
            "core_light": [0.24, 0.16, 1.00],
            "core_dark":  [0.07, 0.04, 0.30],
            "cyan":       [0.22, 0.58, 1.00],
            "orange":     [1.00, 0.50, 0.16],
            "pink":       [1.00, 0.36, 0.62],
        },
        "ramps": {
            "core":   [(1.6, "core_light"), (4.6, "core_dark")],
            "cyan":   [(0.0, "cyan")],
            "orange": [(0.0, "orange")],
            "pink":   [(0.0, "pink")],
        },
    },
}
# Opacity per unit density and default colour weight in the mix.
OPACITY = {"core": 1.35, "cyan": 0.7, "orange": 0.8, "pink": 0.8}
TINT = {"core": 1.0, "cyan": 0.6, "orange": 0.9, "pink": 1.0}
# Species speed / lift multipliers produce the chromatic separation.
SPEED = {"core": 1.00, "cyan": 0.90, "orange": 1.22, "pink": 1.32}
# Extra per-step diffusion: warm dye spreads more, so its copies read as soft glow, not streaks.
OFFSET = {"core": 0.0, "cyan": 0.3, "orange": 0.75, "pink": 0.9}
SPREAD = {"core": 1.0, "cyan": 1.5, "orange": 2.2, "pink": 2.4}
LIFT = {"core": 1.00, "cyan": 1.80, "orange": 0.55, "pink": 0.70}


def smoothstep(a, b, x):
    t = np.clip((x - a) / (b - a + 1e-9), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def resolve_palette(palette):
    pal = PALETTES[palette] if isinstance(palette, str) else palette
    stops = {k: np.array(v, dtype=np.float64) for k, v in pal["stops"].items()}
    ramps = {k: [(float(d), stops[s]) for d, s in r] for k, r in pal["ramps"].items()}
    return ramps, {**TINT, **pal.get("tint", {})}


def ramp_color(ramp, density):
    """Colour field for one species: first stop, eased to each later stop by density."""
    c = ramp[0][1][None, None]
    for (d0, c0), (d1, c1) in zip(ramp, ramp[1:]):
        c = c + (c1 - c0)[None, None] * smoothstep(d0, d1, density)[..., None]
    return c


def to_float(img):
    img = np.asarray(img)
    if img.dtype == np.uint8:
        return img.astype(np.float32) / 255.0
    if img.dtype == np.uint16:
        return img.astype(np.float32) / 65535.0
    img = img.astype(np.float32)
    return img / 255.0 if img.max() > 1.5 else img


def blur(x, sigma):
    if sigma <= 0.3:
        return x
    return cv2.GaussianBlur(x, (0, 0), sigma)


def subject_mask(depth, open_frac):
    h, w = depth.shape
    k = max(5, int(open_frac * min(h, w)) | 1)
    # Opening at reduced size for speed; flat openings keep linear ramps.
    s = 4
    # Row-wise median removes curved ground-plane ramps (subjects never fill a row).
    depth = depth - np.median(depth, axis=1, keepdims=True)
    small = cv2.resize(depth, (w // s, h // s), interpolation=cv2.INTER_AREA)
    ks = max(3, (k // s) | 1)
    bg = cv2.morphologyEx(small, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (ks, ks)))
    bg = blur(bg, ks / 8)
    bg = cv2.resize(bg, (w, h), interpolation=cv2.INTER_LINEAR)
    res = np.clip(depth - bg, 0, 1)

    r8 = np.clip(res / max(res.max(), 1e-6) * 255, 0, 255).astype(np.uint8)
    t, _ = cv2.threshold(r8, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    t = max(t, 0.12 * 255)
    m = (r8 > t).astype(np.uint8)
    m = cv2.morphologyEx(m, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    n, lab, stats, _ = cv2.connectedComponentsWithStats(m, 8)
    if n > 1:
        areas = stats[1:, cv2.CC_STAT_AREA]
        keep = 1 + np.where(areas >= 0.15 * areas.max())[0]
        m = np.isin(lab, keep).astype(np.uint8)
    # fill holes
    ff = m.copy()
    pad = np.zeros((h + 2, w + 2), np.uint8)
    cv2.floodFill(ff, pad, (0, 0), 1)
    holes = (ff == 0)
    m = (m.astype(bool) | holes).astype(np.float32)
    return m


def motion_vector(mask, direction):
    h, w = mask.shape
    if direction == "left":
        return np.array([-1.0, 0.0])
    if direction == "right":
        return np.array([1.0, 0.0])
    if direction != "auto":
        a = np.deg2rad(float(direction))
        return np.array([np.cos(a), -np.sin(a)])
    ys, xs = np.nonzero(mask > 0.5)
    if len(xs) == 0:
        return np.array([-1.0, 0.0])
    x0, x1 = np.percentile(xs, [1, 99])
    lead_room = (x0 - (w - x1)) / w            # >0: more empty space on the left
    mass = ((x0 + x1) / 2 - xs.mean()) / max(x1 - x0, 1)  # >0: mass sits left, appendages trail right
    score = lead_room + 3.0 * mass
    return np.array([-1.0, 0.0]) if score >= 0 else np.array([1.0, 0.0])


def inpaint_bg(img, mask):
    h, w = mask.shape
    s = 4
    sm = cv2.resize(img, (w // s, h // s), interpolation=cv2.INTER_AREA)
    mm = cv2.resize(mask, (w // s, h // s), interpolation=cv2.INTER_AREA)
    mm = (cv2.dilate((mm > 0.02).astype(np.uint8), np.ones((5, 5), np.uint8)) > 0).astype(np.uint8)
    out = cv2.inpaint((sm * 255).astype(np.uint8), mm, 9, cv2.INPAINT_TELEA).astype(np.float32) / 255
    out = blur(out, 2.0) * mm[..., None] + sm * (1 - mm[..., None])
    return cv2.resize(out, (w, h), interpolation=cv2.INTER_CUBIC)


def refine_mask(img, mask):
    """Grow the depth mask into nearby pixels that clearly differ from the local background colour."""
    ys, xs = np.nonzero(mask > 0.5)
    L = max(np.ptp(xs), np.ptp(ys), 1)
    r = max(3, int(0.03 * L))
    ring = cv2.dilate(mask, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1)))
    bg = inpaint_bg(img, ring)
    diff = np.abs(img - bg).max(2)
    inside = diff[mask > 0.5]
    t = max(0.08, 0.45 * np.median(inside))
    grow = (ring > 0.5) & (diff > t)
    m = np.maximum(mask, grow.astype(np.float32))
    return cv2.morphologyEx(m, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))


def warp(field, vx, vy, gx, gy):
    return cv2.remap(field, gx - vx, gy - vy, cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=0)


def run(image, depth, params=None):
    p = dict(DEFAULTS)
    if params:
        p.update(params)
    rng = np.random.default_rng(p["seed"])

    img = to_float(image)
    if img.ndim == 2:
        img = np.repeat(img[..., None], 3, 2)
    img = img[..., :3]
    H, W = img.shape[:2]
    d = to_float(depth)
    if d.ndim == 3:
        d = d[..., :3].mean(2)
    d = cv2.resize(d, (W, H), interpolation=cv2.INTER_LINEAR)

    sc = min(1.0, p["work_long_side"] / max(H, W))
    w, h = max(8, int(round(W * sc))), max(8, int(round(H * sc)))
    im_s = cv2.resize(img, (w, h), interpolation=cv2.INTER_AREA)
    d_s = cv2.resize(d, (w, h), interpolation=cv2.INTER_AREA)

    mask = subject_mask(d_s, p["open_frac"])
    if mask.sum() < 50:
        return (np.clip(img, 0, 1) * 255).astype(np.uint8)
    mask = refine_mask(im_s, refine_mask(im_s, mask))
    msoft = blur(mask, 1.0)

    m = motion_vector(mask, p["direction"])
    trail = -m
    gy, gx = np.mgrid[0:h, 0:w].astype(np.float32)

    # Leading coordinate normalised by the subject's largest extent.
    ys, xs = np.nonzero(mask > 0.5)
    proj = xs * m[0] + ys * m[1]
    perp = xs * -m[1] + ys * m[0]
    pmin, pmax = np.percentile(proj, [1, 99])
    qmin, qmax = np.percentile(perp, [1, 99])
    L = max(pmax - pmin, qmax - qmin, 1.0)
    P = gx * m[0] + gy * m[1]
    lead = 1.0 + (P - pmax) / L                  # 1 at leading edge, decreasing backward
    y0, y1 = np.percentile(ys, [1, 99])
    ynorm = (gy - y0) / max(y1 - y0, 1)

    dist = cv2.distanceTransform((mask > 0.5).astype(np.uint8), cv2.DIST_L2, 5)
    thick = blur(dist, 0.04 * L)
    thick = np.clip(thick / max(thick.max(), 1e-6), 0, 1)

    sharp = smoothstep(p["sharp_lo"], p["sharp_hi"], lead + p["thick_gain"] * thick ** 2)
    sharp = blur(sharp, 0.05 * L)

    # Dye sources.
    mb = blur(mask, 0.035 * L)
    # Normalised so a blurred straight edge peaks at 1.
    gyy = cv2.Sobel(mb, cv2.CV_32F, 0, 1, ksize=3) / 8 * (0.035 * L * 2.5066)
    under = np.clip(-gyy * 1.4, 0, 1)
    top = np.clip(gyy * 1.4, 0, 1)
    low = smoothstep(0.45, 0.95, ynorm)
    # Thin parts (legs, tail) leave lighter, more translucent ghosts than the body mass.
    emit = msoft * (p["emit_base"] + (1 - p["emit_base"]) * (1 - sharp)) * (0.6 + 0.4 * np.sqrt(thick))
    behind = smoothstep(0.95, 0.35, lead)
    warm = np.clip(1.0 * under + 0.15 * low * behind, 0, 1)
    warm = blur(warm, 0.02 * L)
    cyan = blur(np.clip(top * 1.2, 0, 1), 0.02 * L)
    pinkness = smoothstep(0.55, 0.1, lead)
    src = {
        "core": emit * np.clip(1 - 0.55 * warm - 0.5 * cyan, 0.2, 1),
        "cyan": emit * cyan * 1.8,
        "orange": emit * warm * (1 - pinkness) * 2.2,
        "pink": emit * warm * pinkness * 2.0,
    }

    # Velocity field: trail direction + lift growing with distance behind + curl noise.
    step = p["step_frac"] * L
    behind_dist = np.clip((pmax - P) / L, 0, 1.5)
    up = np.array([0.0, -1.0])
    psi = blur(rng.standard_normal((h, w)).astype(np.float32), 0.12 * L)
    psi /= np.abs(psi).max() + 1e-9
    cvx = cv2.Sobel(psi, cv2.CV_32F, 0, 1, ksize=3)
    cvy = -cv2.Sobel(psi, cv2.CV_32F, 1, 0, ksize=3)
    cn = np.sqrt(cvx ** 2 + cvy ** 2).max() + 1e-9
    cvx, cvy = cvx / cn, cvy / cn
    lift_prof = np.clip(1 - ynorm, 0, 1) ** 1.5 * smoothstep(0.0, 0.6, behind_dist + 0.15)

    dens = {}
    for k, s0 in src.items():
        sp = step * SPEED[k]
        vx = (trail[0] * sp + up[0] * p["lift"] * sp * LIFT[k] * lift_prof + p["curl_amp"] * step * cvx).astype(np.float32)
        vy = (trail[1] * sp + up[1] * p["lift"] * sp * LIFT[k] * lift_prof + p["curl_amp"] * step * cvy).astype(np.float32)
        # Chromatic split: each species is emitted a little further along its own path.
        off = OFFSET[k]
        s0 = warp(s0.astype(np.float32), vx * off, vy * off, gx, gy) if off else s0.astype(np.float32)
        s0 = blur(s0, 0.012 * L)
        D = s0.copy()
        for i in range(p["steps"]):
            D = s0 + p["decay"] * blur(warp(D, vx, vy, gx, gy), p["diffuse_frac"] * L * SPREAD[k] * (1 + 0.8 * i))
        dens[k] = blur(D, 0.006 * L)

    # Upsample to output.
    up_ = lambda a: cv2.resize(a, (W, H), interpolation=cv2.INTER_LINEAR)
    M = up_(msoft)
    Md = up_(blur(cv2.dilate(mask, np.ones((5, 5), np.uint8)), 1.5))
    S = up_(sharp)
    bg = inpaint_bg(img, np.clip(Md, 0, 1))
    Du = {k: up_(D) * p["density"] for k, D in dens.items()}
    total = sum(Du[k] * OPACITY[k] for k in Du)
    alpha = 1 - np.exp(-total)

    # Dye colour: density-weighted mix of species colours, so overlaps blend
    # instead of darkening; each species' colour follows its palette ramp.
    ramps, tint = resolve_palette(p["palette"])
    wsum = np.zeros((H, W), np.float32) + 1e-6
    col = np.zeros((H, W, 3), np.float32)
    for k in Du:
        wk = Du[k] * tint[k]
        col += wk[..., None] * ramp_color(ramps[k], Du[k])
        wsum += wk
    col /= wsum[..., None]

    # Dye never leads the subject: fade it out toward the leading edge.
    alpha = alpha * up_(smoothstep(1.0, 0.86, lead).astype(np.float32))

    # Fine soft grain at mid-alpha trail edges only.
    edge = np.clip(4 * alpha * (1 - alpha), 0, 1) ** 1.2
    n = blur(rng.standard_normal((H, W)).astype(np.float32), p["grain_sigma"] * W / w)
    n /= n.std() + 1e-9
    alpha = np.clip(alpha * (1 + p["grain"] * edge * n), 0, 1)

    rep = np.clip(Md * (1 - S), 0, 1)[..., None]
    B = img * (1 - rep) + bg * rep
    A = np.clip(M * S, 0, 1)[..., None]
    trail_img = B * (1 - alpha[..., None]) + col * alpha[..., None]
    out = A * img + (1 - A) * trail_img
    return (np.clip(out, 0, 1) * 255 + 0.5).astype(np.uint8)
