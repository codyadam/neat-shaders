// Smear, progressive blur passes: a true variable-radius Gaussian defocus (not directional), one
// separable axis per pass. The radius follows a focus ramp that runs from 0 (crisp) to 1 (full
// blur), like an iOS-style progressive blur mask:
//   Subject:    the front-to-back field of the subject (carried in A), so the head stays in focus and
//               focus falls off down the body and the trail.
//   Horizontal: a fixed screen-space gradient along the smear direction.
//   Diagonal:   the same gradient turned 35 degrees.
// The ramp curve shapes how focus falls off (linear, ease-in, late). Each pixel blurs with its own
// radius; because the ramp is smooth, two separable passes read as one continuous gradient of focus.
// The pair runs either on the traced fields before the color map (`focus_slot` 1) or on the colored
// image after it (`focus_slot` 0); the inactive pair passes its input through.
// src = previous pass; A carries the subject ramp. Half-float output, A kept as the (blurred) ramp.

import { smear_dir } from "./smear-common.wgsl";

struct Params {
  resolution: vec2f,
  time: f32,
  focus_axis: vec2f,
  focus_slot: i32,
  focus_stage: i32,
  focus_amount: f32,
  focus_ramp: i32,
  focus_curve: i32,
  focus_start: f32,
  focus_end: f32,
  angle: f32,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;

const TAPS: i32 = 24;

fn ramp(uv: vec2f, subject: f32) -> f32 {
  let aspect = params.resolution.x / params.resolution.y;
  var t = clamp(subject, 0.0, 1.0);
  if (params.focus_ramp != 0) {
    var a = params.angle;
    if (params.focus_ramp == 2) {
      a -= 35.0;
    }
    let p = vec2f((uv.x - 0.5) * aspect, uv.y - 0.5);
    let s = dot(p, smear_dir(a));
    t = clamp((s - params.focus_start) / max(params.focus_end - params.focus_start, 1e-3), 0.0, 1.0);
  }
  switch params.focus_curve {
    case 1: {
      return t * t;
    }
    case 2: {
      return smoothstep(0.45, 1.0, t);
    }
    default: {
      return t * t * (3.0 - 2.0 * t);
    }
  }
}

@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let c = textureSampleLevel(src, samp, uv, 0.0);
  if (params.focus_stage != params.focus_slot || params.focus_amount <= 0.0) {
    return c;
  }
  let radius = params.focus_amount * ramp(uv, c.a);
  if (radius * params.resolution.y < 0.5) {
    return c;
  }
  let axis = vec2f(params.focus_axis.x * params.resolution.y / params.resolution.x, params.focus_axis.y);
  let step = axis * radius / f32(TAPS);
  let sigma = f32(TAPS) * 0.45;
  var acc = vec4f(0.0);
  var wsum = 0.0;
  for (var i = -TAPS; i <= TAPS; i++) {
    let x = f32(i);
    let w = exp(-(x * x) / (2.0 * sigma * sigma));
    acc += textureSampleLevel(src, samp, clamp(uv + step * x, vec2f(0.0), vec2f(1.0)), 0.0) * w;
    wsum += w;
  }
  return acc / wsum;
}
