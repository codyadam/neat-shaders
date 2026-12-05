// Motion trail: semi-Lagrangian advection of the four dye species, each along its own velocity
// (trail direction × species speed + growing upward lift + curl noise), scaled per channel by
// `scale` (the chromatic emit offset, or 1 for an advection step). Matches cv2.remap INTER_LINEAR
// with a zero border: coordinates snap to 1/32 px.

struct Params {
  resolution: vec2f,
  time: f32,
  L: f32,
  dir: vec2f,
  pmax: f32,
  y0: f32,
  y1: f32,
  step: f32,
  lift: f32,
  curl_amp: f32,
  scale: vec4f,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var curl: texture_2d<f32>;

const SPEED = vec4f(1.00, 0.90, 1.22, 1.32);
const LIFT = vec4f(1.00, 1.80, 0.55, 0.70);
const CURL_BLOCK = 4.0;

fn ss(a: f32, b: f32, x: f32) -> f32 {
  let t = clamp((x - a) / (b - a + 1e-9), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

/** Curl velocity at a full-resolution pixel, from the coarse grid (cell i centred on 4i + 1.5). */
fn curl_at(x: f32, y: f32) -> vec2f {
  let dims = vec2i(textureDimensions(curl));
  let c = clamp(vec2f((x - 1.5) / CURL_BLOCK, (y - 1.5) / CURL_BLOCK), vec2f(0.0), vec2f(dims - 1));
  let i0 = vec2i(floor(c));
  let i1 = min(i0 + 1, dims - 1);
  let f = c - vec2f(i0);
  let a = mix(textureLoad(curl, i0, 0).xy, textureLoad(curl, vec2i(i1.x, i0.y), 0).xy, f.x);
  let b = mix(textureLoad(curl, vec2i(i0.x, i1.y), 0).xy, textureLoad(curl, i1, 0).xy, f.x);
  return mix(a, b, f.y);
}

fn tap(q: vec2i, dims: vec2i) -> vec4f {
  if (q.x < 0 || q.y < 0 || q.x >= dims.x || q.y >= dims.y) { return vec4f(0.0); }
  return textureLoad(src, q, 0);
}

fn remap(sx: f32, sy: f32, dims: vec2i) -> vec4f {
  let X = i32(round(sx * 32.0));
  let Y = i32(round(sy * 32.0));
  let q = vec2i(X >> 5u, Y >> 5u);
  let fx = f32(X & 31) / 32.0;
  let fy = f32(Y & 31) / 32.0;
  return tap(q, dims) * ((1.0 - fx) * (1.0 - fy))
    + tap(q + vec2i(1, 0), dims) * (fx * (1.0 - fy))
    + tap(q + vec2i(0, 1), dims) * ((1.0 - fx) * fy)
    + tap(q + vec2i(1, 1), dims) * (fx * fy);
}

@fragment fn fs_main(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let p = vec2i(pos.xy);
  let dims = vec2i(textureDimensions(src));
  let x = f32(p.x);
  let y = f32(p.y);
  let L = params.L;
  let P = x * params.dir.x + y * params.dir.y;
  let ynorm = (y - params.y0) / max(params.y1 - params.y0, 1.0);
  let behind = clamp((params.pmax - P) / L, 0.0, 1.5);
  let lift_prof = pow(clamp(1.0 - ynorm, 0.0, 1.0), 1.5) * ss(0.0, 0.6, behind + 0.15);
  let cv = curl_at(x, y) * (params.curl_amp * params.step);
  let trail = -params.dir;

  var out = vec4f(0.0);
  for (var c = 0; c < 4; c++) {
    let k = params.scale[c];
    if (k == 0.0) {
      out[c] = textureLoad(src, p, 0)[c];
      continue;
    }
    let sp = params.step * SPEED[c];
    let vx = trail.x * sp + cv.x;
    let vy = trail.y * sp - params.lift * sp * LIFT[c] * lift_prof + cv.y;
    out[c] = remap(x - vx * k, y - vy * k, dims)[c];
  }
  return out;
}
