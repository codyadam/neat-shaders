import { FI, KI, WI, ZIGGURAT_NOR_INV_R, ZIGGURAT_NOR_R } from "./ziggurat";

// PCG64 (128-bit LCG, XSL-RR output) as used by NumPy's default_rng, in 16-bit limbs so every
// partial product stays exact in a double.
const MULT = limbs(BigInt("0x2360ed051fc65da44385df649fccf645"));

function limbs(v: bigint): Float64Array {
  const out = new Float64Array(8);
  for (let i = 0; i < 8; i++) out[i] = Number((v >> BigInt(16 * i)) & BigInt(0xffff));
  return out;
}

export class Pcg64 {
  private readonly s: Float64Array;
  private readonly inc: Float64Array;
  private readonly t = new Float64Array(8);
  hi = 0;
  lo = 0;

  constructor(state: bigint, inc: bigint) {
    this.s = limbs(state);
    this.inc = limbs(inc);
  }

  /** Advances the state and leaves the next uint64 in `hi`/`lo` (two uint32 halves). */
  next(): void {
    const s = this.s;
    const t = this.t;
    for (let k = 0; k < 8; k++) {
      let acc = 0;
      for (let i = 0; i <= k; i++) acc += s[i] * MULT[k - i];
      t[k] = acc;
    }
    let carry = 0;
    for (let k = 0; k < 8; k++) {
      const v = t[k] + this.inc[k] + carry;
      const low = v % 65536;
      s[k] = low;
      carry = (v - low) / 65536;
    }
    const sLo = (s[0] + s[1] * 65536) >>> 0;
    const sMl = (s[2] + s[3] * 65536) >>> 0;
    const sMh = (s[4] + s[5] * 65536) >>> 0;
    const sHi = (s[6] + s[7] * 65536) >>> 0;
    // XSL-RR: rotate (hi64 ^ lo64) right by the top 6 bits of the state.
    const xHi = (sHi ^ sMl) >>> 0;
    const xLo = (sMh ^ sLo) >>> 0;
    const rot = sHi >>> 26;
    if (rot === 0) {
      this.hi = xHi;
      this.lo = xLo;
    } else if (rot < 32) {
      this.hi = ((xHi >>> rot) | (xLo << (32 - rot))) >>> 0;
      this.lo = ((xLo >>> rot) | (xHi << (32 - rot))) >>> 0;
    } else if (rot === 32) {
      this.hi = xLo;
      this.lo = xHi;
    } else {
      const r = rot - 32;
      this.hi = ((xLo >>> r) | (xHi << (32 - r))) >>> 0;
      this.lo = ((xHi >>> r) | (xLo << (32 - r))) >>> 0;
    }
  }

  nextDouble(): number {
    this.next();
    return (this.hi * 2097152 + (this.lo >>> 11)) / 9007199254740992;
  }

  /** NumPy's ziggurat `random_standard_normal`. */
  normal(): number {
    for (;;) {
      this.next();
      const idx = this.lo & 0xff;
      const sign = (this.lo >>> 8) & 1;
      const rabs = (this.hi & 0x1fffffff) * 8388608 + (this.lo >>> 9);
      let x = rabs * WI[idx];
      if (sign) x = -x;
      if (rabs < KI[idx]) return x;
      if (idx === 0) {
        for (;;) {
          const xx = -ZIGGURAT_NOR_INV_R * Math.log1p(-this.nextDouble());
          const yy = -Math.log1p(-this.nextDouble());
          if (yy + yy > xx * xx) {
            return Math.floor(rabs / 256) % 2 ? -(ZIGGURAT_NOR_R + xx) : ZIGGURAT_NOR_R + xx;
          }
        }
      }
      if ((FI[idx - 1] - FI[idx]) * this.nextDouble() + FI[idx] < Math.exp(-0.5 * x * x)) return x;
    }
  }

  normals(n: number): Float32Array {
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = this.normal();
    return out;
  }
}

/** `np.random.default_rng(7).bit_generator.state` — trail.py's fixed seed. */
export function seed7(): Pcg64 {
  return new Pcg64(BigInt("208745520555909116978795849195383758904"), BigInt("261136684632268670825940853076396136793"));
}
