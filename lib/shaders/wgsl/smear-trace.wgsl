// Smear, trace pass: a variable motion blur of the photo itself. Each pixel gathers the photo
// upstream along the curl-noise flow over a length that grows from the front of the subject to its
// back (the rear field), so the face stays sharp while the back, haunches and tail bleed into the
// trail. Samples also defocus: the ink they read mixes from sharp to blurred as the blur grows.
// Each strand of the smear gets its own length, so tails taper into staggered feathers.
// Kernels: Decay (weighted toward the pixel, long soft tail), Box (classic motion blur),
// Gaussian (dense near the body, short fade).
// src = flow pass (RG flow, B blurred ink, A rear), orig = layer input. Half-float output.
// Out: R = smeared ink, G = age (0 at the source, 1 a full length downstream),
//      B = luminance of the smeared ink, A = blur amount at this pixel (0 sharp, 1 fully smeared).

import { smear_dir, smear_ink, smear_luma, smear_strand } from "./smear-common.wgsl";

struct Params {
  resolution: vec2f,
  time: f32,
  threshold: f32,
  softness: f32,
  invert: u32,
  angle: f32,
  length: f32,
  warp: f32,
  transition: f32,
  transition_width: f32,
  kernel: i32,
  steps: i32,
  absorb: f32,
  tail_gamma: f32,
  tail_decay: f32,
  dof: f32,
  drag: f32,
  feather: f32,
  strand_scale: f32,
  strand_opacity: f32,
  seed: f32,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;
@group(0) @binding(3) var orig: texture_2d<f32>;

var<private> aspect: f32;

fn inside(q: vec2f) -> bool {
  let uv = vec2f(q.x / aspect, q.y);
  return all(uv >= vec2f(0.0)) && all(uv <= vec2f(1.0));
}

fn field(q: vec2f) -> vec4f {
  if (!inside(q)) {
    return vec4f(0.5, 0.5, 0.0, 1.0);
  }
  return textureSampleLevel(src, samp, vec2f(q.x / aspect, q.y), 0.0);
}

fn photo(q: vec2f) -> vec3f {
  return textureSampleLevel(orig, samp, clamp(vec2f(q.x / aspect, q.y), vec2f(0.0), vec2f(1.0)), 0.0).rgb;
}

fn heading(f: vec4f, dir: vec2f) -> vec2f {
  let h = dir + (f.rg - 0.5) * 8.0 * params.warp * 0.3;
  let m = length(h);
  if (m < 1e-4) {
    return dir;
  }
  return h / m;
}

fn kernel(t_in: f32) -> f32 {
  let t = clamp(t_in, 0.0, 1.0);
  switch params.kernel {
    case 1: {
      return 1.0 - smoothstep(0.85, 1.0, t);
    }
    case 2: {
      return exp(-t * t * 6.0 * (1.0 + params.tail_decay));
    }
    default: {
      return pow(1.0 - t, max(params.tail_gamma, 0.05)) * exp(-params.tail_decay * t);
    }
  }
}

@fragment fn fs_main(@location(0) uv: vec2f, @builtin(position) frag: vec4f) -> @location(0) vec4f {
  aspect = params.resolution.x / params.resolution.y;
  let p = vec2f(uv.x * aspect, uv.y);
  let dir = smear_dir(params.angle);
  let st = smear_strand(p, dir, params.strand_scale, params.seed);

  let w = max(params.transition_width, 1e-3);
  let blur = smoothstep(params.transition - 0.5 * w, params.transition + 0.5 * w, field(p).a);
  // Squared, so the blur starts gently where the sharp front hands over.
  let len = params.length * blur * blur * max(1.0 + params.feather * (st - 0.5) * 1.6, 0.05);

  let here = photo(p);
  let ink_here = smear_ink(here, params.threshold, params.softness, params.invert);
  if (len < 1.5 / params.resolution.y) {
    return vec4f(ink_here, 0.0, smear_luma(here), blur);
  }

  let n = clamp(params.steps, 8, 160);
  let h = len / f32(n);
  // Interleaved-gradient offset: hides the step pattern without visible noise.
  let j = fract(52.9829189 * fract(dot(frag.xy, vec2f(0.06711056, 0.00583715))));

  var q = p;
  var f = field(q);
  // Drag displaces the whole smear downstream: the window starts a little upstream of the pixel.
  let skip = params.drag * blur * len * 0.35;
  for (var k = 0; k < 6; k++) {
    q -= heading(f, dir) * skip / 6.0;
    f = field(q);
  }

  var wsum = 0.0;
  var ink_sum = 0.0;
  var age_sum = 0.0;
  var luma_sum = 0.0;
  for (var k = 0; k < n; k++) {
    q -= heading(f, dir) * select(1.0, j, k == 0) * h;
    f = field(q);
    let t = (f32(k) + j) / f32(n);
    let c = photo(q);
    let sharp = smear_ink(c, params.threshold, params.softness, params.invert);
    // Depth of field on the photo: the further down the smear, the more the ink defocuses.
    let m = clamp(params.dof * mix(blur, 1.0, t), 0.0, 1.0);
    var s = mix(sharp, f.b, m);
    if (!inside(q)) {
      s = 0.0;
    }
    let wk = kernel(t);
    wsum += wk;
    ink_sum += wk * s;
    age_sum += wk * s * (t * len + skip) / max(params.length, 1e-3);
    luma_sum += wk * s * smear_luma(c);
  }

  let mean = ink_sum / max(wsum, 1e-5);
  var alpha = 1.0 - exp(-mean * params.absorb * 3.0);
  alpha /= 1.0 - exp(-params.absorb * 3.0);
  alpha *= mix(1.0, 0.45 + 1.1 * st, params.strand_opacity * blur);
  let age = age_sum / max(ink_sum, 1e-5);
  let luma = luma_sum / max(ink_sum, 1e-5);
  return vec4f(clamp(alpha, 0.0, 1.0), clamp(age, 0.0, 1.0), luma, blur);
}
