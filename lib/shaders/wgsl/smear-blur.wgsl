// Smear, blur passes: separable Gaussian blurs at two radii in one pass. The ink gets the
// depth-of-field radius (`dof_blur`); the rear field gets a wide radius so it spreads smoothly into
// gaps between legs and around the silhouette, then is normalised by presence on the second pass.
// Pass `blur_axis` (1,0) reads the source pass; (0,1) reads the first blur pass. Half-float output.
// Out, first pass:  R = blurred ink, G = blurred rear × presence, B = blurred presence.
// Out, second pass: R = blurred ink, G = rear (0 front, 1 back and behind), B = A = 0.

struct Params {
  resolution: vec2f,
  time: f32,
  blur_axis: vec2f,
  dof_blur: f32,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;

const TAPS: i32 = 24;
const FIELD_RADIUS: f32 = 0.12;

fn gauss(x: f32) -> f32 {
  let sigma = f32(TAPS) * 0.5;
  return exp(-(x * x) / (2.0 * sigma * sigma));
}

@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let first = params.blur_axis.x > 0.5;
  let axis = vec2f(params.blur_axis.x * params.resolution.y / params.resolution.x, params.blur_axis.y);
  let step_ink = axis * max(params.dof_blur, 0.001) / f32(TAPS);
  let step_field = axis * FIELD_RADIUS / f32(TAPS);
  var ink = 0.0;
  var field = vec2f(0.0);
  var wsum = 0.0;
  for (var i = -TAPS; i <= TAPS; i++) {
    let x = f32(i);
    let w = gauss(x);
    ink += textureSampleLevel(src, samp, uv + step_ink * x, 0.0).r * w;
    field += textureSampleLevel(src, samp, uv + step_field * x, 0.0).gb * w;
    wsum += w;
  }
  ink /= wsum;
  field /= wsum;
  if (first) {
    return vec4f(ink, field, 0.0);
  }
  return vec4f(ink, field.x / max(field.y, 0.04), 0.0, 0.0);
}
