// CPU half of the motion-trail port: the global, order-dependent steps of trail.py that have no
// clean fragment-shader equivalent (median / Otsu / connected components / flood fill / percentiles,
// Telea inpainting, NumPy's seeded noise). Everything per-pixel runs on the GPU passes.
import {
  blur,
  close,
  connectedComponents,
  dilate,
  distanceTransform5,
  ellipseKernel,
  floodFromCorner,
  makeImg,
  median,
  open,
  otsu,
  percentiles,
  rectKernel,
  resizeArea,
  resizeCubic,
  resizeLinear,
  type Img,
} from "./cv";
import { seed7 } from "./rng";
import { inpaintTelea } from "./telea";

export const TRAIL_DEFAULTS = {
  work_long_side: 1200,
  open_frac: 0.3,
  grain_sigma: 0.5,
};

export type TrailDirection = "auto" | "left" | "right";

export interface TrailAnalysisInput {
  /** Photo at output resolution, RGBA bytes. */
  photo: Uint8ClampedArray;
  width: number;
  height: number;
  /** Depth map at its own resolution, RGBA bytes (luma is used). */
  depth: Uint8ClampedArray;
  depthWidth: number;
  depthHeight: number;
  direction: TrailDirection;
}

export interface TrailAnalysis {
  passthrough: boolean;
  work: [number, number];
  output: [number, number];
  /** Work resolution, RGBA: mask, distance transform, mask, 5×5-dilated mask. */
  fields: Float32Array;
  /** Coarse curl-noise velocity (cvx, cvy, 0, 0), normalised to unit max magnitude. */
  curl: Float32Array;
  curlSize: [number, number];
  /** Output resolution, one channel: blurred grain noise divided by its std. */
  grain: Float32Array;
  /** Inpainted background at quarter output resolution, RGBA (rgb, 1). */
  bg: Float32Array;
  bgSize: [number, number];
  dir: [number, number];
  pmax: number;
  L: number;
  y0: number;
  y1: number;
  thickMax: number;
}

const CURL_BLOCK = 4;
const THICK_BLOCK = 2;

function toFloatRgb(rgba: Uint8ClampedArray, w: number, h: number): Img {
  const out = makeImg(w, h, 3);
  for (let i = 0, n = w * h; i < n; i++) {
    out.data[i * 3] = rgba[i * 4] / 255;
    out.data[i * 3 + 1] = rgba[i * 4 + 1] / 255;
    out.data[i * 3 + 2] = rgba[i * 4 + 2] / 255;
  }
  return out;
}

/** trail.run: d[..., :3].mean(2) of the float depth (equal to the value for grayscale maps). */
function toFloatGray(rgba: Uint8ClampedArray, w: number, h: number): Img {
  const out = makeImg(w, h, 1);
  for (let i = 0, n = w * h; i < n; i++) {
    out.data[i] = (rgba[i * 4] / 255 + rgba[i * 4 + 1] / 255 + rgba[i * 4 + 2] / 255) / 3;
  }
  return out;
}

function nonzero(mask: Img): { xs: Float64Array; ys: Float64Array } {
  let n = 0;
  for (let i = 0; i < mask.data.length; i++) if (mask.data[i] > 0.5) n++;
  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  let k = 0;
  for (let y = 0; y < mask.h; y++) {
    for (let x = 0; x < mask.w; x++) {
      if (mask.data[y * mask.w + x] > 0.5) {
        xs[k] = x;
        ys[k++] = y;
      }
    }
  }
  return { xs, ys };
}

function ptp(a: Float64Array): number {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of a) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return a.length ? hi - lo : 0;
}

