import type { GraphPrepareContext, GraphPrepared, ParamValue, ShaderDefinition, UniformValues } from "../registry";
import trailBlurSource from "../wgsl/trail-blur.wgsl";
import trailCompositeSource from "../wgsl/trail-composite.wgsl";
import trailFieldsSource from "../wgsl/trail-fields.wgsl";
import trailSourcesSource from "../wgsl/trail-sources.wgsl";
import trailWarpSource from "../wgsl/trail-warp.wgsl";
import type { TrailAnalysis, TrailDirection } from "./analysis";
import type { TrailWorkerRequest, TrailWorkerResponse } from "./analysis.worker";
import { TRAIL_PALETTE_OPTIONS, trailPaletteUniforms } from "./palettes";

// trail.DEFAULTS that are not exposed as params.
const SHARP_LO = 0.72;
const SHARP_HI = 0.9;
const THICK_GAIN = 0.75;
const STEPS = 3;
const DIFFUSE_FRAC = 0.006;
const EMIT_BASE = 0.55;
const OFFSET = [0, 0.3, 0.75, 0.9];
const SPREAD = [1.0, 1.5, 2.2, 2.4];

const DIRECTIONS: TrailDirection[] = ["auto", "left", "right"];

type Media = CanvasImageSource & { width: number; height: number };

function pixels(media: Media, width: number, height: number): Uint8ClampedArray {
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("2D canvas unavailable for motion-trail analysis.");
  ctx.drawImage(media, 0, 0, width, height);
  return ctx.getImageData(0, 0, width, height).data;
}

let worker: Worker | null = null;
let nextRequest = 0;
const pending = new Map<number, { resolve: (r: TrailAnalysis) => void; reject: (e: Error) => void }>();

function runAnalysis(request: Omit<TrailWorkerRequest, "id">): Promise<TrailAnalysis> {
  if (!worker) {
    worker = new Worker(new URL("./analysis.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (event: MessageEvent<TrailWorkerResponse>) => {
      const job = pending.get(event.data.id);
      if (!job) return;
      pending.delete(event.data.id);
      if ("error" in event.data) job.reject(new Error(event.data.error));
      else job.resolve(event.data.result);
    };
  }
  const id = ++nextRequest;
  const { input } = request;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker!.postMessage({ id, input } satisfies TrailWorkerRequest, [input.photo.buffer, input.depth.buffer]);
  });
}

function passthrough(): GraphPrepared {
  return { passthrough: true, workSize: [1, 1], textures: {}, uniforms: {} };
}

async function prepareTrail(ctx: GraphPrepareContext): Promise<GraphPrepared> {
  const depthId = typeof ctx.params.depth === "string" ? ctx.params.depth : "";
  const depth = depthId ? ctx.assetMedia(depthId) : null;
  if (!depth) return passthrough();
  const [W, H] = ctx.size;
  const a = await runAnalysis({
    input: {
      photo: pixels(ctx.frameMedia, W, H),
      width: W,
      height: H,
      depth: pixels(depth, depth.width, depth.height),
      depthWidth: depth.width,
      depthHeight: depth.height,
      direction: DIRECTIONS[Number(ctx.params.direction)] ?? "auto",
    },
  });
  if (a.passthrough) return passthrough();
  return {
    passthrough: false,
    workSize: a.work,
    textures: {
      silhouette: { width: a.work[0], height: a.work[1], format: "rgba32float", data: a.fields },
      curl: { width: a.curlSize[0], height: a.curlSize[1], format: "rgba32float", data: a.curl },
      bg: { width: a.bgSize[0], height: a.bgSize[1], format: "rgba32float", data: a.bg },
      grain: { width: a.output[0], height: a.output[1], format: "r32float", data: a.grain },
    },
    uniforms: { L: a.L, pmax: a.pmax, y0: a.y0, y1: a.y1, dir: a.dir, thick_max: a.thickMax },
  };
}

const L = (prepared: GraphPrepared) => Number(prepared.uniforms.L);

const blurH = (src: string, out: string, sigma: (p: GraphPrepared) => number[]) => ({
  source: trailBlurSource,
  out,
  inputs: { src, base: src },
  constants: (p: GraphPrepared): UniformValues => ({ axis: [1, 0], sigma: sigma(p), accumulate: 0 }),
});

const blurV = (src: string, out: string, sigma: (p: GraphPrepared) => number[], base?: string) => ({
  source: trailBlurSource,
  out,
  inputs: { src, base: base ?? src },
  constants: (p: GraphPrepared): UniformValues => ({ axis: [0, 1], sigma: sigma(p), accumulate: base ? 1 : 0 }),
});

const warp = (src: string, out: string, scale: number[]) => ({
  source: trailWarpSource,
  out,
  inputs: { src, curl: "curl" },
  constants: (p: GraphPrepared, params: Record<string, ParamValue>): UniformValues => ({
    step: Number(params.step_frac) * L(p),
    scale,
  }),
});

