// Smear, color pass: gradient-maps the traced field and lays it over the ground with the sharp
// subject on top, then soft light and fine grain.
//   Ramp:  density picks the color: deep core, electric blue, cyan, pink fringe, warm tip. Older
//          ink and one edge of the trail lean warmer, so tips and rims catch the fringe colors.
//   Film:  thin-film iridescence: the hue cycles through the palette with density and age.
//   Mesh:  a mesh gradient laid out in trail space (age along, side across) with drifting control
//          points; density darkens it toward the core.
//   Mono:  one ink, ground to core to deep.
//   Spectral: subtractive. Each channel absorbs over its own smear length, so the core is black
//          where all overlap and the longest channel leaves colored, translucent tips.
// src = trace pass, orig = layer input.

import { smear_dir, smear_grain, smear_luma, smear_noise } from "./smear-common.wgsl";

struct Params {
  resolution: vec2f,
  time: f32,
  color_mode: i32,
  deep: vec3f,
  core: vec3f,
  light: vec3f,
  fringe: vec3f,
  tip: vec3f,
  angle: f32,
  seed: f32,
  warm_patches: f32,
  ramp_gamma: f32,
  tip_shift: f32,
  side_shift: f32,
  fade: f32,
  trail_amount: f32,
  film_freq: f32,
  mesh_motion: f32,
  hue_speed: f32,
  flow_period: f32,
  subject_keep: f32,
  subject_tint: f32,
  ground: vec3f,
  source_keep: f32,
  lighting: f32,
  grain_amount: f32,
  grain_chroma: f32,
  grain_animate: u32,
  spectral_order: i32,
  absorb: f32,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;
@group(0) @binding(3) var orig: texture_2d<f32>;

// Cool ramp by density: cyan haze, electric blue, deep core.
fn ramp(x_in: f32) -> vec3f {
  let x = clamp(x_in, 0.0, 1.0);
  let c = mix(params.light, params.core, smoothstep(0.05, 0.5, x));
  return mix(c, params.deep, smoothstep(0.5, 0.92, x));
}

// Cyclic palette for film mode: light, core, fringe, tip and back.
fn film(h: f32) -> vec3f {
  let x = fract(h) * 4.0;
  let i = floor(x);
  let f = smoothstep(0.0, 1.0, x - i);
  if (i < 1.0) {
    return mix(params.light, params.core, f);
  }
  if (i < 2.0) {
    return mix(params.core, params.fringe, f);
  }
  if (i < 3.0) {
    return mix(params.fringe, params.tip, f);
  }
  return mix(params.tip, params.light, f);
}

fn loop_phase() -> f32 {
  return params.time / max(params.flow_period, 0.5);
}

// Where warm light leaks into the smear: older ink, one rim, and soft patches stretched along it.
fn warmth(x0: f32, age: f32, side: f32, uv: vec2f) -> f32 {
  let aspect = params.resolution.x / params.resolution.y;
  let dir = smear_dir(params.angle);
  let p = vec2f(uv.x * aspect, uv.y);
  let patch_noise = smear_noise(vec2f(dot(p, vec2f(-dir.y, dir.x)) * 7.0, dot(p, dir) * 1.6) + vec2f(params.seed * 1.7 + 3.0));
  let w = params.tip_shift * age + params.side_shift * side * 0.5 + (patch_noise - 0.45) * params.warm_patches;
  return clamp(w, 0.0, 1.0) * (1.0 - smoothstep(0.3, 0.75, x0));
}

fn trail_color(d: f32, age: f32, side: f32, uv: vec2f) -> vec3f {
  let x0 = pow(clamp(d, 0.0, 1.0), max(params.ramp_gamma, 0.05));
  let w = warmth(x0, age, side, uv);
  let warm = mix(params.fringe, params.tip, smoothstep(0.45, 1.0, w));
  switch params.color_mode {
    case 1: {
      let h = x0 * params.film_freq + age * 0.35 + side * 0.15 + params.hue_speed * loop_phase();
      let c = mix(film(h), params.deep, smoothstep(0.62, 0.95, x0));
      return mix(c, warm, smoothstep(0.0, 0.7, w) * 0.5);
    }
    case 2: {
      let ph = loop_phase() * 6.2831853;
      let u = clamp(age + params.mesh_motion * 0.18 * sin(ph + side * 2.6), 0.0, 1.0);
      let v = clamp(side * 0.5 + 0.5 + params.mesh_motion * 0.18 * cos(ph + age * 3.1), 0.0, 1.0);
      let su = smoothstep(0.0, 1.0, u);
      let sv = smoothstep(0.0, 1.0, v);
      let top = mix(params.core, params.fringe, su);
      let bottom = mix(params.light, params.tip, su);
      let mesh = mix(top, bottom, sv);
      return mix(mesh, params.deep, smoothstep(0.55, 0.95, x0));
    }
    case 3: {
      let a = mix(params.light, params.core, smoothstep(0.0, 0.5, x0));
      return mix(a, params.deep, smoothstep(0.5, 0.95, x0));
    }
    default: {
      return mix(ramp(x0), warm, smoothstep(0.0, 0.6, w));
    }
  }
}

fn finish(color_in: vec3f, uv: vec2f, px: vec2f) -> vec3f {
  var color = color_in;
  if (params.lighting > 0.0) {
    let aspect = params.resolution.x / params.resolution.y;
    let q = vec2f((uv.x - 0.5) * aspect, uv.y - 0.42);
    color *= mix(1.0, 1.06 - 0.32 * dot(q, q), params.lighting);
  }
  if (params.grain_amount > 0.0) {
    var gs = 0u;
    if (params.grain_animate == 1u) {
      gs = u32(floor(params.time * 24.0));
    }
    let l = smear_luma(color);
    let weight = 0.4 + 2.4 * l * (1.0 - l);
    let mono = smear_grain(px, gs);
    let chroma = vec3f(smear_grain(px, gs + 11u), smear_grain(px, gs + 23u), smear_grain(px, gs + 37u));
    color += (vec3f(mono) * (1.0 - params.grain_chroma) + chroma * params.grain_chroma) * params.grain_amount * weight;
  }
  return clamp(color, vec3f(0.0), vec3f(1.0));
}

@fragment fn fs_main(@location(0) uv: vec2f, @builtin(position) frag: vec4f) -> @location(0) vec4f {
  let f = textureSampleLevel(src, samp, uv, 0.0);
  let photo = textureSampleLevel(orig, samp, uv, 0.0).rgb;
  let d = f.r;
  let age = f.g;
  let side = f.b * 2.0 - 1.0;

  var color = mix(params.ground, photo, params.source_keep);
  if (params.color_mode == 4) {
    // R/G/B of the trace hold short, mid and long densities; the order picks which channel runs longest.
    var dens: vec3f;
    switch params.spectral_order {
      case 1: {
        dens = vec3f(f.b, f.g, f.r);
      }
      case 2: {
        dens = vec3f(f.r, f.g, f.b);
      }
      default: {
        dens = vec3f(f.g, f.b, f.r);
      }
    }
    color *= mix(vec3f(1.0), exp(-params.absorb * dens), params.trail_amount);
    let subject_s = mix(photo, params.deep * smear_luma(photo) * 2.0, params.subject_tint);
    color = mix(color, subject_s, f.a * params.subject_keep);
    return vec4f(finish(color, uv, frag.xy), 1.0);
  }
  let alpha = smoothstep(0.0, max(params.fade, 1e-3), d) * params.trail_amount;
  color = mix(color, trail_color(d, age, side, uv), alpha);
  // The sharp subject sits on top, optionally pulled toward the deep ink.
  let subject = mix(photo, params.deep * smear_luma(photo) * 2.0, params.subject_tint);
  color = mix(color, subject, f.a * params.subject_keep);

  return vec4f(finish(color, uv, frag.xy), 1.0);
}