function subjectMask(depth: Img, openFrac: number): Img {
  const { w, h } = depth;
  const k = Math.max(5, Math.trunc(openFrac * Math.min(h, w)) | 1);
  const s = 4;
  const d = makeImg(w, h, 1);
  const row = new Float32Array(w);
  for (let y = 0; y < h; y++) {
    row.set(depth.data.subarray(y * w, y * w + w));
    const med = Math.fround(median(row));
    for (let x = 0; x < w; x++) d.data[y * w + x] = depth.data[y * w + x] - med;
  }
  const small = resizeArea(d, Math.floor(w / s), Math.floor(h / s));
  const ks = Math.max(3, Math.floor(k / s) | 1);
  let bg = open(small, ellipseKernel(ks, ks));
  bg = blur(bg, ks / 8);
  bg = resizeLinear(bg, w, h);
  const res = new Float32Array(w * h);
  let maxRes = 0;
  for (let i = 0; i < res.length; i++) {
    res[i] = Math.min(1, Math.max(0, d.data[i] - bg.data[i]));
    if (res[i] > maxRes) maxRes = res[i];
  }
  const r8 = new Uint8Array(w * h);
  const norm = Math.max(maxRes, 1e-6);
  for (let i = 0; i < res.length; i++) r8[i] = Math.min(255, Math.max(0, Math.fround((res[i] / norm) * 255)));
  const t = Math.max(otsu(r8), 0.12 * 255);
  let m = makeImg(w, h, 1);
  for (let i = 0; i < r8.length; i++) m.data[i] = r8[i] > t ? 1 : 0;
  m = open(m, rectKernel(3, 3));
  const bin = new Uint8Array(w * h);
  for (let i = 0; i < bin.length; i++) bin[i] = m.data[i] > 0 ? 1 : 0;
  const { labels, areas } = connectedComponents(bin, w, h);
  if (areas.length > 2) {
    const maxArea = Math.max(...areas.slice(1));
    for (let i = 0; i < bin.length; i++) bin[i] = labels[i] && areas[labels[i]] >= 0.15 * maxArea ? 1 : 0;
  }
  const ff = floodFromCorner(bin, w, h);
  const out = makeImg(w, h, 1);
  for (let i = 0; i < bin.length; i++) out.data[i] = bin[i] || ff[i] === 0 ? 1 : 0;
  return out;
}

/** trail.inpaint_bg before the final cubic upsample: quarter-resolution composite. */
function inpaintBgQuarter(img: Img, mask: Img): Img {
  const { w, h } = mask;
  const s = 4;
  const qw = Math.floor(w / s);
  const qh = Math.floor(h / s);
  const sm = resizeArea(img, qw, qh);
  const mmA = resizeArea(mask, qw, qh);
  const hard = makeImg(qw, qh, 1);
  for (let i = 0; i < hard.data.length; i++) hard.data[i] = mmA.data[i] > 0.02 ? 1 : 0;
  const mm = dilate(hard, rectKernel(5, 5));
  const bytes = new Uint8Array(qw * qh * 3);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.fround(sm.data[i] * 255));
  const hole = new Uint8Array(qw * qh);
  for (let i = 0; i < hole.length; i++) hole[i] = mm.data[i] > 0 ? 1 : 0;
  const filled = inpaintTelea(bytes, qw, qh, hole, 9);
  const fImg = makeImg(qw, qh, 3);
  for (let i = 0; i < filled.length; i++) fImg.data[i] = filled[i] / 255;
  const b = blur(fImg, 2.0);
  const out = makeImg(qw, qh, 3);
  for (let i = 0; i < qw * qh; i++) {
    const a = hole[i];
    for (let c = 0; c < 3; c++) out.data[i * 3 + c] = b.data[i * 3 + c] * a + sm.data[i * 3 + c] * (1 - a);
  }
  return out;
}

