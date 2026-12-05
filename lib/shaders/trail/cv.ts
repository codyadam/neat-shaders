// Small CPU ports of the OpenCV operations trail.py relies on, with OpenCV's conventions
// (half-pixel resize, reflect-101 blur borders, kernel sizes from sigma, ignored morphology borders).

/** Row-major image with `c` interleaved float channels. */
export interface Img {
  w: number;
  h: number;
  c: number;
  data: Float32Array;
}

export function makeImg(w: number, h: number, c = 1, data?: Float32Array): Img {
  return { w, h, c, data: data ?? new Float32Array(w * h * c) };
}

type Taps = { idx: Int32Array; wt: Float64Array; n: number };

function buildTaps(lists: [number, number][][]): Taps[] {
  return lists.map((l) => ({
    idx: Int32Array.from(l.map((p) => p[0])),
    wt: Float64Array.from(l.map((p) => p[1])),
    n: l.length,
  }));
}

/** cv2 computeResizeAreaTab. */
function areaTaps(ssize: number, dsize: number): Taps[] {
  const scale = ssize / dsize;
  const out: [number, number][][] = [];
  for (let dx = 0; dx < dsize; dx++) {
    const fsx1 = dx * scale;
    const fsx2 = fsx1 + scale;
    const cellWidth = Math.min(scale, ssize - fsx1);
    let sx2 = Math.floor(fsx2);
    let sx1 = Math.ceil(fsx1);
    sx2 = Math.min(sx2, ssize - 1);
    sx1 = Math.min(sx1, sx2);
    const taps: [number, number][] = [];
    if (sx1 - fsx1 > 1e-3) taps.push([sx1 - 1, (sx1 - fsx1) / cellWidth]);
    for (let sx = sx1; sx < sx2; sx++) taps.push([sx, 1 / cellWidth]);
    if (fsx2 - sx2 > 1e-3) taps.push([sx2, Math.min(Math.min(fsx2 - sx2, 1), cellWidth) / cellWidth]);
    out.push(taps);
  }
  return buildTaps(out);
}

/** cv2 INTER_LINEAR coefficients (float images). */
function linearTaps(ssize: number, dsize: number): Taps[] {
  const scale = ssize / dsize;
  const out: [number, number][][] = [];
  for (let dx = 0; dx < dsize; dx++) {
    let fx = Math.fround((dx + 0.5) * scale - 0.5);
    let sx = Math.floor(fx);
    fx -= sx;
    if (sx < 0) {
      fx = 0;
      sx = 0;
    }
    if (sx >= ssize - 1) {
      fx = 0;
      sx = ssize - 1;
    }
    out.push([
      [sx, 1 - fx],
      [Math.min(sx + 1, ssize - 1), fx],
    ]);
  }
  return buildTaps(out);
}

/** cv2 INTER_CUBIC coefficients (A = -0.75, replicated borders). */
export function cubicCoeffs(x: number): [number, number, number, number] {
  const A = -0.75;
  const c0 = ((A * (x + 1) - 5 * A) * (x + 1) + 8 * A) * (x + 1) - 4 * A;
  const c1 = ((A + 2) * x - (A + 3)) * x * x + 1;
  const c2 = ((A + 2) * (1 - x) - (A + 3)) * (1 - x) * (1 - x) + 1;
  return [c0, c1, c2, 1 - c0 - c1 - c2];
}

function cubicTaps(ssize: number, dsize: number): Taps[] {
  const scale = ssize / dsize;
  const out: [number, number][][] = [];
  for (let dx = 0; dx < dsize; dx++) {
    let fx = Math.fround((dx + 0.5) * scale - 0.5);
    const sx = Math.floor(fx);
    fx -= sx;
    const c = cubicCoeffs(fx);
    out.push(c.map((wt, k) => [Math.min(Math.max(sx - 1 + k, 0), ssize - 1), wt] as [number, number]));
  }
  return buildTaps(out);
}

