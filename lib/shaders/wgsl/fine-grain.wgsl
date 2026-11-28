// Fine grain: a soft ~1px film tooth. Triangular noise keeps it from reading as specks, it sits
// mostly in the midtones, and above 1px it is interpolated rather than blocky.

import { smear_grain, smear_luma, smear_noise } from "./smear-common.wgsl";

struct Params {
  resolution: vec2f,
  time: f32,
  amount: f32,
  size: f32,
  chroma: f32,
  midtones: f32,
  animated: u32,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;

fn grain_at(px: vec2f, seed: u32) -> f32 {
  let size = max(params.size, 1.0);
  if (size <= 1.001) {
    return smear_grain(px, seed);
  }
  let o = vec2f(f32(seed % 1024u) * 17.3, f32(seed % 1024u) * 9.1);
  let q = px / size + o;
  return (smear_noise(q) + smear_noise(q * 1.7 + 31.0) - 1.0) * 1.6;
}

@fragment fn fs_main(@location(0) uv: vec2f, @builtin(position) frag: vec4f) -> @location(0) vec4f {
  let c = textureSampleLevel(src, samp, uv, 0.0);
  var seed = 0u;
  if (params.animated == 1u) {
    seed = u32(floor(params.time * 24.0));
  }
  let px = frag.xy;
  let l = smear_luma(c.rgb);
  let weight = mix(1.0, 0.35 + 2.6 * l * (1.0 - l), params.midtones);
  let mono = grain_at(px, seed);
  let chroma = vec3f(grain_at(px, seed + 11u), grain_at(px, seed + 23u), grain_at(px, seed + 37u));
  let n = vec3f(mono) * (1.0 - params.chroma) + chroma * params.chroma;
  return vec4f(clamp(c.rgb + n * params.amount * weight, vec3f(0.0), vec3f(1.0)), c.a);
}
