// Smear, trace pass: a motion blur of the silhouette along a vector field. Each pixel walks back
// upstream (against the trail direction, bent by the curl flow and optionally pushed outward from
// the subject) and averages the smearable ink it meets. Samples spread sideways and blur in a
// disc as they get older, so the trail widens and softens into a cone instead of streaking.
// Jittered samples leave a fine stochastic texture, like a long photographic exposure.
// src = source pass, orig = layer input.
// Out: R = density, G = age (mean distance the ink travelled, 0..1), B = side (0.5 + mean sideways
// offset / 2: which edge of the trail a pixel sits on), A = sharp subject (ink that stays unsmeared).

import { smear_dir, smear_hash, smear_ink, smear_noise } from "./smear-common.wgsl";

struct Params {
  resolution: vec2f,
  time: f32,
  threshold: f32,
  softness: f32,
  invert: u32,
  angle: f32,
  length: f32,
  warp: f32,
  aura: f32,
  cone: f32,
  dof: f32,
  edge_blur: f32,
  falloff: f32,
  gain: f32,
  streak: f32,
  samples: i32,
  seed: f32,
  noise_animate: u32,
  strands: f32,
  strand_scale: f32,
  color_mode: i32,
  spectral_spread: f32,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;
@group(0) @binding(3) var orig: texture_2d<f32>;

var<private> aspect: f32;

fn field(q: vec2f) -> vec4f {
  let uv = vec2f(q.x / aspect, q.y);
  if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0))) {
    return vec4f(0.5, 0.5, 0.0, 0.0);
  }
  return textureSampleLevel(src, samp, uv, 0.0);
}

// Away from the subject: down the gradient of the blurred mask.
fn outward(q: vec2f) -> vec2f {
  let e = 3.0 / params.resolution.y;
  let gx = field(q + vec2f(e, 0.0)).a - field(q - vec2f(e, 0.0)).a;
  let gy = field(q + vec2f(0.0, e)).a - field(q - vec2f(0.0, e)).a;
  let g = vec2f(gx, gy);
  let m = length(g);
  if (m < 1e-5) {
    return vec2f(0.0);
  }
  return -g / m * smoothstep(0.0, 0.02, m);
}

fn heading(q: vec2f, f: vec4f, dir: vec2f) -> vec2f {
  var h = dir * (1.0 - params.aura) + (f.rg - 0.5) * 8.0 * params.warp * 0.3;
  if (params.aura > 0.0) {
    h += outward(q) * params.aura;
  }
  let m = length(h);
  if (m < 1e-4) {
    return dir;
  }
  return h / m;
}

@fragment fn fs_main(@location(0) uv: vec2f, @builtin(position) frag: vec4f) -> @location(0) vec4f {
  aspect = params.resolution.x / params.resolution.y;
  let p = vec2f(uv.x * aspect, uv.y);
  let dir = smear_dir(params.angle);
  let here = field(p);

  var seed = u32(max(params.seed, 0.0)) * 7919u;
  if (params.noise_animate == 1u) {
    seed += u32(floor(params.time * 24.0)) * 104729u;
  }
  let px = vec2u(frag.xy);
  let n = clamp(params.samples, 8, 160);
  let step_len = max(params.length, 1e-4) / f32(n);
  let j0 = smear_hash(px + vec2u(seed, 17u));

  var q = p;
  var acc = 0.0;
  var wsum = 0.0;
  var age = 0.0;
  var side = 0.0;
  var peak = 0.0;
  // Spectral mode: nested densities over three smear lengths, one per color channel.
  let cut_short = 1.0 - 0.65 * params.spectral_spread;
  let cut_mid = 1.0 - 0.35 * params.spectral_spread;
  var acc_short = vec2f(0.0);
  var acc_mid = vec2f(0.0);
  var acc_long = 0.0;
  // Depth-of-field: pixels toward the rim of the soft body blur more, like a shallow focus plane.
  let edge = params.edge_blur * (1.0 - here.a);
  for (var k = 0; k < n; k++) {
    let t = (f32(k) + j0) / f32(n);
    let f = field(q);
    let h = heading(q, f, dir);
    let dist = t * params.length;
    let r1 = smear_hash(px + vec2u(seed + u32(k) * 3u, 101u));
    let r2 = smear_hash(px + vec2u(seed + u32(k) * 3u, 211u));
    let r3 = smear_hash(px + vec2u(seed + u32(k) * 3u + 1u, 307u));
    let r4 = smear_hash(px + vec2u(seed + u32(k) * 3u + 2u, 401u));
    let g = r1 + r2 - 1.0;
    let a = r3 * 6.2831853;
    let disc = vec2f(cos(a), sin(a)) * sqrt(r4) * (params.dof * dist + edge);
    let sp = q + vec2f(-h.y, h.x) * g * params.cone * dist + disc;
    var s = field(sp).b;
    if (params.strands > 0.0) {
      // Strands: noise stretched along the smear, so density varies across it in fibrous streaks.
      let sc = params.strand_scale;
      let fiber = smear_noise(vec2f(dot(sp, vec2f(-dir.y, dir.x)) * sc, dot(sp, dir) * sc * 0.08) + vec2f(f32(seed % 97u)));
      s *= mix(1.0, smoothstep(0.15, 0.85, fiber) * 1.6, params.strands * (0.35 + 0.65 * t));
    }
    let w = exp(-params.falloff * t);
    acc += w * s;
    wsum += w;
    if (t < cut_short) {
      acc_short += vec2f(s, 1.0);
    }
    if (t < cut_mid) {
      acc_mid += vec2f(s, 1.0);
    }
    acc_long += s;
    age += w * s * t;
    side += w * s * g;
    peak = max(peak, s * exp(-params.falloff * t * 0.5));
    q -= h * step_len;
  }
  let mean = acc / max(wsum, 1e-5);
  let density = clamp(params.gain * mix(mean, peak, params.streak), 0.0, 1.0);
  let mean_age = age / max(acc, 1e-5);
  let mean_side = clamp(side / max(acc, 1e-5), -1.0, 1.0);

  let ink = smear_ink(textureSampleLevel(orig, samp, uv, 0.0).rgb, params.threshold, params.softness, params.invert);
  let sharp = clamp(ink - here.b, 0.0, 1.0);
  if (params.color_mode == 4) {
    // Nested box blurs over a shared count: short <= mid <= long everywhere, so the core absorbs in
    // every channel and only the longest channel reaches the tips.
    let d_short = clamp(params.gain * acc_short.x / f32(n), 0.0, 1.0);
    let d_mid = clamp(params.gain * acc_mid.x / f32(n), 0.0, 1.0);
    let d_long = clamp(params.gain * acc_long / f32(n), 0.0, 1.0);
    return vec4f(d_short, d_mid, d_long, sharp);
  }
  return vec4f(density, mean_age, mean_side * 0.5 + 0.5, sharp);
}
