// cv2.inpaint(img, mask, radius, cv2.INPAINT_TELEA) for 3-channel uint8 images, following
// OpenCV's photo/src/inpaint.cpp: fast marching from the hole boundary, a (T, index) min-heap,
// and the Telea weighted average with OpenCV's gradient terms.

const KNOWN = 0;
const BAND = 1;
const INSIDE = 2;
const CHANGE = 3;

class MinHeap {
  private t: number[] = [];
  private k: number[] = [];

  get size(): number {
    return this.t.length;
  }

  private less(a: number, b: number): boolean {
    return this.t[a] < this.t[b] || (this.t[a] === this.t[b] && this.k[a] < this.k[b]);
  }

  private swap(a: number, b: number) {
    [this.t[a], this.t[b]] = [this.t[b], this.t[a]];
    [this.k[a], this.k[b]] = [this.k[b], this.k[a]];
  }

  push(t: number, key: number) {
    this.t.push(t);
    this.k.push(key);
    let i = this.t.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!this.less(i, p)) break;
      this.swap(i, p);
      i = p;
    }
  }

  pop(): number {
    const top = this.k[0];
    const lastT = this.t.pop()!;
    const lastK = this.k.pop()!;
    if (this.t.length) {
      this.t[0] = lastT;
      this.k[0] = lastK;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < this.t.length && this.less(l, m)) m = l;
        if (r < this.t.length && this.less(r, m)) m = r;
        if (m === i) break;
        this.swap(i, m);
        i = m;
      }
    }
    return top;
  }
}

function solve(i1: number, i2: number, f: Uint8Array, t: Float32Array): number {
  const a11 = t[i1];
  const a22 = t[i2];
  const m12 = Math.min(a11, a22);
  if (f[i1] !== INSIDE) {
    if (f[i2] !== INSIDE) {
      if (Math.abs(a11 - a22) >= 1) return 1 + m12;
      return (a11 + a22 + Math.sqrt(2 - (a11 - a22) * (a11 - a22))) * 0.5;
    }
    return 1 + a11;
  }
  if (f[i2] !== INSIDE) return 1 + a22;
  return 1 + m12;
}

function dist4(i: number, ec: number, f: Uint8Array, t: Float32Array): number {
  return Math.fround(
    Math.min(
      solve(i - ec, i - 1, f, t),
      solve(i + ec, i - 1, f, t),
      solve(i - ec, i + 1, f, t),
      solve(i + ec, i + 1, f, t),
    ),
  );
}

function dilateCross(src: Uint8Array, er: number, ec: number): Uint8Array {
  const out = new Uint8Array(src.length);
  for (let y = 0; y < er; y++) {
    for (let x = 0; x < ec; x++) {
      const i = y * ec + x;
      let v = src[i];
      if (x > 0) v = Math.max(v, src[i - 1]);
      if (x < ec - 1) v = Math.max(v, src[i + 1]);
      if (y > 0) v = Math.max(v, src[i - ec]);
      if (y < er - 1) v = Math.max(v, src[i + ec]);
      out[i] = v;
    }
  }
  return out;
}

function dilateRect(src: Uint8Array, er: number, ec: number, r: number): Uint8Array {
  const tmp = new Uint8Array(src.length);
  for (let y = 0; y < er; y++) {
    for (let x = 0; x < ec; x++) {
      let v = 0;
      for (let d = Math.max(0, x - r); d <= Math.min(ec - 1, x + r) && !v; d++) v = src[y * ec + d];
      tmp[y * ec + x] = v;
    }
  }
  const out = new Uint8Array(src.length);
  for (let y = 0; y < er; y++) {
    for (let x = 0; x < ec; x++) {
      let v = 0;
      for (let d = Math.max(0, y - r); d <= Math.min(er - 1, y + r) && !v; d++) v = tmp[d * ec + x];
      out[y * ec + x] = v;
    }
  }
  return out;
}

function setBorder(m: Uint8Array, er: number, ec: number) {
  for (let x = 0; x < ec; x++) m[x] = m[(er - 1) * ec + x] = 0;
  for (let y = 0; y < er; y++) m[y * ec] = m[y * ec + ec - 1] = 0;
}

