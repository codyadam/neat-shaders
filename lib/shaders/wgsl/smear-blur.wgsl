// Smear, blur passes: separable Gaussian blur of the smearable ink, keeping the unblurred ink too.
// Pass `blur_axis` (1,0) reads the source pass; (0,1) reads the first blur pass.
// Out: R = smearable ink (unblurred), G = blurred ink (soft tails), B = 0, A = 0.

struct Params {
  resolution: vec2f,
  time: f32,
  blur_axis: vec2f,
  tail_blur: f32,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;

const TAPS: i32 = 24;

@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let first = params.blur_axis.x > 0.5;
  let axis = vec2f(params.blur_axis.x * params.resolution.y / params.resolution.x, params.blur_axis.y);
  let step = axis * max(params.tail_blur, 0.001) / f32(TAPS);
  let sigma = f32(TAPS) * 0.5;
  var acc = 0.0;
  var wsum = 0.0;
  for (var i = -TAPS; i <= TAPS; i++) {
    let x = f32(i);
    let w = exp(-(x * x) / (2.0 * sigma * sigma));
    let c = textureSampleLevel(src, samp, uv + step * x, 0.0);
    acc += select(c.g, c.r, first) * w;
    wsum += w;
  }
  return vec4f(textureSampleLevel(src, samp, uv, 0.0).r, acc / wsum, 0.0, 0.0);
}
