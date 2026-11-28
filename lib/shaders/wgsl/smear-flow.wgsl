// Smear, flow pass: curl of an fbm potential in a frame stretched along the smear, a
// divergence-free field whose streamlines curve and swirl. Animated flow walks the noise
// around a circle, so the motion loops every `flow_period` seconds.
// Out: RG = curl (0.5 + v / 8), BA = the two blurred source channels carried over from the blur passes.

import { smear_dir, smear_noise } from "./smear-common.wgsl";

struct Params {
  resolution: vec2f,
  time: f32,
  has_tone: u32,
  angle: f32,
  noise_scale: f32,
  noise_stretch: f32,
  seed: f32,
  flow_animate: u32,
  flow_period: f32,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;

fn potential(q_in: vec2f) -> f32 {
  var q = q_in;
  var sum = 0.0;
  var amp = 0.5;
  for (var i = 0; i < 5; i++) {
    sum += smear_noise(q) * amp;
    q = q * 2.07 + vec2f(11.3, 4.7);
    amp *= 0.55;
  }
  return sum;
}

@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let aspect = params.resolution.x / params.resolution.y;
  let p = vec2f(uv.x * aspect, uv.y);
  let dir = smear_dir(params.angle);
  let n = vec2f(-dir.y, dir.x);
  var q = vec2f(dot(p, dir) / max(params.noise_stretch, 0.1), dot(p, n)) * params.noise_scale;
  q += vec2f(params.seed * 13.17, params.seed * 7.31);
  if (params.flow_animate == 1u) {
    let phase = 6.2831853 * params.time / max(params.flow_period, 0.5);
    q += vec2f(cos(phase), sin(phase)) * 0.45;
  }
  let e = 0.02;
  let dx = potential(q + vec2f(e, 0.0)) - potential(q - vec2f(e, 0.0));
  let dy = potential(q + vec2f(0.0, e)) - potential(q - vec2f(0.0, e));
  let curl = vec2f(dy, -dx) / (2.0 * e);
  let v = dir * curl.x + n * curl.y;
  var carried = vec2f(0.0);
  if (params.has_tone == 1u) {
    carried = textureSampleLevel(src, samp, uv, 0.0).rg;
  }
  return vec4f(clamp(v / 8.0 + 0.5, vec2f(0.0), vec2f(1.0)), carried);
}