export function inpaintTelea(img: Uint8Array, w: number, h: number, holeMask: Uint8Array, radius: number): Uint8Array {
  const range = Math.min(100, Math.max(1, Math.round(radius)));
  const ec = w + 2;
  const er = h + 2;
  const out = img.slice();
  const mask = new Uint8Array(er * ec);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (holeMask[y * w + x]) mask[(y + 1) * ec + x + 1] = INSIDE;
  setBorder(mask, er, ec);
  const t = new Float32Array(er * ec).fill(1e6);

  const band = dilateCross(mask, er, ec);
  for (let i = 0; i < band.length; i++) band[i] = Math.max(0, band[i] - mask[i]);
  setBorder(band, er, ec);
  const heap = new MinHeap();
  for (let i = 0; i < band.length; i++) if (band[i]) heap.push(0, i);
  for (let i = 0; i < band.length; i++) if (band[i]) t[i] = 0;

  // Distances outward from the band (negated), so known pixels near the hole order correctly.
  const outer = dilateRect(mask, er, ec, range);
  for (let i = 0; i < outer.length; i++) outer[i] = Math.max(0, Math.max(0, outer[i] - mask[i]) - band[i]);
  setBorder(outer, er, ec);
  const outHeap = new MinHeap();
  for (let i = 0; i < band.length; i++) if (band[i]) outHeap.push(0, i);
  while (outHeap.size) {
    const p = outHeap.pop();
    outer[p] = CHANGE;
    const py = Math.floor(p / ec);
    const px = p - py * ec;
    for (const [i, j] of [
      [py - 1, px],
      [py, px - 1],
      [py + 1, px],
      [py, px + 1],
    ]) {
      if (i <= 0 || j <= 0 || i > er || j > ec) continue;
      const q = i * ec + j;
      if (outer[q] === INSIDE) {
        const d = dist4(q, ec, outer, t);
        t[q] = d;
        outer[q] = BAND;
        outHeap.push(d, q);
      }
    }
  }
  for (let i = 0; i < outer.length; i++) {
    if (outer[i] === CHANGE) t[i] = -t[i];
  }

  const f = mask;
  const R2 = range * range;
  const pix = (row: number, col: number, c: number) => out[(row * w + col) * 3 + c];
  while (heap.size) {
    const p = heap.pop();
    f[p] = KNOWN;
    const ii = Math.floor(p / ec);
    const jj = p - ii * ec;
    for (const [i, j] of [
      [ii - 1, jj],
      [ii, jj - 1],
      [ii + 1, jj],
      [ii, jj + 1],
    ]) {
      if (i <= 0 || j <= 0 || i > er - 1 || j > ec - 1) continue;
      const q = i * ec + j;
      if (f[q] !== INSIDE) continue;
      const dist = dist4(q, ec, f, t);
      t[q] = dist;

      let gx: number;
      let gy: number;
      if (f[q + 1] !== INSIDE) gx = f[q - 1] !== INSIDE ? (t[q + 1] - t[q - 1]) * 0.5 : t[q + 1] - t[q];
      else gx = f[q - 1] !== INSIDE ? t[q] - t[q - 1] : 0;
      if (f[q + ec] !== INSIDE) gy = f[q - ec] !== INSIDE ? (t[q + ec] - t[q - ec]) * 0.5 : t[q + ec] - t[q];
      else gy = f[q - ec] !== INSIDE ? t[q] - t[q - ec] : 0;
      gx = Math.fround(gx);
      gy = Math.fround(gy);

      for (let color = 0; color < 3; color++) {
        let Ia = 0;
        let Jx = 0;
        let Jy = 0;
        let s = 1e-20;
        for (let k = i - range; k <= i + range; k++) {
          const km = k - 1 + (k === 1 ? 1 : 0);
          const kp = k - 1 - (k === er - 2 ? 1 : 0);
          for (let l = j - range; l <= j + range; l++) {
            const lm = l - 1 + (l === 1 ? 1 : 0);
            const lp = l - 1 - (l === ec - 2 ? 1 : 0);
            if (!(k > 0 && l > 0 && k < er - 1 && l < ec - 1)) continue;
            const kl = k * ec + l;
            if (f[kl] === INSIDE || (l - j) * (l - j) + (k - i) * (k - i) > R2) continue;
            const ry = i - k;
            const rx = j - l;
            const len2 = rx * rx + ry * ry;
            const dst = Math.fround(1 / (len2 * Math.sqrt(len2)));
            const lev = Math.fround(1 / (1 + Math.abs(t[kl] - t[q])));
            let dir = Math.fround(rx * gx + ry * gy);
            if (Math.abs(dir) <= 0.01) dir = 0.000001;
            const wgt = Math.fround(Math.abs(dst * lev * dir));

            let gIx: number;
            let gIy: number;
            if (f[kl + 1] !== INSIDE) {
              gIx = f[kl - 1] !== INSIDE
                ? (pix(km, lp + 1, color) - pix(km, lm - 1, color)) * 2
                : pix(km, lp + 1, color) - pix(km, lm, color);
            } else {
              gIx = f[kl - 1] !== INSIDE ? pix(km, lp, color) - pix(km, lm - 1, color) : 0;
            }
            if (f[kl + ec] !== INSIDE) {
              gIy = f[kl - ec] !== INSIDE
                ? (pix(kp + 1, lm, color) - pix(km - 1, lm, color)) * 2
                : pix(kp + 1, lm, color) - pix(km, lm, color);
            } else {
              gIy = f[kl - ec] !== INSIDE ? pix(kp, lm, color) - pix(km - 1, lm, color) : 0;
            }
            Ia += wgt * pix(km, lm, color);
            Jx -= wgt * (gIx * rx);
            Jy -= wgt * (gIy * ry);
            s += wgt;
          }
        }
        const sat = Ia / s + (Jx + Jy) / (Math.sqrt(Jx * Jx + Jy * Jy) + 1e-20) + 0.5;
        out[((i - 1) * w + (j - 1)) * 3 + color] = Math.min(255, Math.max(0, Math.round(Math.fround(sat))));
      }
      f[q] = BAND;
      heap.push(dist, q);
    }
  }
  return out;
}