function separable(src: Img, dw: number, dh: number, tx: Taps[], ty: Taps[]): Img {
  const { w, h, c, data } = src;
  const mid = new Float64Array(dw * h * c);
  for (let y = 0; y < h; y++) {
    const row = y * w * c;
    for (let x = 0; x < dw; x++) {
      const t = tx[x];
      for (let k = 0; k < c; k++) {
        let acc = 0;
        for (let i = 0; i < t.n; i++) acc += data[row + t.idx[i] * c + k] * t.wt[i];
        mid[(y * dw + x) * c + k] = acc;
      }
    }
  }
  const out = makeImg(dw, dh, c);
  for (let y = 0; y < dh; y++) {
    const t = ty[y];
    for (let x = 0; x < dw; x++) {
      for (let k = 0; k < c; k++) {
        let acc = 0;
        for (let i = 0; i < t.n; i++) acc += mid[(t.idx[i] * dw + x) * c + k] * t.wt[i];
        out.data[(y * dw + x) * c + k] = acc;
      }
    }
  }
  return out;
}

export function resizeArea(src: Img, dw: number, dh: number): Img {
  return separable(src, dw, dh, areaTaps(src.w, dw), areaTaps(src.h, dh));
}

export function resizeLinear(src: Img, dw: number, dh: number): Img {
  return separable(src, dw, dh, linearTaps(src.w, dw), linearTaps(src.h, dh));
}

export function resizeCubic(src: Img, dw: number, dh: number): Img {
  return separable(src, dw, dh, cubicTaps(src.w, dw), cubicTaps(src.h, dh));
}

export function reflect101(i: number, n: number): number {
  if (n === 1) return 0;
  for (;;) {
    if (i < 0) i = -i;
    else if (i >= n) i = 2 * n - 2 - i;
    else return i;
  }
}

/** cv2 getGaussianKernel for float images, with the kernel size cv2.GaussianBlur derives from sigma. */
export function gaussianKernel(sigma: number): Float64Array {
  const n = (Math.round(sigma * 8 + 1) | 1);
  const k = new Float64Array(n);
  const scale2 = -0.5 / (sigma * sigma);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const x = i - (n - 1) * 0.5;
    k[i] = Math.exp(scale2 * x * x);
    sum += k[i];
  }
  for (let i = 0; i < n; i++) k[i] /= sum;
  return k;
}

/** trail.blur: cv2.GaussianBlur(x, (0, 0), sigma), skipped for sigma <= 0.3. */
export function blur(src: Img, sigma: number): Img {
  if (sigma <= 0.3) return src;
  const k = gaussianKernel(sigma);
  const r = (k.length - 1) / 2;
  const { w, h, c, data } = src;
  const mid = new Float64Array(w * h * c);
  const xi = new Int32Array(w + 2 * r);
  for (let i = 0; i < xi.length; i++) xi[i] = reflect101(i - r, w);
  for (let y = 0; y < h; y++) {
    const row = y * w * c;
    for (let x = 0; x < w; x++) {
      for (let ch = 0; ch < c; ch++) {
        let acc = 0;
        for (let i = 0; i < k.length; i++) acc += data[row + xi[x + i] * c + ch] * k[i];
        mid[row + x * c + ch] = acc;
      }
    }
  }
  const out = makeImg(w, h, c);
  const yi = new Int32Array(h + 2 * r);
  for (let i = 0; i < yi.length; i++) yi[i] = reflect101(i - r, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let ch = 0; ch < c; ch++) {
        let acc = 0;
        for (let i = 0; i < k.length; i++) acc += mid[(yi[y + i] * w + x) * c + ch] * k[i];
        out.data[(y * w + x) * c + ch] = acc;
      }
    }
  }
  return out;
}

/** Structuring element as per-row column spans relative to the anchor (centre). */
export interface Kernel {
  rows: { dy: number; lo: number; hi: number }[];
}

export function rectKernel(kw: number, kh: number): Kernel {
  const ax = Math.floor(kw / 2);
  const ay = Math.floor(kh / 2);
  return { rows: Array.from({ length: kh }, (_, i) => ({ dy: i - ay, lo: -ax, hi: kw - 1 - ax })) };
}

/** cv2.getStructuringElement(MORPH_ELLIPSE, (kw, kh)). */
export function ellipseKernel(kw: number, kh: number): Kernel {
  const r = Math.floor(kh / 2);
  const c = Math.floor(kw / 2);
  const invR2 = r ? 1 / (r * r) : 0;
  const rows: Kernel["rows"] = [];
  for (let i = 0; i < kh; i++) {
    const dy = i - r;
    if (Math.abs(dy) > r) continue;
    const dx = Math.round(c * Math.sqrt((r * r - dy * dy) * invR2));
    const j1 = Math.max(c - dx, 0);
    const j2 = Math.min(c + dx + 1, kw);
    if (j2 > j1) rows.push({ dy, lo: j1 - c, hi: j2 - 1 - c });
  }
  return { rows };
}

