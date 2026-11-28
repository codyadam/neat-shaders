// Smear, finish pass: fine grain and a triangular dither of one 8-bit step on top of everything,
// so the grain stays crisp over the progressive blur and smooth gradients never quantize into bands.
// src = progressive blur pass (RGB color). Writes the layer's 8-bit output.

import { smear_grain, smear_hash, smear_luma } from "./smear-common.wgsl";

struct Params {
  resolution: vec2f,
  time: f32,
  grain_amount: f32,
  grain_chroma: f32,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;

@fragment fn fs_main(@location(0) uv: vec2f, @builtin(position) frag: vec4f) -> @location(0) vec4f {
  var color = textureSampleLevel(src, samp, uv, 0.0).rgb;
  let px = frag.xy;
  if (params.grain_amount > 0.0) {
    let l = smear_luma(color);
    let weight = 0.4 + 2.4 * l * (1.0 - l);
    let mono = smear_grain(px, 0u);
    let chroma = vec3f(smear_grain(px, 11u), smear_grain(px, 23u), smear_grain(px, 37u));
    color += (vec3f(mono) * (1.0 - params.grain_chroma) + chroma * params.grain_chroma) * params.grain_amount * weight;
  }
  let pu = vec2u(vec2i(floor(px)) + vec2i(65536));
  let d = smear_hash(pu + vec2u(0u, 911u)) + smear_hash(pu + vec2u(0u, 577u)) - 1.0;
  return vec4f(clamp(color + vec3f(d / 255.0), vec3f(0.0), vec3f(1.0)), 1.0);
}
