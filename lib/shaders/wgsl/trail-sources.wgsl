// Motion trail: dye emitted per species (core, cyan, orange, pink) from the silhouette.
// `fields` = (msoft, ...); `zones` = blurred (sharp, warm, cyan, thick).

struct Params {
  resolution: vec2f,
  time: f32,
  L: f32,
  dir: vec2f,
  pmax: f32,
  emit_base: f32,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var fields: texture_2d<f32>;
@group(0) @binding(2) var zones: texture_2d<f32>;

fn ss(a: f32, b: f32, x: f32) -> f32 {
  let t = clamp((x - a) / (b - a + 1e-9), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

@fragment fn fs_main(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let p = vec2i(pos.xy);
  let msoft = textureLoad(fields, p, 0).r;
  let z = textureLoad(zones, p, 0);
  let sharp = z.r;
  let warm = z.g;
  let cyan = z.b;
  let thick = z.a;
  let lead = 1.0 + (f32(p.x) * params.dir.x + f32(p.y) * params.dir.y - params.pmax) / params.L;

  let eb = params.emit_base;
  let emit = msoft * (eb + (1.0 - eb) * (1.0 - sharp)) * (0.6 + 0.4 * sqrt(max(thick, 0.0)));
  let pinkness = ss(0.55, 0.1, lead);
  return vec4f(
    emit * clamp(1.0 - 0.55 * warm - 0.5 * cyan, 0.2, 1.0),
    emit * cyan * 1.8,
    emit * warm * (1.0 - pinkness) * 2.2,
    emit * warm * pinkness * 2.0,
  );
}
