// Shared helpers for the Smear family (source, blur, flow, trace, color) and Fine grain.
// Lengths are in "unit" space: the frame height is 1, x runs to the aspect ratio.

export fn smear_hash(v_in: vec2u) -> f32 {
  var v = v_in * 1664525u + 1013904223u;
  v.x += v.y * 1664525u;
  v.y += v.x * 1664525u;
  v = v ^ (v >> vec2u(16u));
  v.x += v.y * 1664525u;
  v.y += v.x * 1664525u;
  v = v ^ (v >> vec2u(16u));
  return f32(v.x) / 4294967295.0;
}

export fn smear_hash2(p: vec2f) -> f32 {
  return smear_hash(vec2u(vec2i(floor(p)) + vec2i(32768)));
}

export fn smear_noise(p: vec2f) -> f32 {
  let i = floor(p);
  var f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  let a = smear_hash2(i);
  let b = smear_hash2(i + vec2f(1.0, 0.0));
  let c = smear_hash2(i + vec2f(0.0, 1.0));
  let d = smear_hash2(i + vec2f(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

export fn smear_luma(c: vec3f) -> f32 {
  return dot(c, vec3f(0.2126, 0.7152, 0.0722));
}

// Ink density of a source color: dark pixels carry ink unless inverted.
export fn smear_ink(c: vec3f, threshold: f32, softness: f32, invert: u32) -> f32 {
  let l = smear_luma(c);
  var ink = 1.0 - l;
  if (invert == 1u) {
    ink = l;
  }
  let s = max(softness, 1e-3);
  return smoothstep(threshold - s, threshold + s, ink);
}

// Trail direction from an angle in degrees; 90 points up on screen (uv is top-origin).
export fn smear_dir(angle: f32) -> vec2f {
  let a = radians(angle);
  return vec2f(cos(a), -sin(a));
}

// Fine film grain: triangular-distributed per-pixel noise in [-1, 1], so it reads as a soft
// 1px tooth rather than salt-and-pepper specks.
export fn smear_grain(px: vec2f, seed: u32) -> f32 {
  let p = vec2u(vec2i(floor(px)) + vec2i(65536));
  let a = smear_hash(p + vec2u(seed * 7919u, 77u));
  let b = smear_hash(p + vec2u(seed * 104729u + 31u, 191u));
  return a + b - 1.0;
}

// Smooth noise stretched along the smear: constant along a strand, varying across strands.
export fn smear_strand(p: vec2f, dir: vec2f, scale: f32, seed: f32) -> f32 {
  let n = vec2f(-dir.y, dir.x);
  let x = vec2f(dot(p, n) * scale, dot(p, dir) * scale * 0.1) + vec2f(seed * 3.7, seed * 1.3);
  return 0.65 * smear_noise(x) + 0.35 * smear_noise(x * 2.3 + vec2f(7.1, 2.9));
}
