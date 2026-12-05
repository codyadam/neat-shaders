// Motion trail: one axis of cv2.GaussianBlur with an independent sigma per channel (kernel size
// round(8 sigma + 1) | 1, reflect-101 borders, channels with sigma <= 0.3 pass through).
// `accumulate` = 1 writes `base + decay * blur` instead (the advection step's dye update).

struct Params {
  resolution: vec2f,
  time: f32,
  accumulate: f32,
  axis: vec2f,
  decay: f32,
  sigma: vec4f,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var base: texture_2d<f32>;

fn reflect101(i: i32, n: i32) -> i32 {
  if (n == 1) { return 0; }
  var j = i;
  loop {
    if (j < 0) { j = -j; } else if (j >= n) { j = 2 * n - 2 - j; } else { break; }
  }
  return j;
}

@fragment fn fs_main(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let p = vec2i(pos.xy);
  let dims = vec2i(textureDimensions(src));
  let horizontal = params.axis.x > 0.5;
  let s = params.sigma;
  let on = s > vec4f(0.3);
  let r = select(vec4i(0), (vec4i(round(s * 8.0 + 1.0)) | vec4i(1)) / vec4i(2), on);
  let k = select(vec4f(0.0), -0.5 / max(s * s, vec4f(1e-6)), on);
  let rmax = max(max(r.x, r.y), max(r.z, r.w));

  var acc = vec4f(0.0);
  var wsum = vec4f(0.0);
  for (var i = -rmax; i <= rmax; i++) {
    let fi = f32(i);
    let w = select(vec4f(0.0), exp(k * fi * fi), vec4i(abs(i)) <= r);
    var q = p;
    if (horizontal) { q.x = reflect101(p.x + i, dims.x); } else { q.y = reflect101(p.y + i, dims.y); }
    acc += w * textureLoad(src, q, 0);
    wsum += w;
  }
  var out = acc / wsum;
  if (params.accumulate > 0.5) {
    out = textureLoad(base, p, 0) + params.decay * out;
  }
  return out;
}