function refineMask(img: Img, mask: Img): Img {
  const { w, h } = mask;
  const { xs, ys } = nonzero(mask);
  const L = Math.max(ptp(xs), ptp(ys), 1);
  const r = Math.max(3, Math.trunc(0.03 * L));
  const ring = dilate(mask, ellipseKernel(2 * r + 1, 2 * r + 1));
  const bg = resizeCubic(inpaintBgQuarter(img, ring), w, h);
  const diff = new Float32Array(w * h);
  for (let i = 0; i < diff.length; i++) {
    let d = 0;
    for (let c = 0; c < 3; c++) d = Math.max(d, Math.abs(img.data[i * 3 + c] - bg.data[i * 3 + c]));
    diff[i] = d;
  }
  const inside: number[] = [];
  for (let i = 0; i < diff.length; i++) if (mask.data[i] > 0.5) inside.push(diff[i]);
  const t = Math.max(0.08, 0.45 * median(Float64Array.from(inside)));
  const grown = makeImg(w, h, 1);
  for (let i = 0; i < diff.length; i++) {
    grown.data[i] = Math.max(mask.data[i], ring.data[i] > 0.5 && diff[i] > t ? 1 : 0);
  }
  return close(grown, rectKernel(3, 3));
}

function motionVector(mask: Img, direction: TrailDirection): [number, number] {
  if (direction === "left") return [-1, 0];
  if (direction === "right") return [1, 0];
  const { xs } = nonzero(mask);
  if (!xs.length) return [-1, 0];
  const [x0, x1] = percentiles(xs, [1, 99]);
  const w = mask.w;
  const leadRoom = (x0 - (w - x1)) / w;
  let mean = 0;
  for (const x of xs) mean += x;
  mean /= xs.length;
  const mass = ((x0 + x1) / 2 - mean) / Math.max(x1 - x0, 1);
  return leadRoom + 3 * mass >= 0 ? [-1, 0] : [1, 0];
}

/** Box-average by `b`, the cheap stand-in for blurring at full resolution with a wide kernel. */
function blockMean(src: Img, b: number): Img {
  const cw = Math.ceil(src.w / b);
  const ch = Math.ceil(src.h / b);
  const out = makeImg(cw, ch, 1);
  const count = new Float32Array(cw * ch);
  for (let y = 0; y < src.h; y++) {
    for (let x = 0; x < src.w; x++) {
      const i = Math.floor(y / b) * cw + Math.floor(x / b);
      out.data[i] += src.data[y * src.w + x];
      count[i]++;
    }
  }
  for (let i = 0; i < count.length; i++) out.data[i] /= count[i];
  return out;
}

/** psi = blur(noise, 0.12 L); curl = (dpsi/dy, -dpsi/dx) / max |curl|, on a coarse grid. */
function curlField(noise: Float32Array, w: number, h: number, L: number): { data: Float32Array; size: [number, number] } {
  const coarse = blockMean(makeImg(w, h, 1, noise), CURL_BLOCK);
  const psi = blur(coarse, (0.12 * L) / CURL_BLOCK);
  const { w: cw, h: ch } = psi;
  const data = new Float32Array(cw * ch * 4);
  let maxMag = 0;
  const at = (x: number, y: number) => psi.data[Math.min(ch - 1, Math.max(0, y)) * cw + Math.min(cw - 1, Math.max(0, x))];
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const dx = at(x + 1, y) - at(x - 1, y);
      const dy = at(x, y + 1) - at(x, y - 1);
      const i = (y * cw + x) * 4;
      data[i] = dy;
      data[i + 1] = -dx;
      maxMag = Math.max(maxMag, Math.hypot(dx, dy));
    }
  }
  const inv = 1 / (maxMag + 1e-9);
  for (let i = 0; i < data.length; i += 4) {
    data[i] *= inv;
    data[i + 1] *= inv;
  }
  return { data, size: [cw, ch] };
}

function grainField(noise: Float32Array, W: number, H: number, sigma: number): Float32Array {
  const n = blur(makeImg(W, H, 1, noise), sigma).data;
  let mean = 0;
  for (let i = 0; i < n.length; i++) mean += n[i];
  mean /= n.length;
  let v = 0;
  for (let i = 0; i < n.length; i++) v += (n[i] - mean) * (n[i] - mean);
  const inv = 1 / (Math.sqrt(v / n.length) + 1e-9);
  for (let i = 0; i < n.length; i++) n[i] *= inv;
  return n;
}

