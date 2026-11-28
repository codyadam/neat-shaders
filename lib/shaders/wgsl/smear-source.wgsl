// Smear, source pass: which parts of the subject feed the smear. The leading part of the
// silhouette (the head of a walker, the face of a cat) stays sharp; ink only becomes smearable
// once enough subject lies ahead of it along the direction of motion.
// src = layer input.
// Out: R = smearable ink, GBA = 0.

import { smear_dir, smear_ink } from "./smear-common.wgsl";

struct Params {
  resolution: vec2f,
  time: f32,
  threshold: f32,
  softness: f32,
  invert: u32,
  angle: f32,
  front_keep: f32,
  front_softness: f32,
  front_band: f32,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;

const TAPS: i32 = 24;

fn ink_at(uv: vec2f) -> f32 {
  if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0))) {
    return 0.0;
  }
  return smear_ink(textureSampleLevel(src, samp, uv, 0.0).rgb, params.threshold, params.softness, params.invert);
}

@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let aspect = params.resolution.x / params.resolution.y;
  let dir = smear_dir(params.angle);
  let ink = ink_at(uv);
  var smearable = ink;
  if (params.front_keep > 0.0 && ink > 0.0) {
    // Subject depth ahead of this pixel, toward the leading edge (against the smear).
    let reach = (params.front_keep + params.front_softness) * 1.5 + 0.01;
    let step = vec2f(-dir.x / aspect, -dir.y) * reach / f32(TAPS);
    // Looking ahead through a band rather than a line lets legs and wisps count the body beside them.
    let band = vec2f(dir.y / aspect, -dir.x) * params.front_band;
    var depth = 0.0;
    for (var i = 1; i <= TAPS; i++) {
      let o = uv + step * f32(i);
      depth += max(ink_at(o), max(ink_at(o + band), ink_at(o - band)));
    }
    depth *= reach / f32(TAPS);
    let soft = max(params.front_softness, 1e-3);
    smearable = ink * smoothstep(params.front_keep - soft, params.front_keep + soft, depth);
  }
  return vec4f(smearable, 0.0, 0.0, 0.0);
}