const sigmaFields = (p: GraphPrepared) => [1.0, 0.04 * L(p), 0.035 * L(p), 1.5];
const sigmaZones = (p: GraphPrepared) => [0.05 * L(p), 0.02 * L(p), 0.02 * L(p), 0];
const uniform = (k: number) => (p: GraphPrepared) => [k * L(p), k * L(p), k * L(p), k * L(p)];
const sigmaStep = (i: number) => (p: GraphPrepared) => SPREAD.map((s) => DIFFUSE_FRAC * L(p) * s * (1 + 0.8 * i));

function advection() {
  const passes = [];
  for (let i = 0; i < STEPS; i++) {
    passes.push(warp(i === 0 ? "S0" : "D", "t0", [1, 1, 1, 1]));
    passes.push(blurH("t0", "t1", sigmaStep(i)));
    passes.push(blurV("t1", "D", sigmaStep(i), "S0"));
  }
  return passes;
}

export const MOTION_TRAIL_SHADER: ShaderDefinition = {
  id: "motion-trail",
  name: "Motion trail",
  group: "Atmosphere",
  description:
    "Chromatic ghost trail behind the subject, cut out from a depth map: palette-coloured dye advected backward with lift and curl noise.",
  graph: {
    targets: ["t0", "t1", "A", "B", "S0", "D"],
    prepareKey: (params, size) => `${String(params.depth)}|${String(params.direction)}|${size[0]}x${size[1]}`,
    prepare: prepareTrail,
    passes: [
      blurH("silhouette", "t0", sigmaFields),
      blurV("t0", "A", sigmaFields),
      {
        source: trailFieldsSource,
        out: "t0",
        inputs: { fields: "A" },
        constants: { sharp_lo: SHARP_LO, sharp_hi: SHARP_HI, thick_gain: THICK_GAIN },
      },
      blurH("t0", "t1", sigmaZones),
      blurV("t1", "B", sigmaZones),
      { source: trailSourcesSource, out: "t0", inputs: { fields: "A", zones: "B" }, constants: { emit_base: EMIT_BASE } },
      warp("t0", "t1", OFFSET),
      blurH("t1", "t0", uniform(0.012)),
      blurV("t0", "S0", uniform(0.012)),
      ...advection(),
      blurH("D", "t0", uniform(0.006)),
      blurV("t0", "t1", uniform(0.006)),
      {
        source: trailCompositeSource,
        out: "out",
        inputs: { src: "input", dens: "t1", fields: "A", zones: "B", bg: "bg", grain_tex: "grain" },
        constants: (_p, params) => trailPaletteUniforms(Number(params.palette)),
      },
    ],
  },
  params: [
    {
      type: "select",
      key: "palette",
      label: "Palette",
      options: TRAIL_PALETTE_OPTIONS,
      default: 0,
    },
    {
      type: "asset",
      key: "depth",
      label: "Depth map",
      default: "",
      match: /depth/i,
      description: "Grayscale depth for the frame's media (near = bright). Cuts out the subject.",
    },
    {
      type: "select",
      key: "direction",
      label: "Motion",
      options: [
        { value: 0, label: "Auto" },
        { value: 1, label: "Moving left" },
        { value: 2, label: "Moving right" },
      ],
      default: 0,
      description: "Direction the subject travels; the trail streams the other way.",
    },
    {
      type: "float",
      key: "density",
      label: "Density",
      min: 0,
      max: 4,
      step: 0.01,
      default: 1.8,
      description: "Overall dye density.",
    },
    {
      type: "float",
      key: "step_frac",
      label: "Trail length",
      min: 0,
      max: 0.25,
      step: 0.001,
      default: 0.085,
      description: "Displacement per advection step, as a fraction of the subject's size.",
    },
    {
      type: "float",
      key: "decay",
      label: "Persistence",
      min: 0,
      max: 0.95,
      step: 0.01,
      default: 0.5,
      description: "Dye kept per step; higher leaves longer, denser ghosts.",
    },
    {
      type: "float",
      key: "lift",
      label: "Lift",
      min: 0,
      max: 1.5,
      step: 0.01,
      default: 0.35,
      description: "Upward drift relative to trail speed at full distance.",
    },
    {
      type: "float",
      key: "curl_amp",
      label: "Turbulence",
      min: 0,
      max: 1.5,
      step: 0.01,
      default: 0.35,
      description: "Curl-noise velocity relative to the step.",
    },
    {
      type: "float",
      key: "grain",
      label: "Grain",
      min: 0,
      max: 0.5,
      step: 0.01,
      default: 0.1,
      description: "Soft grain at mid-alpha trail edges.",
    },
  ],
};
