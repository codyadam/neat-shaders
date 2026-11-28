// Smear, trace pass: walks each pixel upstream along the flow and builds one continuous gradient:
// an opacity that fades to nothing at the tail and a gradient coordinate `u` (0 at the body, 1 at
// the tail end) that the color pass maps to the palette. Samples read the smearable ink blurred
// sharp near the body and heavily blurred toward the tail, so the smear defocuses as it ages.
//   Distance: front-to-back compositing; `u` is the distance along the flow to the nearest ink.
//   Decay:    every upstream sample adds ink that decays with its distance, so overlapping limbs
//             and wisps layer and blend; `u` is their weighted mean distance.
//   Stack:    a short straight stack of increasingly blurred masks, no flow. The smoothest.
// Each strand of the smear gets its own length, so tails taper into staggered feathers.
// src = flow pass (RG flow, B smearable ink, A blurred ink), orig = layer input. Half-float output.
// Out: R = opacity, G = u, B = strand (0..1), A = sharp subject.

import { smear_dir, smear_ink, smear_noise } from "./smear-common.wgsl";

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
  gradient_mode: i32,
  steps: i32,
  absorb: f32,
  tail_gamma: f32,
  tail_decay: f32,
  multiscale: f32,
  body_soft: f32,
  feather: f32,
  strand_scale: f32,
  strand_opacity: f32,
  seed: f32,
  flow_animate: u32,
  flow_period: f32,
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

// Away from the subject: down the gradient of the heavily blurred ink.
fn outward(q: vec2f) -> vec2f {
  let e = 4.0 / params.resolution.y;
  let g = vec2f(field(q + vec2f(e, 0.0)).a - field(q - vec2f(e, 0.0)).a, field(q + vec2f(0.0, e)).a - field(q - vec2f(0.0, e)).a);
  let m = length(g);
  if (m < 1e-6) {
    return vec2f(0.0);
  }
  return -g / m * smoothstep(0.0, 0.01, m);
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

// Smooth noise stretched along the smear: constant along a strand, varying across strands.
fn strand(p: vec2f, dir: vec2f) -> f32 {
  let n = vec2f(-dir.y, dir.x);
  var x = vec2f(dot(p, n) * params.strand_scale, dot(p, dir) * params.strand_scale * 0.1);
  x += vec2f(params.seed * 3.7, params.seed * 1.3);
  if (params.flow_animate == 1u) {
    let ph = 6.2831853 * params.time / max(params.flow_period, 0.5);
    x += vec2f(cos(ph), sin(ph)) * 0.6;
  }
  return 0.65 * smear_noise(x) + 0.35 * smear_noise(x * 2.3 + vec2f(7.1, 2.9));
}

fn tail(u: f32) -> f32 {
  let x = clamp(u, 0.0, 1.0);
  return pow(1.0 - x, max(params.tail_gamma, 0.05)) * exp(-params.tail_decay * x);
}

@fragment fn fs_main(@location(0) uv: vec2f, @builtin(position) frag: vec4f) -> @location(0) vec4f {
  aspect = params.resolution.x / params.resolution.y;
  let p = vec2f(uv.x * aspect, uv.y);
  let dir = smear_dir(params.angle);
  let st = strand(p, dir);
  let len = max(params.length * (1.0 + params.feather * (st - 0.5) * 1.6), 0.01);

  let mode = params.gradient_mode;
  var n = clamp(params.steps, 8, 160);
  var multiscale = params.multiscale;
  if (mode == 2) {
    n = 16;
    multiscale = 1.0;
  }
  let h = len / f32(n);
  // Interleaved-gradient offset: hides the step pattern without visible noise.
  let j = fract(52.9829189 * fract(dot(frag.xy, vec2f(0.06711056, 0.00583715))));
  let k_hit = params.absorb * 40.0;

  var q = p;
  var transmit = 1.0;
  var hit_u = 0.0;
  var dens = 0.0;
  var dens_u = 0.0;
  var f = field(q);
  var fh = heading(q, f, dir);
  for (var k = 0; k < n; k++) {
    let dk = select(1.0, j, k == 0) * h;
    if (mode == 2) {
      q -= dir * dk;
    } else {
      q -= fh * dk;
    }
    let u = (f32(k) + j) / f32(n);
    f = field(q);
    let s = mix(f.b, f.a, max(params.body_soft, smoothstep(0.0, 1.0, u) * multiscale));
    if (mode == 0) {
      let a = 1.0 - exp(-k_hit * s * h);
      hit_u += transmit * a * u;
      transmit *= 1.0 - a;
    } else {
      let c = s * tail(u) / f32(n);
      dens += c;
      dens_u += c * u;
    }
    if (mode != 2) {
      fh = heading(q, f, dir);
    }
  }

  var alpha = 0.0;
  var grad = 1.0;
  if (mode == 0) {
    let cover = 1.0 - transmit;
    grad = hit_u / max(cover, 1e-5);
    alpha = cover * tail(grad);
  } else {
    // Ink filling the whole smear gives optical depth of about 2 * absorb.
    alpha = 1.0 - exp(-dens * params.absorb * 6.0);
    grad = dens_u / max(dens, 1e-6);
  }
  alpha *= mix(1.0, 0.45 + 1.1 * st, params.strand_opacity);

  let own = field(p);
  let ink = smear_ink(textureSampleLevel(orig, samp, uv, 0.0).rgb, params.threshold, params.softness, params.invert);
  let sharp = clamp(ink - own.b, 0.0, 1.0);
  return vec4f(clamp(alpha, 0.0, 1.0), clamp(grad, 0.0, 1.0), st, sharp);
}
