// Shared helpers for the Smear print family (tone, flow, drift, composite).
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

// Jersey knit: alternating thread profiles with slubby threads; 1 is the top of a thread.
export fn smear_fabric(px: vec2f, cell: f32) -> f32 {
  let q = px / max(cell, 1.0);
  let i = floor(q);
  let f = fract(q);
  let vertical = (i.x + i.y) % 2.0 < 1.0;
  var profile = sin(f.y * 3.14159);
  var thread = vec2f(floor(i.x / 5.0) + 900.0, i.y);
  if (vertical) {
    profile = sin(f.x * 3.14159);
    thread = vec2f(i.x, floor(i.y / 5.0));
  }
  let slub = smear_hash2(thread + 4000.0);
  return sqrt(max(profile, 0.0)) * (0.82 + 0.18 * slub);
}

// Fine film grain: triangular-distributed per-pixel noise in [-1, 1], so it reads as a soft
// 1px tooth rather than salt-and-pepper specks.
export fn smear_grain(px: vec2f, seed: u32) -> f32 {
  let p = vec2u(vec2i(floor(px)) + vec2i(65536));
  let a = smear_hash(p + vec2u(seed * 7919u, 77u));
  let b = smear_hash(p + vec2u(seed * 104729u + 31u, 191u));
  return a + b - 1.0;
}