export function analyzeTrail(input: TrailAnalysisInput): TrailAnalysis {
  const W = input.width;
  const H = input.height;
  const img = toFloatRgb(input.photo, W, H);
  let d = toFloatGray(input.depth, input.depthWidth, input.depthHeight);
  if (d.w !== W || d.h !== H) d = resizeLinear(d, W, H);

  const sc = Math.min(1, TRAIL_DEFAULTS.work_long_side / Math.max(H, W));
  const w = Math.max(8, Math.round(W * sc));
  const h = Math.max(8, Math.round(H * sc));
  const imS = resizeArea(img, w, h);
  const dS = resizeArea(d, w, h);

  const empty: TrailAnalysis = {
    passthrough: true,
    work: [w, h],
    output: [W, H],
    fields: new Float32Array(4),
    curl: new Float32Array(4),
    curlSize: [1, 1],
    grain: new Float32Array(1),
    bg: new Float32Array(4),
    bgSize: [1, 1],
    dir: [-1, 0],
    pmax: 0,
    L: 1,
    y0: 0,
    y1: 1,
    thickMax: 1,
  };

  let mask = subjectMask(dS, TRAIL_DEFAULTS.open_frac);
  let sum = 0;
  for (const v of mask.data) sum += v;
  if (sum < 50) return empty;
  mask = refineMask(imS, refineMask(imS, mask));

  const m = motionVector(mask, input.direction);
  const { xs, ys } = nonzero(mask);
  const proj = new Float64Array(xs.length);
  const perp = new Float64Array(xs.length);
  for (let i = 0; i < xs.length; i++) {
    proj[i] = xs[i] * m[0] + ys[i] * m[1];
    perp[i] = xs[i] * -m[1] + ys[i] * m[0];
  }
  const [pmin, pmax] = percentiles(proj, [1, 99]);
  const [qmin, qmax] = percentiles(perp, [1, 99]);
  const L = Math.max(pmax - pmin, qmax - qmin, 1);
  const [y0, y1] = percentiles(ys, [1, 99]);

  const bin = new Uint8Array(w * h);
  for (let i = 0; i < bin.length; i++) bin[i] = mask.data[i] > 0.5 ? 1 : 0;
  const dist = distanceTransform5(bin, w, h);
  const thickApprox = blur(blockMean(makeImg(w, h, 1, dist), THICK_BLOCK), (0.04 * L) / THICK_BLOCK);
  let thickMax = 0;
  for (const v of thickApprox.data) thickMax = Math.max(thickMax, v);

  const dil5 = dilate(mask, rectKernel(5, 5));
  const fields = new Float32Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    fields[i * 4] = mask.data[i];
    fields[i * 4 + 1] = dist[i];
    fields[i * 4 + 2] = mask.data[i];
    fields[i * 4 + 3] = dil5.data[i];
  }

  const rng = seed7();
  const curl = curlField(rng.normals(w * h), w, h, L);
  const grain = grainField(rng.normals(W * H), W, H, (TRAIL_DEFAULTS.grain_sigma * W) / w);

  // Background behind the ghosted part of the subject: inpaint_bg(img, Md) at output size.
  const mdWork = blur(dil5, 1.5);
  const mdFull = resizeLinear(mdWork, W, H);
  for (let i = 0; i < mdFull.data.length; i++) mdFull.data[i] = Math.min(1, Math.max(0, mdFull.data[i]));
  const bgQ = inpaintBgQuarter(img, mdFull);
  const bg = new Float32Array(bgQ.w * bgQ.h * 4);
  for (let i = 0; i < bgQ.w * bgQ.h; i++) {
    bg[i * 4] = bgQ.data[i * 3];
    bg[i * 4 + 1] = bgQ.data[i * 3 + 1];
    bg[i * 4 + 2] = bgQ.data[i * 3 + 2];
    bg[i * 4 + 3] = 1;
  }

  return {
    passthrough: false,
    work: [w, h],
    output: [W, H],
    fields,
    curl: curl.data,
    curlSize: curl.size,
    grain,
    bg,
    bgSize: [bgQ.w, bgQ.h],
    dir: m,
    pmax,
    L,
    y0,
    y1,
    thickMax,
  };
}
