// Motion trail: final composite at output resolution. Work-resolution fields are upsampled like
// cv2.resize INTER_LINEAR, the inpainted background like INTER_CUBIC. Dye colour is a
// density-weighted mix of each species' palette ramp, laid over with alpha from total density,
// faded at the leading edge and grained at mid-alpha edges; the sharp subject goes on top.

struct Params {
  resolution: vec2f,
  time: f32,
  L: f32,
  dir: vec2f,
  pmax: f32,
  density: f32,
  grain: f32,
  ramp_n: vec4f,
  tint: vec4f,
  ramp0: vec4f,
  ramp1: vec4f,
  ramp2: vec4f,
  ramp3: vec4f,
  ramp4: vec4f,
  ramp5: vec4f,
  ramp6: vec4f,
  ramp7: vec4f,
  ramp8: vec4f,
  ramp9: vec4f,
  ramp10: vec4f,
  ramp11: vec4f,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;
@group(0) @binding(3) var dens: texture_2d<f32>;
@group(0) @binding(4) var fields: texture_2d<f32>;
@group(0) @binding(5) var zones: texture_2d<f32>;
@group(0) @binding(6) var bg: texture_2d<f32>;
@group(0) @binding(7) var grain_tex: texture_2d<f32>;

const OPACITY = vec4f(1.35, 0.7, 0.8, 0.8);

fn ss(a: f32, b: f32, x: f32) -> f32 {
  let t = clamp((x - a) / (b - a + 1e-9), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

fn ramp_stop(i: i32) -> vec4f {
  switch i {
    case 0: { return params.ramp0; }
    case 1: { return params.ramp1; }
    case 2: { return params.ramp2; }
    case 3: { return params.ramp3; }
    case 4: { return params.ramp4; }
    case 5: { return params.ramp5; }
    case 6: { return params.ramp6; }
    case 7: { return params.ramp7; }
    case 8: { return params.ramp8; }
    case 9: { return params.ramp9; }
    case 10: { return params.ramp10; }
    default: { return params.ramp11; }
  }
}

/** trail.ramp_color: first stop, eased (smoothstep) to each later stop by density. */
fn ramp_color(species: i32, d: f32) -> vec3f {
  let n = i32(params.ramp_n[species]);
  var prev = ramp_stop(species * 3);
  var c = prev.rgb;
  for (var i = 1; i < n; i++) {
    let next = ramp_stop(species * 3 + i);
    c += (next.rgb - prev.rgb) * ss(prev.w, next.w, d);
    prev = next;
  }
  return c;
}

struct Axis {
  i0: i32,
  i1: i32,
  f: f32,
}

/** cv2 INTER_LINEAR source taps for destination index `d` (float images). */
fn linear_axis(d: f32, ssize: i32, dsize: f32) -> Axis {
  var fx = (d + 0.5) * (f32(ssize) / dsize) - 0.5;
  var sx = i32(floor(fx));
  fx -= f32(sx);
  if (sx < 0) { fx = 0.0; sx = 0; }
  if (sx >= ssize - 1) { fx = 0.0; sx = ssize - 1; }
  return Axis(sx, min(sx + 1, ssize - 1), fx);
}

fn up_linear(tex: texture_2d<f32>, X: f32, Y: f32) -> vec4f {
  let dims = vec2i(textureDimensions(tex));
  let ax = linear_axis(X, dims.x, params.resolution.x);
  let ay = linear_axis(Y, dims.y, params.resolution.y);
  let a = mix(textureLoad(tex, vec2i(ax.i0, ay.i0), 0), textureLoad(tex, vec2i(ax.i1, ay.i0), 0), ax.f);
  let b = mix(textureLoad(tex, vec2i(ax.i0, ay.i1), 0), textureLoad(tex, vec2i(ax.i1, ay.i1), 0), ax.f);
  return mix(a, b, ay.f);
}

/** The leading-edge fade, evaluated at work pixels and then upsampled like the other fields. */
fn up_fade(X: f32, Y: f32) -> f32 {
  let dims = vec2i(textureDimensions(dens));
  let ax = linear_axis(X, dims.x, params.resolution.x);
  let ay = linear_axis(Y, dims.y, params.resolution.y);
  let d = params.dir;
  let x0 = f32(ax.i0) * d.x;
  let x1 = f32(ax.i1) * d.x;
  let y0 = f32(ay.i0) * d.y;
  let y1 = f32(ay.i1) * d.y;
  let k = 1.0 / params.L;
  let base = 1.0 - params.pmax * k;
  let a = mix(ss(1.0, 0.86, base + (x0 + y0) * k), ss(1.0, 0.86, base + (x1 + y0) * k), ax.f);
  let b = mix(ss(1.0, 0.86, base + (x0 + y1) * k), ss(1.0, 0.86, base + (x1 + y1) * k), ax.f);
  return mix(a, b, ay.f);
}

fn cubic_coeffs(x: f32) -> vec4f {
  let A = -0.75;
  let c0 = ((A * (x + 1.0) - 5.0 * A) * (x + 1.0) + 8.0 * A) * (x + 1.0) - 4.0 * A;
  let c1 = ((A + 2.0) * x - (A + 3.0)) * x * x + 1.0;
  let c2 = ((A + 2.0) * (1.0 - x) - (A + 3.0)) * (1.0 - x) * (1.0 - x) + 1.0;
  return vec4f(c0, c1, c2, 1.0 - c0 - c1 - c2);
}

fn up_cubic(tex: texture_2d<f32>, X: f32, Y: f32) -> vec4f {
  let dims = vec2i(textureDimensions(tex));
  let fx = (X + 0.5) * (f32(dims.x) / params.resolution.x) - 0.5;
  let fy = (Y + 0.5) * (f32(dims.y) / params.resolution.y) - 0.5;
  let sx = i32(floor(fx));
  let sy = i32(floor(fy));
  let cx = cubic_coeffs(fx - f32(sx));
  let cy = cubic_coeffs(fy - f32(sy));
  var acc = vec4f(0.0);
  for (var j = 0; j < 4; j++) {
    let yy = clamp(sy - 1 + j, 0, dims.y - 1);
    var row = vec4f(0.0);
    for (var i = 0; i < 4; i++) {
      let xx = clamp(sx - 1 + i, 0, dims.x - 1);
      row += textureLoad(tex, vec2i(xx, yy), 0) * cx[i];
    }
    acc += row * cy[j];
  }
  return acc;
}

@fragment fn fs_main(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let X = floor(pos.x);
  let Y = floor(pos.y);
  let src_px = textureSampleLevel(src, samp, pos.xy / params.resolution, 0.0);
  let img = src_px.rgb;

  let D = up_linear(dens, X, Y) * params.density;
  var alpha = 1.0 - exp(-dot(D, OPACITY));
  let wk = D * params.tint;
  var col = vec3f(0.0);
  for (var s = 0; s < 4; s++) {
    col += wk[s] * ramp_color(s, D[s]);
  }
  col /= wk.x + wk.y + wk.z + wk.w + 1e-6;

  alpha *= up_fade(X, Y);
  let edge = pow(max(clamp(4.0 * alpha * (1.0 - alpha), 0.0, 1.0), 1e-12), 1.2);
  let gdims = vec2f(textureDimensions(grain_tex));
  let gp = vec2i(min(floor(vec2f(X, Y) * gdims / params.resolution), gdims - 1.0));
  let n = textureLoad(grain_tex, gp, 0).r;
  alpha = clamp(alpha * (1.0 + params.grain * edge * n), 0.0, 1.0);

  let f = up_linear(fields, X, Y);
  let S = up_linear(zones, X, Y).r;
  let M = f.r;
  let Md = f.a;
  let back = up_cubic(bg, X, Y).rgb;
  let rep = clamp(Md * (1.0 - S), 0.0, 1.0);
  let B = img * (1.0 - rep) + back * rep;
  let A = clamp(M * S, 0.0, 1.0);
  let trail = B * (1.0 - alpha) + col * alpha;
  let out = A * img + (1.0 - A) * trail;
  return vec4f(clamp(out, vec3f(0.0), vec3f(1.0)), src_px.a);
}
