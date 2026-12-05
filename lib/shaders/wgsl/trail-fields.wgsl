// Motion trail: per-pixel fields from the blurred silhouette (`fields` = msoft, thick, mb, Md).
// Out: (sharp zone, warm underside, cyan top fringe, normalised thickness), each before its blur.

struct Params {
  resolution: vec2f,
  time: f32,
  L: f32,
  dir: vec2f,
  pmax: f32,
  y0: f32,
  y1: f32,
  thick_max: f32,
  sharp_lo: f32,
  sharp_hi: f32,
  thick_gain: f32,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var fields: texture_2d<f32>;

/** trail.smoothstep: also valid for a > b (falling edge). */
fn ss(a: f32, b: f32, x: f32) -> f32 {
  let t = clamp((x - a) / (b - a + 1e-9), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

fn reflect101(i: i32, n: i32) -> i32 {
  if (n == 1) { return 0; }
  var j = i;
  loop {
    if (j < 0) { j = -j; } else if (j >= n) { j = 2 * n - 2 - j; } else { break; }
  }
  return j;
}

fn mb(x: i32, y: i32, dims: vec2i) -> f32 {
  return textureLoad(fields, vec2i(reflect101(x, dims.x), reflect101(y, dims.y)), 0).b;
}

@fragment fn fs_main(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let p = vec2i(pos.xy);
  let dims = vec2i(textureDimensions(fields));
  let f = textureLoad(fields, p, 0);
  let x = f32(p.x);
  let y = f32(p.y);
  let L = params.L;

  let thick = clamp(f.g / max(params.thick_max, 1e-6), 0.0, 1.0);
  let lead = 1.0 + (x * params.dir.x + y * params.dir.y - params.pmax) / L;
  let sharp = ss(params.sharp_lo, params.sharp_hi, lead + params.thick_gain * thick * thick);

  // cv2.Sobel(mb, dy=1, ksize=3), normalised so a blurred straight edge peaks at 1.
  var gyy = 0.0;
  for (var dx = -1; dx <= 1; dx++) {
    let wx = select(1.0, 2.0, dx == 0);
    gyy += wx * (mb(p.x + dx, p.y + 1, dims) - mb(p.x + dx, p.y - 1, dims));
  }
  gyy = gyy / 8.0 * (0.035 * L * 2.5066);
  let under = clamp(-gyy * 1.4, 0.0, 1.0);
  let top = clamp(gyy * 1.4, 0.0, 1.0);
  let ynorm = (y - params.y0) / max(params.y1 - params.y0, 1.0);
  let low = ss(0.45, 0.95, ynorm);
  let behind = ss(0.95, 0.35, lead);
  let warm = clamp(under + 0.15 * low * behind, 0.0, 1.0);
  let cyan = clamp(top * 1.2, 0.0, 1.0);
  return vec4f(sharp, warm, cyan, thick);
}