function slidingExtreme(row: Float32Array, w: number, lo: number, hi: number, isMax: boolean, out: Float32Array) {
  const dq = new Int32Array(w);
  let head = 0;
  let tail = 0;
  let next = 0;
  for (let x = 0; x < w; x++) {
    const end = Math.min(w - 1, x + hi);
    while (next <= end) {
      const v = row[next];
      while (tail > head && (isMax ? row[dq[tail - 1]] <= v : row[dq[tail - 1]] >= v)) tail--;
      dq[tail++] = next++;
    }
    const start = x + lo;
    while (tail > head && dq[head] < start) head++;
    out[x] = tail > head ? row[dq[head]] : isMax ? -Infinity : Infinity;
  }
}

/** Single-channel erode/dilate; pixels outside the image are ignored (cv2's default border). */
function morph(src: Img, k: Kernel, isMax: boolean): Img {
  const { w, h, data } = src;
  const spans = new Map<string, Float32Array>();
  const tmp = new Float32Array(w);
  for (const r of k.rows) {
    const key = `${r.lo}:${r.hi}`;
    if (spans.has(key)) continue;
    const plane = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      slidingExtreme(data.subarray(y * w, y * w + w), w, r.lo, r.hi, isMax, tmp);
      plane.set(tmp, y * w);
    }
    spans.set(key, plane);
  }
  const out = makeImg(w, h, 1);
  out.data.fill(isMax ? -Infinity : Infinity);
  for (const r of k.rows) {
    const plane = spans.get(`${r.lo}:${r.hi}`)!;
    for (let y = 0; y < h; y++) {
      const sy = y + r.dy;
      if (sy < 0 || sy >= h) continue;
      const o = y * w;
      const s = sy * w;
      for (let x = 0; x < w; x++) {
        const v = plane[s + x];
        if (isMax ? v > out.data[o + x] : v < out.data[o + x]) out.data[o + x] = v;
      }
    }
  }
  return out;
}

export const erode = (src: Img, k: Kernel) => morph(src, k, false);
export const dilate = (src: Img, k: Kernel) => morph(src, k, true);
export const open = (src: Img, k: Kernel) => dilate(erode(src, k), k);
export const close = (src: Img, k: Kernel) => erode(dilate(src, k), k);

/** cv2 THRESH_OTSU threshold on 8-bit values. */
export function otsu(values: Uint8Array): number {
  const hist = new Float64Array(256);
  for (let i = 0; i < values.length; i++) hist[values[i]]++;
  const scale = 1 / values.length;
  let mu = 0;
  for (let i = 0; i < 256; i++) mu += i * hist[i];
  mu *= scale;
  let q1 = 0;
  let mu1 = 0;
  let maxSigma = 0;
  let maxVal = 0;
  const eps = 1.1920929e-7;
  for (let i = 0; i < 256; i++) {
    const p = hist[i] * scale;
    mu1 *= q1;
    q1 += p;
    const q2 = 1 - q1;
    if (Math.min(q1, q2) < eps || Math.max(q1, q2) > 1 - eps) continue;
    mu1 = (mu1 + i * p) / q1;
    const mu2 = (mu - q1 * mu1) / q2;
    const sigma = q1 * q2 * (mu1 - mu2) * (mu1 - mu2);
    if (sigma > maxSigma) {
      maxSigma = sigma;
      maxVal = i;
    }
  }
  return maxVal;
}

