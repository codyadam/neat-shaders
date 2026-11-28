// Smear, source pass: the subject's ink and where each pixel sits along the subject, front to back.
// Looking both ways along the motion, `rear` is the share of the subject that lies ahead of a pixel:
// 0 at the leading edge (a cat's face), 1 at the trailing edge and in the space behind it. The trace
// pass blurs the photo more the further back a pixel sits, so the front stays sharp.
// Looking through a band rather than a line lets legs and wisps follow the body beside them.
// src = layer input. Half-float output.
// Out: R = ink, G = rear × presence, B = presence (how much subject is in reach), A = 0.

import { smear_dir, smear_ink } from "./smear-common.wgsl";

struct Params {
  resolution: vec2f,
  time: f32,
  threshold: f32,
  softness: f32,
  invert: u32,
  angle: f32,
  extent: f32,
  front_band: f32,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;

const TAPS: i32 = 32;

fn ink_at(uv: vec2f) -> f32 {
  if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0))) {
    return 0.0;
  }
  return smear_ink(textureSampleLevel(src, samp, uv, 0.0).rgb, params.threshold, params.softness, params.invert);
}

fn band_ink(uv: vec2f, band: vec2f) -> f32 {
  return max(ink_at(uv), max(ink_at(uv + band), ink_at(uv - band)));
}

@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let aspect = params.resolution.x / params.resolution.y;
  let dir = smear_dir(params.angle);
  let step = vec2f(dir.x / aspect, dir.y) * params.extent / f32(TAPS);
  let band = vec2f(dir.y / aspect, -dir.x) * params.front_band;
  var ahead = 0.0;
  var behind = 0.0;
  for (var i = 1; i <= TAPS; i++) {
    let o = step * f32(i);
    ahead += band_ink(uv - o, band);
    behind += band_ink(uv + o, band);
  }
  let ink = ink_at(uv);
  ahead = (ahead + 0.5 * ink) / f32(TAPS);
  behind = (behind + 0.5 * ink) / f32(TAPS);
  let presence = clamp((ahead + behind) * 6.0, 0.0, 1.0);
  let rear = ahead / max(ahead + behind, 1e-4);
  return vec4f(ink, rear * presence, presence, 0.0);
}
