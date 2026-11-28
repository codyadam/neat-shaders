// Smear, color pass: color-maps the smeared photo. Where the trace left the photo sharp (the front
// of the subject) the photo shows as it is; everywhere it smeared, the subject's own pixels are gone
// from where they stood and exist only as the smear, gradient-mapped by how thin it has become (and
// partly by age): the dense body keeps its own dark tone and bleeds into the near-black core, and
// thinning smear runs through electric blue, cyan, a soft glow, pink and warm feathered tips.
// Behind the smear, the ground is the photo with the smeared-away subject replaced by its backdrop.
//   Ramp:  six stops on a Catmull-Rom curve in OKLab, so the gradient has no flat steps.
//   Mesh:  a mesh gradient sampled by smear age and strand.
//   Duo:   core to blue to cyan only.
// src = trace pass (R smeared ink, G age, B smeared luminance, A blur amount), orig = layer input.

import { smear_dir, smear_grain, smear_hash, smear_ink, smear_luma, smear_strand } from "./smear-common.wgsl";

struct Params {
  resolution: vec2f,
  time: f32,
  threshold: f32,
  softness: f32,
  invert: u32,
  angle: f32,
  strand_scale: f32,
  seed: f32,
  color_mode: i32,
  deep: vec3f,
  core: vec3f,
  light: vec3f,
  glow: vec3f,
  fringe: vec3f,
  tip: vec3f,
  ramp_shift: f32,
  ramp_scale: f32,
  strand_hue: f32,
  bleed: f32,
  age_mix: f32,
  tail_fade: f32,
  highlight: f32,
  highlight_pos: f32,
  opacity_gamma: f32,
  trail_amount: f32,
  blend: f32,
  mesh_warp: f32,
  ground: vec3f,
  ground_mix: f32,
  lighting: f32,
  grain_amount: f32,
  grain_chroma: f32,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;
@group(0) @binding(3) var orig: texture_2d<f32>;

fn to_linear(c: vec3f) -> vec3f {
  return pow(max(c, vec3f(0.0)), vec3f(2.2));
}

fn to_srgb(c: vec3f) -> vec3f {
  return pow(max(c, vec3f(0.0)), vec3f(1.0 / 2.2));
}

fn oklab(c_in: vec3f) -> vec3f {
  let c = to_linear(c_in);
  let l = 0.4122214708 * c.r + 0.5363325363 * c.g + 0.0514459929 * c.b;
  let m = 0.2119034982 * c.r + 0.6806995451 * c.g + 0.1073969566 * c.b;
  let s = 0.0883024619 * c.r + 0.2817188376 * c.g + 0.6299787005 * c.b;
  let lms = pow(max(vec3f(l, m, s), vec3f(0.0)), vec3f(1.0 / 3.0));
  return vec3f(
    0.2104542553 * lms.x + 0.7936177850 * lms.y - 0.0040720468 * lms.z,
    1.9779984951 * lms.x - 2.4285922050 * lms.y + 0.4505937099 * lms.z,
    0.0259040371 * lms.x + 0.7827717662 * lms.y - 0.8086757660 * lms.z,
  );
}

fn from_oklab(c: vec3f) -> vec3f {
  let l = c.x + 0.3963377774 * c.y + 0.2158037573 * c.z;
  let m = c.x - 0.1055613458 * c.y - 0.0638541728 * c.z;
  let s = c.x - 0.0894841775 * c.y - 1.2914855480 * c.z;
  let lms = vec3f(l * l * l, m * m * m, s * s * s);
  let rgb = vec3f(
    4.0767416621 * lms.x - 3.3077115913 * lms.y + 0.2309699292 * lms.z,
    -1.2684380046 * lms.x + 2.6097574011 * lms.y - 0.3413193965 * lms.z,
    -0.0041960863 * lms.x - 0.7034186147 * lms.y + 1.7076127010 * lms.z,
  );
  return to_srgb(clamp(rgb, vec3f(0.0), vec3f(1.0)));
}

fn catmull(p0: vec3f, p1: vec3f, p2: vec3f, p3: vec3f, t: f32) -> vec3f {
  let t2 = t * t;
  let t3 = t2 * t;
  return 0.5 * (2.0 * p1 + (p2 - p0) * t + (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * t2 + (3.0 * p1 - p0 - 3.0 * p2 + p3) * t3);
}

fn ramp(u_in: f32) -> vec3f {
  var stops = array<vec3f, 6>(oklab(params.deep), oklab(params.core), oklab(params.light), oklab(params.glow), oklab(params.fringe), oklab(params.tip));
  let x = clamp(u_in, 0.0, 1.0) * 5.0;
  let i = min(i32(floor(x)), 4);
  let t = x - f32(i);
  let p0 = stops[max(i - 1, 0)];
  let p1 = stops[i];
  let p2 = stops[i + 1];
  let p3 = stops[min(i + 2, 5)];
  return from_oklab(catmull(p0, p1, p2, p3, t));
}

fn mesh(u: f32, v: f32) -> vec3f {
  let a = clamp(u + params.mesh_warp * 0.15 * sin(v * 4.0 + params.seed), 0.0, 1.0);
  let b = clamp(v + params.mesh_warp * 0.2 * cos(u * 3.0 + params.seed), 0.0, 1.0);
  let sa = a * a * (3.0 - 2.0 * a);
  let sb = b * b * (3.0 - 2.0 * b);
  let near = mix(oklab(params.core), oklab(params.light), sb);
  let far = mix(oklab(params.fringe), oklab(params.tip), sb);
  let c = mix(near, far, sa);
  // The core still darkens toward the body.
  return from_oklab(mix(oklab(params.deep), c, smoothstep(0.0, 0.3, u)));
}

// Backdrop behind the subject: the photo in two rings around the pixel, weighted toward pixels
// that are not subject, so floor shading and vignettes carry under the smeared-away body.
fn backdrop(uv: vec2f) -> vec3f {
  let aspect = params.resolution.x / params.resolution.y;
  var sum = vec3f(0.0);
  var wsum = 0.0;
  for (var r = 0; r < 3; r++) {
    let radius = 0.06 * f32(r + 1) * f32(r + 1);
    for (var i = 0; i < 16; i++) {
      let a = (f32(i) + 0.5 * f32(r)) * 0.3926991;
      let o = clamp(uv + vec2f(cos(a) / aspect, sin(a)) * radius, vec2f(0.0), vec2f(1.0));
      let c = textureSampleLevel(orig, samp, o, 0.0).rgb;
      let w = pow(1.0 - smear_ink(c, params.threshold, params.softness, params.invert), 4.0) + 1e-4;
      sum += c * w;
      wsum += w;
    }
  }
  return sum / wsum;
}

fn finish(color_in: vec3f, uv: vec2f, px: vec2f) -> vec3f {
  var color = color_in;
  if (params.lighting > 0.0) {
    let aspect = params.resolution.x / params.resolution.y;
    let q = vec2f((uv.x - 0.5) * aspect, uv.y - 0.42);
    color *= mix(1.0, 1.06 - 0.32 * dot(q, q), params.lighting);
  }
  let gs = 0u;
  if (params.grain_amount > 0.0) {
    let l = smear_luma(color);
    let weight = 0.4 + 2.4 * l * (1.0 - l);
    let mono = smear_grain(px, gs);
    let chroma = vec3f(smear_grain(px, gs + 11u), smear_grain(px, gs + 23u), smear_grain(px, gs + 37u));
    color += (vec3f(mono) * (1.0 - params.grain_chroma) + chroma * params.grain_chroma) * params.grain_amount * weight;
  }
  // Triangular dither of one 8-bit step, so smooth gradients never quantize into bands.
  let pu = vec2u(vec2i(floor(px)) + vec2i(65536));
  let d = smear_hash(pu + vec2u(gs * 7u, 911u)) + smear_hash(pu + vec2u(gs * 13u, 577u)) - 1.0;
  return clamp(color + vec3f(d / 255.0), vec3f(0.0), vec3f(1.0));
}

@fragment fn fs_main(@location(0) uv: vec2f, @builtin(position) frag: vec4f) -> @location(0) vec4f {
  let f = textureSampleLevel(src, samp, uv, 0.0);
  let photo = textureSampleLevel(orig, samp, uv, 0.0).rgb;
  let aspect = params.resolution.x / params.resolution.y;
  let st = smear_strand(vec2f(uv.x * aspect, uv.y), smear_dir(params.angle), params.strand_scale, params.seed);
  let age = f.g;
  // Gradient-map the smeared photo: dense smear stays dark, thinning smear runs up the palette.
  let thin = 1.0 - clamp(f.r, 0.0, 1.0);
  let coord = mix(thin, age, params.age_mix);
  let u = clamp(coord * params.ramp_scale + params.ramp_shift + (st - 0.5) * params.strand_hue, 0.0, 1.0);

  var smear: vec3f;
  switch params.color_mode {
    case 1: {
      smear = mesh(u, st);
    }
    case 2: {
      let a = mix(oklab(params.deep), oklab(params.core), smoothstep(0.0, 0.45, u));
      smear = from_oklab(mix(a, oklab(params.light), smoothstep(0.35, 1.0, u)));
    }
    default: {
      smear = ramp(u);
    }
  }
  // Soft inner highlight: a band of light running through the middle of the smear.
  let hl = params.highlight * exp(-pow((coord - params.highlight_pos) / 0.16, 2.0)) * smoothstep(0.2, 0.9, st);
  smear = mix(smear, params.glow, clamp(hl, 0.0, 1.0));
  // The smeared body keeps its own tone first, then bleeds into the palette; barely blurred parts
  // of the subject stay their own tone, so color only appears where the photo has really smeared.
  let body = mix(params.deep, vec3f(f.b), 0.5);
  smear = mix(body, smear, smoothstep(0.0, max(params.bleed, 1e-3), coord) * smoothstep(0.15, 0.75, f.a));

  let ink = smear_ink(photo, params.threshold, params.softness, params.invert);
  let ground = mix(backdrop(uv), params.ground, params.ground_mix);
  // Anything darker than the backdrop (the subject, its soft edges, its shadow) leaves with the smear.
  let gl = max(smear_luma(ground), 0.05);
  let gone = clamp((gl - smear_luma(photo)) / gl * 4.0, 0.0, 1.0) * f.a;
  let base = mix(mix(photo, ground, gone), params.ground, params.ground_mix * (1.0 - ink));
  var alpha = pow(clamp(f.r, 0.0, 1.0), max(params.opacity_gamma, 0.05)) * params.trail_amount;
  // The far end of the smear fades out by age, so it never stops in a slab.
  alpha *= mix(1.0, 1.0 - smoothstep(0.35, 1.0, age), params.tail_fade);
  // Normal blend lays color over the ground; multiply layers it like transparent ink.
  let over = mix(base, smear, alpha);
  let layered = base * mix(vec3f(1.0), smear, alpha);
  var color = mix(over, layered, params.blend);
  // Where the trace did not blur at all, the photo is untouched.
  color = mix(photo, color, smoothstep(0.0, 0.4, f.a));
  return vec4f(finish(color, uv, frag.xy), 1.0);
}