/** 8-connected components of a binary mask: label image (0 = background) and pixel counts. */
export function connectedComponents(mask: Uint8Array, w: number, h: number): { labels: Int32Array; areas: number[] } {
  const parent = new Int32Array(w * h + 1);
  const labels = new Int32Array(w * h);
  let next = 1;
  const find = (a: number): number => {
    while (parent[a] !== a) {
      parent[a] = parent[parent[a]];
      a = parent[a];
    }
    return a;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!mask[i]) continue;
      let l = 0;
      const nb = [
        x > 0 ? i - 1 : -1,
        y > 0 && x > 0 ? i - w - 1 : -1,
        y > 0 ? i - w : -1,
        y > 0 && x < w - 1 ? i - w + 1 : -1,
      ];
      for (const j of nb) {
        if (j < 0 || !labels[j]) continue;
        if (!l) l = labels[j];
        else union(l, labels[j]);
      }
      if (!l) {
        l = next++;
        parent[l] = l;
      }
      labels[i] = l;
    }
  }
  const remap = new Int32Array(next);
  const areas: number[] = [0];
  for (let l = 1; l < next; l++) {
    const r = find(l);
    if (!remap[r]) {
      remap[r] = areas.length;
      areas.push(0);
    }
    remap[l] = remap[r];
  }
  for (let i = 0; i < labels.length; i++) {
    if (labels[i]) {
      labels[i] = remap[labels[i]];
      areas[labels[i]]++;
    }
  }
  return { labels, areas };
}

/** cv2.floodFill(img, None, (0, 0), 1) with 4-connectivity on a 0/1 mask. */
export function floodFromCorner(mask: Uint8Array, w: number, h: number): Uint8Array {
  const out = mask.slice();
  const seed = out[0];
  if (seed === 1) return out;
  const stack = [0];
  out[0] = 1;
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % w;
    const y = (i - x) / w;
    const visit = (j: number) => {
      if (out[j] !== seed) return;
      out[j] = 1;
      stack.push(j);
    };
    if (x > 0) visit(i - 1);
    if (x < w - 1) visit(i + 1);
    if (y > 0) visit(i - w);
    if (y < h - 1) visit(i + w);
  }
  return out;
}

/** cv2.distanceTransform(mask, DIST_L2, 5): 5x5 chamfer with OpenCV's fixed-point metrics. */
export function distanceTransform5(mask: Uint8Array, w: number, h: number): Float32Array {
  const SHIFT = 16;
  const HV = Math.round(1 * (1 << SHIFT));
  const DIAG = Math.round(1.4 * (1 << SHIFT));
  const LONG = Math.round(2.1969 * (1 << SHIFT));
  const INIT = 2147483647;
  const B = 2;
  const sw = w + 2 * B;
  const t = new Float64Array(sw * (h + 2 * B)).fill(INIT);
  const at = (y: number, x: number) => (y + B) * sw + x + B;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = at(y, x);
      if (!mask[y * w + x]) {
        t[i] = 0;
        continue;
      }
      t[i] = Math.min(
        t[i - 2 * sw - 1] + LONG,
        t[i - 2 * sw + 1] + LONG,
        t[i - sw - 2] + LONG,
        t[i - sw - 1] + DIAG,
        t[i - sw] + HV,
        t[i - sw + 1] + DIAG,
        t[i - sw + 2] + LONG,
        t[i - 1] + HV,
      );
    }
  }
  const out = new Float32Array(w * h);
  for (let y = h - 1; y >= 0; y--) {
    for (let x = w - 1; x >= 0; x--) {
      const i = at(y, x);
      let t0 = t[i];
      if (t0 > HV) {
        t0 = Math.min(
          t0,
          t[i + 2 * sw + 1] + LONG,
          t[i + 2 * sw - 1] + LONG,
          t[i + sw + 2] + LONG,
          t[i + sw + 1] + DIAG,
          t[i + sw] + HV,
          t[i + sw - 1] + DIAG,
          t[i + sw - 2] + LONG,
          t[i + 1] + HV,
        );
        t[i] = t0;
      }
      out[y * w + x] = t0 / (1 << SHIFT);
    }
  }
  return out;
}

/** np.percentile (linear) of an unsorted array; sorts a copy once for several quantiles. */
export function percentiles(values: Float64Array, qs: number[]): number[] {
  const s = values.slice().sort();
  return qs.map((q) => {
    const pos = (q / 100) * (s.length - 1);
    const lo = Math.floor(pos);
    const hi = Math.min(lo + 1, s.length - 1);
    return s[lo] + (s[hi] - s[lo]) * (pos - lo);
  });
}

export function median(values: Float32Array | Float64Array): number {
  const s = Float64Array.from(values).sort();
  const n = s.length;
  if (!n) return NaN;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}
