// Smear print, tone passes: the ink mask and a separable Gaussian blur of it.
// Pass `tone_axis` (1,0) reads the media; (0,1) reads the first pass.
// Out: R = ink mask, G = blurred mask (stroke tone and contour direction), B = 0, A = ink mask.

import { smear_ink } from "./smear-common.wgsl";

struct Params {
  resolution: vec2f,
  time: f32,
  tone_axis: vec2f,
  threshold: f32,
  softness: f32,
  invert: u32,
  stroke_length: f32,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;

const TAPS: i32 = 24;

fn tap(uv: vec2f, first: bool) -> f32 {
  let c = textureSampleLevel(src, samp, uv, 0.0);
  if (first) {
    return smear_ink(c.rgb, params.threshold, params.softness, params.invert);
  }
  return c.g;
}

@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let first = params.tone_axis.x > 0.5;
  // Blur radius follows the stroke length, so strokes read the shape at their own scale.
  let radius = max(params.stroke_length * 0.6, 0.004);
  let step = vec2f(params.tone_axis.x * params.resolution.y / params.resolution.x, params.tone_axis.y) * radius / f32(TAPS);
  let sigma = f32(TAPS) * 0.5;
  var acc = 0.0;
  var wsum = 0.0;
  for (var i = -TAPS; i <= TAPS; i++) {
    let x = f32(i);
    let w = exp(-(x * x) / (2.0 * sigma * sigma));
    acc += tap(uv + step * x, first) * w;
    wsum += w;
  }
  let c = textureSampleLevel(src, samp, uv, 0.0);
  var mask = c.r;
  if (first) {
    mask = smear_ink(c.rgb, params.threshold, params.softness, params.invert);
  }
  return vec4f(mask, acc / wsum, 0.0, mask);
}
