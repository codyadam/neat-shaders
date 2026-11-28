// Smear print, drift pass: traces each pixel back along the trail direction bent by the curl flow
// and averages the ink it passes. The leading edge of the subject stays sharp: the smear length
// ramps up with how much subject lies ahead of a pixel, so the face of a walker or the front of a
// bouquet keeps its drawing while the back drags out.
// src = flow pass, orig = layer input.
// Out: R = trail density, G = blurred tone, B = mean trail distance of the ink (0 subject, 1 tips),
// A = unsmeared ink mask.

import { smear_dir, smear_hash, smear_ink, smear_noise } from "./smear-common.wgsl";

struct Params {
  resolution: vec2f,
  time: f32,
  threshold: f32,
  softness: f32,
  invert: u32,
  angle: f32,
  trail_length: f32,
  front_keep: f32,
  front_softness: f32,
  warp: f32,
  spread: f32,
  falloff: f32,
  gain: f32,
  streak: f32,
  strands: f32,
  strand_width: f32,
  noise_scale: f32,
  samples: i32,
  seed: f32,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;
@group(0) @binding(3) var orig: texture_2d<f32>;

const DEPTH_TAPS: i32 = 20;

fn ink_at(p: vec2f, aspect: f32) -> f32 {
  let uv = vec2f(p.x / aspect, p.y);
  if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0))) {
    return 0.0;
  }
  let c = textureSampleLevel(orig, samp, uv, 0.0).rgb;
  return smear_ink(c, params.threshold, params.softness, params.invert);
}

fn curl_at(p: vec2f, aspect: f32) -> vec2f {
  let uv = clamp(vec2f(p.x / aspect, p.y), vec2f(0.0), vec2f(1.0));
  return (textureSampleLevel(src, samp, uv, 0.0).rg - 0.5) * 8.0;
}

@fragment fn fs_main(@location(0) uv: vec2f, @builtin(position) frag: vec4f) -> @location(0) vec4f {
  let aspect = params.resolution.x / params.resolution.y;
  let p = vec2f(uv.x * aspect, uv.y);
  let dir = smear_dir(params.angle);
  let n = vec2f(-dir.y, dir.x);
  let here = textureSampleLevel(src, samp, uv, 0.0);
  let orig_ink = ink_at(p, aspect);
  let seed = u32(max(params.seed, 0.0));

  // Subject lying ahead of this pixel (toward the leading edge), in frame heights.
  let reach = max(params.trail_length, 0.05);
  var depth = 0.0;
  for (var k = 1; k <= DEPTH_TAPS; k++) {
    depth += ink_at(p - dir * reach * f32(k) / f32(DEPTH_TAPS), aspect);
  }
  depth *= reach / f32(DEPTH_TAPS);
  let soft = max(params.front_softness, 1e-3);
  let ramp = smoothstep(params.front_keep - soft, params.front_keep + soft, depth);

  let len = params.trail_length * ramp;
  let samples = clamp(params.samples, 1, 128);
  let cell = vec2u(vec2i(floor(frag.xy)) + vec2i(65536));
  // A per-pixel start offset turns banding from the fixed step pattern into fine noise.
  let jitter = smear_hash(cell + vec2u(seed * 131u, 911u));
  let step_len = len / f32(samples);
  var pos = p + dir * step_len * (1.0 - jitter);
  var acc = orig_ink;
  var wsum = 1.0;
  var peak = orig_ink;
  var age = 0.0;
  for (var i = 0; i < 128; i++) {
    if (i >= samples || len <= 1e-5) {
      break;
    }
    let t = (f32(i) + jitter) / f32(samples);
    let c = curl_at(pos, aspect);
    let v = dir + c * params.warp * (0.25 + t) * ramp;
    pos -= normalize(v + vec2f(1e-5)) * step_len;
    // Sideways scatter that widens down the trail, so its edges feather out into haze.
    let side = smear_hash(cell + vec2u(u32(i) * 7919u, 17u)) - 0.5;
    let m = ink_at(pos + n * side * params.spread * t * len, aspect);
    let w = pow(1.0 - t * 0.98, params.falloff);
    acc += m * w;
    wsum += w;
    peak = max(peak, m * w);
    age += m * w * t;
  }
  var d = mix(acc / wsum, peak, params.streak);
  d = 1.0 - pow(1.0 - clamp(d, 0.0, 1.0), max(params.gain, 0.05));
  // The stream function labels each streamline, so strands follow the curving flow.
  let stream = dot(p, n) + params.warp * 0.75 * here.b / max(params.noise_scale, 1e-3);
  let sq = vec2f(stream / max(params.strand_width, 1e-4), dot(p, dir) * 3.0 + params.seed);
  let strand = smear_noise(sq) * 0.65 + smear_noise(sq * vec2f(2.3, 1.7) + 5.0) * 0.35;
  d *= 1.0 - params.strands * ramp * (1.0 - smoothstep(0.15, 0.85, strand));
  return vec4f(d, here.a, age / max(acc, 1e-4), orig_ink);
}
