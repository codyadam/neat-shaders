// Smear print, composite pass. A screen print of thin, open dry-brush strokes in misregistered
// inks on a knit ground, with the curl-noise drift trail laid over it, then soft window light and
// fine grain.
// src = the field from the drift or tone passes: R = trail density, G = blurred tone,
// B = trail age, A = ink mask. orig = layer input.
// `print_amount` and `trail_amount` are fixed per registry entry for Screen print / Drift trail.

import { smear_dir, smear_fabric, smear_grain, smear_hash, smear_luma, smear_noise } from "./smear-common.wgsl";

struct Params {
  resolution: vec2f,
  time: f32,
  angle: f32,
  seed: f32,
  print_amount: f32,
  trail_amount: f32,
  // Trail
  trail_tip: vec3f,
  trail_fringe: vec3f,
  trail_light: vec3f,
  trail_core: vec3f,
  trail_deep: vec3f,
  tip_shift: f32,
  haze: f32,
  haze_radius: f32,
  split: f32,
  fade: f32,
  levels_low: f32,
  levels_high: f32,
  trail_cover: f32,
  source_keep: f32,
  // Print
  ground: vec3f,
  underbase: vec3f,
  ink_light: vec3f,
  ink_core: vec3f,
  ink_deep: vec3f,
  accent: vec3f,
  accent_amount: f32,
  underbase_amount: f32,
  strokes: f32,
  stroke_width: f32,
  stroke_length: f32,
  stroke_open: f32,
  stroke_follow: f32,
  clustering: f32,
  brush_angle: f32,
  dryness: f32,
  line_amount: f32,
  line_weight: f32,
  misregister: f32,
  // Surface and finish
  fabric_amount: f32,
  fabric_scale: f32,
  lighting: f32,
  grain_amount: f32,
  grain_chroma: f32,
  // Motion
  boil: u32,
  boil_fps: f32,
  wobble: f32,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;
@group(0) @binding(3) var orig: texture_2d<f32>;

var<private> aspect: f32;
var<private> pixel: f32;

fn to_uv(p: vec2f) -> vec2f {
  return vec2f(p.x / aspect, p.y);
}

fn field(uv: vec2f) -> vec4f {
  return textureSampleLevel(src, samp, clamp(uv, vec2f(0.0), vec2f(1.0)), 0.0);
}

fn rot(v: vec2f, a: f32) -> vec2f {
  let c = cos(a);
  let s = sin(a);
  return vec2f(c * v.x - s * v.y, s * v.x + c * v.y);
}

// Integer seed for this frame: boiling strokes redraw a few times a second, like stop-motion.
fn frame_seed() -> u32 {
  var s = u32(max(params.seed, 0.0));
  if (params.boil == 1u) {
    s += u32(floor(params.time * max(params.boil_fps, 0.5))) * 7u;
  }
  return s;
}

// Each ink layer lands a little off register; layer 0 (the underbase) drifts furthest.
fn ink_offset(layer: f32, s: u32) -> vec2f {
  var a = (f32(s % 997u) + layer) * 2.39996;
  if (params.boil == 1u) {
    a += (smear_hash(vec2u(s, u32(layer) + 3u)) - 0.5) * 6.2831853 * params.wobble;
  }
  var amount = params.misregister;
  if (layer < 0.5) {
    amount *= 1.6;
  }
  return vec2f(cos(a), sin(a)) * amount;
}

fn ink_hold(px: vec2f) -> f32 {
  let cell = max(2.4 * params.fabric_scale * params.resolution.y / 1000.0, 1.5);
  return mix(1.0, 0.45 + 0.55 * smear_fabric(px, cell), params.fabric_amount);
}

// One tapered dry-brush stroke centered at c along d; half length l, half width w, in unit space.
// Bristles skip along the stroke and the brush runs dry toward its tail, leaving ground showing.
fn stroke(p: vec2f, c: vec2f, d: vec2f, l: f32, w: f32, seed: f32) -> f32 {
  let r = p - c;
  let t = dot(r, d) / l;
  if (abs(t) > 1.0) {
    return 0.0;
  }
  let bend = w * 0.6 * (t * t - 0.3) * (fract(seed * 7.3) - 0.5);
  let v = dot(r, vec2f(-d.y, d.x)) + bend;
  // Blade profile: fattest just behind the middle, tapering to a point at both ends.
  let tt = t * 0.9 + 0.1;
  let width = w * pow(max(1.0 - tt * tt, 0.0), 0.65) + pixel * 0.35;
  var a = 1.0 - smoothstep(width - pixel, width + pixel, abs(v));
  let across = v / max(w, 1e-4);
  let bristle = smear_noise(vec2f(t * 2.5 + seed * 17.0, across * 3.2 + seed * 31.0));
  let run = t * 0.5 + 0.5;
  let skip = smear_noise(vec2f(t * 7.0 + seed * 5.0, across * 1.6 + seed * 13.0));
  a *= 1.0 - params.dryness * smoothstep(0.48, 0.64, bristle);
  a *= 1.0 - params.dryness * smoothstep(0.75 - run * 0.35, 0.85 - run * 0.35, skip);
  return a * (1.0 - smoothstep(0.85, 1.0, abs(t)));
}

fn shape_dir(c: vec2f) -> vec3f {
  let uv = to_uv(c);
  let e = 2.0 / params.resolution;
  let dx = field(uv + vec2f(e.x, 0.0)).g - field(uv - vec2f(e.x, 0.0)).g;
  let dy = field(uv + vec2f(0.0, e.y)).g - field(uv - vec2f(0.0, e.y)).g;
  let g = vec2f(dx / (2.0 * e.x * aspect), dy / (2.0 * e.y));
  let strength = smoothstep(0.0, 4.0, length(g));
  if (length(g) < 1e-4) {
    return vec3f(0.0, 0.0, 0.0);
  }
  return vec3f(normalize(g), strength);
}

fn keyline(p: vec2f) -> f32 {
  let uv = to_uv(p);
  let r = max(params.line_weight * params.resolution.y / 1000.0, 0.75) / params.resolution;
  let inside = min(
    min(field(uv + vec2f(r.x, 0.0)).a, field(uv - vec2f(r.x, 0.0)).a),
    min(field(uv + vec2f(0.0, r.y)).a, field(uv - vec2f(0.0, r.y)).a),
  );
  return smoothstep(0.3, 0.7, field(uv).a) * (1.0 - smoothstep(0.3, 0.7, inside));
}

// Strokes scattered in cells about half a stroke long, each picking an ink by the local tone and
// laid over a fatter, misregistered underbase copy. Returns premultiplied ink and coverage.
fn print_layer(p: vec2f, px: vec2f) -> vec4f {
  let s = frame_seed();
  let cell = max(params.stroke_length, 0.005) * 0.55;
  let base = floor(p / cell);
  let hold = ink_hold(px);
  let brush = smear_dir(params.brush_angle);
  let off_under = ink_offset(0.0, s);
  let off_light = ink_offset(1.0, s);
  let off_core = ink_offset(2.0, s);
  let off_deep = ink_offset(3.0, s);
  let off_accent = ink_offset(4.0, s);

  // Keyline: the ink mask minus a small erosion of it. Stems, whiskers and fingers print whole as
  // fine lines; solid shapes only get a contour and are filled by strokes.
  let line = keyline(p - off_deep) * hold * params.line_amount;
  var under = keyline(p - off_under) * hold * params.line_amount * params.underbase_amount;
  var acc = vec4f(params.ink_core * line, line);

  let count = i32(ceil(clamp(params.strokes, 0.0, 6.0)));
  for (var j = -1; j <= 1; j++) {
    for (var i = -1; i <= 1; i++) {
      for (var k = 0; k < 6; k++) {
        if (k >= count) {
          break;
        }
        // Fractional stroke counts thin out the last stroke slot instead of popping.
        let partial = clamp(params.strokes - f32(k), 0.0, 1.0);
        let idc = vec2u(vec2i(base) + vec2i(i, j) + vec2i(8192)) * vec2u(6u, 1u) + vec2u(u32(k), s * 977u);
        let r1 = smear_hash(idc);
        let r2 = smear_hash(idc + 101u);
        let r3 = smear_hash(idc + 202u);
        let r4 = smear_hash(idc + 303u);
        let r5 = smear_hash(idc + 404u);
        let r6 = smear_hash(idc + 505u);
        let r7 = smear_hash(idc + 606u);
        let r8 = smear_hash(idc + 707u);
        let c = (base + vec2f(f32(i), f32(j)) + vec2f(r1, r2)) * cell;
        let f = field(to_uv(c));
        // Strokes land on the subject and in the body of busy areas, so gaps between stems fill
        // with drawn marks instead of tracing the photo.
        let here = max(f.a, smoothstep(0.3, 0.8, f.g));
        // Marks gather in loose patches with bare fabric between them, like a hand-pulled print.
        let patchy = smear_noise(c * 0.55 / max(params.stroke_length, 0.02) + vec2f(f32(s % 89u) * 3.1));
        let clustered = mix(1.0, smoothstep(0.32, 0.62, patchy) * 1.25, params.clustering);
        let keep = smoothstep(0.2, 0.7, here) * (1.0 - params.stroke_open) * partial * clustered;
        if (r3 > keep) {
          continue;
        }
        let sd = shape_dir(c);
        var along = brush;
        if (sd.z > 1e-3) {
          along = vec2f(-sd.y, sd.x);
        }
        if (dot(along, brush) < 0.0) {
          along = -along;
        }
        along = normalize(mix(brush, along, params.stroke_follow * smoothstep(0.05, 0.5, sd.z)) + vec2f(1e-4));
        along = rot(along, (r4 - 0.5) * 0.3);
        var l = params.stroke_length * (0.3 + 0.7 * r5) * 0.5;
        let w = params.stroke_width * (0.45 + r6) * 0.5;
        let pick = f.g * 0.85 + (r7 - 0.5) * 0.8;
        var color = params.ink_light;
        var off = off_light;
        if (pick > 0.8) {
          color = params.ink_deep;
          off = off_deep;
        } else if (pick > 0.34) {
          color = params.ink_core;
          off = off_core;
        }
        // Accents print as small bursts: short spokes radiating from a shared center.
        let burst_cell = cell * 3.0;
        let burst = (floor(c / burst_cell) + vec2f(0.5)) * burst_cell;
        let burst_id = vec2u(vec2i(floor(c / burst_cell)) + vec2i(8192));
        if (smear_hash(burst_id + vec2u(s * 31u, 9u)) < params.accent_amount * 0.35 && r8 < 0.75) {
          color = params.accent;
          off = off_accent;
          let spoke = c - burst;
          if (length(spoke) > 1e-4) {
            along = normalize(spoke);
          }
          l *= 0.6;
        }
        let a = stroke(p - off, c, along, l, w, r1 + r2) * hold;
        under = max(under, stroke(p - off_under, c, along, l * 1.06, w * 1.4, r1 + r2 + 0.5) * hold * params.underbase_amount);
        acc = acc * (1.0 - a) + vec4f(color * a, a);
      }
    }
  }
  let ground = mix(params.ground, params.underbase, under);
  return vec4f(ground * (1.0 - acc.a) + acc.rgb, max(acc.a, under));
}

fn levels(d: f32) -> f32 {
  return clamp((d - params.levels_low) / max(params.levels_high - params.levels_low, 1e-4), 0.0, 1.0);
}

// Iridescent ramp: warm tips, pink fringe, cyan body, electric blue core, deep indigo ink.
fn trail_ramp(g_in: f32) -> vec3f {
  let g = clamp(g_in, 0.0, 1.0);
  var c = mix(params.trail_tip, params.trail_fringe, smoothstep(0.0, 0.1, g));
  c = mix(c, params.trail_light, smoothstep(0.1, 0.26, g));
  c = mix(c, params.trail_core, smoothstep(0.26, 0.52, g));
  c = mix(c, params.trail_deep, smoothstep(0.52, 1.0, g));
  return c;
}

// Density softened toward a ring average out in the trail, so tips melt into haze.
fn hazed(uv: vec2f) -> vec2f {
  let f = field(uv);
  if (params.haze <= 0.0) {
    return vec2f(f.r, f.b);
  }
  let r = params.haze_radius;
  var sum = vec2f(f.r, f.b);
  for (var k = 0; k < 8; k++) {
    let a = f32(k) * 0.7853982 + 0.39;
    let o = vec2f(cos(a) * r / aspect, sin(a) * r);
    let g = field(uv + o);
    let g2 = field(uv + o * 0.45);
    sum += vec2f(g.r, g.b) + vec2f(g2.r, g2.b);
  }
  sum /= 17.0;
  let k = params.haze * (1.0 - f.a);
  return mix(vec2f(f.r, f.b), sum, k);
}

@fragment fn fs_main(@location(0) uv: vec2f, @builtin(position) frag: vec4f) -> @location(0) vec4f {
  aspect = params.resolution.x / params.resolution.y;
  pixel = 1.0 / params.resolution.y;
  let p = vec2f(uv.x * aspect, uv.y);
  let px = frag.xy;
  let here = field(uv);

  var color = params.ground;
  var printed = 0.0;
  if (params.print_amount > 0.0) {
    let pr = print_layer(p, px);
    color = mix(params.ground, pr.rgb, params.print_amount);
    printed = pr.a * params.print_amount;
  } else {
    color = mix(params.ground, textureSampleLevel(orig, samp, uv, 0.0).rgb, params.source_keep);
  }

  if (params.trail_amount > 0.0) {
    let dir = smear_dir(params.angle);
    let off = vec2f(dir.x / aspect, dir.y) * params.split * (1.0 - here.a);
    let fr = hazed(uv - off);
    let fg = hazed(uv);
    let fb = hazed(uv + off);
    let d = vec3f(levels(fr.x), levels(fg.x), levels(fb.x));
    let shift = params.tip_shift;
    let cr = trail_ramp(d.r * (1.0 - fr.y * shift));
    let cg = trail_ramp(d.g * (1.0 - fg.y * shift));
    let cb = trail_ramp(d.b * (1.0 - fb.y * shift));
    let fade = max(params.fade, 1e-3);
    var alpha = vec3f(smoothstep(0.0, fade, d.r), smoothstep(0.0, fade, d.g), smoothstep(0.0, fade, d.b));
    // The trail steps back over the printed subject so open brushwork there stays airy.
    let subject = max(printed, smoothstep(0.15, 0.6, here.a) * max(params.print_amount, params.source_keep));
    alpha *= params.trail_amount * (1.0 - (1.0 - params.trail_cover) * subject);
    color = mix(color, vec3f(cr.r, cg.g, cb.b), alpha);
  }

  if (params.print_amount > 0.0) {
    let cell = max(2.4 * params.fabric_scale * params.resolution.y / 1000.0, 1.5);
    color *= mix(1.0, 0.8 + 0.26 * smear_fabric(px, cell), params.fabric_amount);
  }
  if (params.lighting > 0.0) {
    // Soft window light from the upper right, falling off toward the lower left.
    let q = vec2f((uv.x - 0.62) * aspect, uv.y - 0.34);
    let light = 1.1 - 0.55 * dot(q, q) - 0.12 * uv.y;
    color *= mix(1.0, light, params.lighting);
  }
  if (params.grain_amount > 0.0) {
    var gs = 0u;
    if (params.boil == 1u) {
      gs = u32(floor(params.time * 24.0));
    }
    let l = smear_luma(color);
    // Grain sits in the midtones; deep ink and bright ground stay clean.
    let weight = 0.35 + 2.6 * l * (1.0 - l);
    let mono = smear_grain(px, gs);
    let chroma = vec3f(smear_grain(px, gs + 11u), smear_grain(px, gs + 23u), smear_grain(px, gs + 37u));
    color += (vec3f(mono) * (1.0 - params.grain_chroma) + chroma * params.grain_chroma) * params.grain_amount * weight;
  }
  return vec4f(clamp(color, vec3f(0.0), vec3f(1.0)), 1.0);
}
