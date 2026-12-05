"use client";

import {
  clock,
  effect,
  frame,
  frameLoop,
  init,
  sampler,
  surface,
  target,
  type Effect,
  type FrameLoopHandle,
  type Gpu,
  type Surface,
  type Target,
} from "vgpu";
import type { Texture } from "vgpu/core";
import type { Asset, Frame, ShaderLayer } from "@/lib/types";
import { renderCharsetAtlas } from "@/lib/shaders/ascii-atlas";
import { needsMix, visibleLayers } from "@/lib/shaders/layers";
import {
  getPasses,
  getShader,
  isAnimated,
  toUniformValues,
  type ParamValue,
  type ShaderDefinition,
  type ShaderPass,
} from "@/lib/shaders/registry";
import { getMedia, type MediaSource } from "@/lib/gpu/media";
import { GraphLayerRuntime } from "@/lib/gpu/graph-runner";
import blitSource from "@/lib/shaders/wgsl/blit.wgsl";
import mixSource from "@/lib/shaders/wgsl/mix.wgsl";

interface AssetRuntime {
  assetId: string;
  texture: Texture;
  media: MediaSource;
  lastVideoTime: number;
  version: number;
}

type UvWindow = readonly [number, number, number, number];

interface AtlasRuntime {
  key: string;
  texture: Texture;
  cols: number;
  rows: number;
  count: number;
  width: number;
  height: number;
  cellAspect: number;
  digitAdvance: number;
  commaAdvance: number;
}

interface FrameRuntime {
  frameId: string;
  assetId: string;
  shaderKey: string;
  encodeKey: string;
  layerFx: Map<string, Effect[]>;
  /** One mix pass per layer so stacked mixes in the same submit keep their own uniforms. */
  mixFx: Map<string, Effect>;
  /** Layers whose shader is a render graph (CPU analysis + named intermediates). */
  graphs: Map<string, GraphLayerRuntime>;
  /**
   * Preview blit is per-frame: vgpu writes `studio_window` into a single GPUBuffer in place.
   * Sharing one blit across canvases made the last window (and src) win for every present in the
   * same submit — two frames mixed, and panning one off-screen stretched the other.
   */
  blitPreview: Effect;
  blitOffscreen: Effect;
  pingA?: Target;
  pingB?: Target;
  /**
   * Extra pings so a later pass (or mix) can keep sampling `orig` (the layer input)
   * without writing over it. Two-buffer ping-pong aliases dest with `orig` on even
   * passes — Head on display after Tint, and Bloom after any prior layer, cleared
   * the previous result to transparent (checkerboard on the preview canvas).
   */
  pingC?: Target;
  pingD?: Target;
  pingSize: [number, number];
  /** Last stack encode written into ping A–D; reused when only the visible window moves. */
  stackOut?: Target;
  canvas?: HTMLCanvasElement;
  host?: HTMLElement;
  surface?: Surface;
  visible: boolean;
  /** Stack content changed; re-encode into ping targets. */
  dirty: boolean;
  /** On-screen canvas was resized (wiped) and must be presented again. */
  presentDirty: boolean;
  animated: boolean;
  /** Window currently uploaded to the preview blit `studio_window` uniform. */
  window: UvWindow | null;
  /**
   * Visible UV window from React layout (clip / frame screen rect). Preferred over measuring
   * getBoundingClientRect, which can collapse to the overflow clip and squash the whole image into
   * the visible slice.
   */
  layoutWindow: UvWindow | null;
  assetVersion: number;
}

export interface EngineSnapshot {
  assets: Asset[];
  frames: Frame[];
  bypassShaders: boolean;
}

export type EngineErrorListener = (error: Error) => void;

const MAX_PREVIEW_DIM = 4096;
const FULL_WINDOW: UvWindow = [0, 0, 1, 1];

const PREVIEW_VERTEX_STAGE = /* wgsl */ `
struct StudioWindow {
  origin: vec2f,
  size: vec2f,
}
@group(1) @binding(0) var<uniform> studio_window: StudioWindow;

struct StudioVertexOut {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
}

@vertex fn studio_vs(@builtin(vertex_index) vi: u32) -> StudioVertexOut {
  var pos = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  var uv = array<vec2f, 3>(vec2f(0.0, 1.0), vec2f(2.0, 1.0), vec2f(0.0, -1.0));
  var out: StudioVertexOut;
  out.position = vec4f(pos[vi], 0.0, 1.0);
  out.uv = studio_window.origin + uv[vi] * studio_window.size;
  return out;
}
`;

function shaderKeyOf(frame: Frame): string {
  return frame.layers.map((l) => `${l.id}:${l.shaderId}`).join("|");
}

/** GPU inputs only — position, name and lock do not change the stack. */
function encodeKeyOf(frame: Frame): string {
  return `${frame.assetId}:${frame.width}x${frame.height}:` + frame.layers.map((l) =>
    [
      l.id,
      l.shaderId,
      l.visible ? 1 : 0,
      l.opacity,
      l.maskAssetId ?? "",
      l.maskInvert ? 1 : 0,
      l.maskFeather,
      l.maskContrast,
      JSON.stringify(l.params),
    ].join(":"),
  ).join("|");
}

function frameAnimated(frame: Frame): boolean {
  return frame.layers.some((l) => l.visible && isAnimated(getShader(l.shaderId)));
}

function mediaImage(media: MediaSource): CanvasImageSource & { width: number; height: number } {
  if (media.kind === "image") return media.bitmap;
  const video = media.video;
  return Object.assign(video, { width: media.width, height: media.height });
}

function wgslOf(pass: ShaderPass): string {
  return pass.source.wgsl;
}

function hasBinding(wgsl: string, name: string): boolean {
  return new RegExp(`\\bvar ${name}\\s*:`).test(wgsl);
}

function cappedSize(width: number, height: number, maxDim: number): [number, number] {
  const scale = Math.min(1, maxDim / Math.max(width, height, 1));
  return [Math.max(1, Math.floor(width * scale)), Math.max(1, Math.floor(height * scale))];
}

function destroyTarget(t?: Target): void {
  (t as unknown as { destroy?: () => void } | undefined)?.destroy?.();
}

function makePingTargets(gpu: Gpu, size: [number, number], prefix: string): [Target, Target, Target, Target] {
  return [
    target(gpu, { size, format: "rgba8unorm", label: `${prefix}:a` }),
    target(gpu, { size, format: "rgba8unorm", label: `${prefix}:b` }),
    target(gpu, { size, format: "rgba8unorm", label: `${prefix}:c` }),
    target(gpu, { size, format: "rgba8unorm", label: `${prefix}:d` }),
  ];
}

function sameWindow(a: UvWindow | null, b: UvWindow): boolean {
  return a !== null && a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];
}

/** Layout coordinates of the canvas inside its host — not viewport-clipped bounding boxes. */
function windowFromOffsets(canvas: HTMLCanvasElement, host: HTMLElement): UvWindow | null {
  const hw = host.offsetWidth;
  const hh = host.offsetHeight;
  if (hw < 1 || hh < 1) return null;
  return [canvas.offsetLeft / hw, canvas.offsetTop / hh, canvas.offsetWidth / hw, canvas.offsetHeight / hh];
}

export class StudioEngine {
  readonly gpu: Gpu;
  private readonly assets = new Map<string, AssetRuntime>();
  private readonly frames = new Map<string, FrameRuntime>();
  private readonly atlases = new Map<string, AtlasRuntime>();
  private readonly linearSampler: GPUSampler;
  private readonly nearestSampler: GPUSampler;
  private readonly white: Texture;
  /** Final copy for export only; never shared with the preview loop encoder. */
  private exportBlit!: Effect;
  private loop: FrameLoopHandle | null = null;
  private readonly errorListeners = new Set<EngineErrorListener>();
  private readonly maxDim: number;
  private disposed = false;
  private previewPaused = false;
  private bypassShaders = false;
  private readonly time;

  private constructor(gpu: Gpu) {
    this.gpu = gpu;
    this.linearSampler = sampler(gpu, {
      minFilter: "linear",
      magFilter: "linear",
      addressModeU: "clamp-to-edge",
      addressModeV: "clamp-to-edge",
    });
    this.nearestSampler = sampler(gpu, {
      minFilter: "nearest",
      magFilter: "nearest",
      addressModeU: "clamp-to-edge",
      addressModeV: "clamp-to-edge",
    });
    this.maxDim = Math.min(gpu.gpu.limits.maxTextureDimension2D, MAX_PREVIEW_DIM);
    this.white = this.makeSolidTexture([255, 255, 255, 255]);
    this.time = clock(gpu);
    this.exportBlit = this.createBlitEffects("export").blitOffscreen;

    gpu.onError((error) => {
      for (const cb of this.errorListeners) cb(error);
    });
    this.loop = frameLoop(gpu, (f) => {
      if (this.previewPaused) return;
      this.uploadVideoFrames();
      const t = this.time.time;
      for (const rt of this.frames.values()) {
        if (!rt.visible || !rt.surface || !rt.canvas) continue;
        const view = this.fitSurfaceToCanvas(rt);
        if (!view) continue;
        const asset = this.assets.get(rt.assetId);
        if (asset && asset.version !== rt.assetVersion) {
          rt.assetVersion = asset.version;
          rt.dirty = true;
        }
        // Pan/zoom only moves the visible window of an already-encoded stack. Re-blit that
        // window; do not skip the present (that left a stale crop stretched across the canvas).
        const windowChanged = !sameWindow(rt.window, view);
        const needStack = rt.dirty || rt.animated || !rt.stackOut;
        const needPresent = needStack || windowChanged || rt.presentDirty;
        if (!needPresent) continue;
        const frameDoc = this.liveFrame(rt.frameId);
        if (!frameDoc || !asset) continue;
        if (needStack) {
          const size = this.ensurePing(rt, frameDoc.width, frameDoc.height);
          rt.stackOut = this.encodeStack(
            f,
            frameDoc,
            rt,
            [rt.pingA!, rt.pingB!, rt.pingC!, rt.pingD!],
            size,
            this.bypassShaders,
            t,
          );
          rt.dirty = false;
        }
        const out = rt.stackOut;
        if (!out) continue;
        rt.blitPreview.set({
          src: out.color,
          samp: this.linearSampler,
          params: { resolution: rt.pingSize, time: t },
          studio_window: { origin: [view[0], view[1]], size: [view[2], view[3]] },
        });
        f.pass(rt.surface, rt.blitPreview);
        rt.window = view;
        rt.presentDirty = false;
      }
    });
  }

  static async create(): Promise<StudioEngine> {
    const gpu = await init({ powerPreference: "high-performance", label: "shader-studio" });
    return new StudioEngine(gpu);
  }

  setPreviewPaused(paused: boolean): void {
    this.previewPaused = paused;
  }

  onError(cb: EngineErrorListener): () => void {
    this.errorListeners.add(cb);
    return () => this.errorListeners.delete(cb);
  }

  sync(snapshot: EngineSnapshot): void {
    if (this.disposed) return;
    if (this.bypassShaders !== snapshot.bypassShaders) {
      this.bypassShaders = snapshot.bypassShaders;
      for (const rt of this.frames.values()) rt.dirty = true;
    }

    const liveAssets = new Set<string>();
    for (const asset of snapshot.assets) {
      liveAssets.add(asset.id);
      if (!this.assets.has(asset.id)) this.createAssetRuntime(asset);
    }
    for (const [id, rt] of this.assets) {
      if (!liveAssets.has(id)) {
        rt.texture.destroy();
        this.assets.delete(id);
      }
    }

    const liveFrames = new Set<string>();
    for (const f of snapshot.frames) {
      liveFrames.add(f.id);
      const rt = this.frames.get(f.id);
      if (!rt) {
        this.createFrameRuntime(f);
        continue;
      }
      const key = shaderKeyOf(f);
      if (rt.shaderKey !== key) {
        this.rebuildLayerEffects(rt, f);
        rt.shaderKey = key;
        rt.dirty = true;
      }
      if (rt.assetId !== f.assetId) {
        rt.assetId = f.assetId;
        rt.dirty = true;
      }
      const animated = frameAnimated(f);
      if (rt.animated !== animated) {
        rt.animated = animated;
        rt.dirty = true;
      }
      if (rt.visible !== f.visible) {
        rt.visible = f.visible;
        rt.dirty = true;
      }
      const encodeKey = encodeKeyOf(f);
      if (rt.encodeKey !== encodeKey) {
        rt.encodeKey = encodeKey;
        rt.dirty = true;
      }
    }
    for (const [id, rt] of this.frames) {
      if (!liveFrames.has(id)) {
        this.disposeFrameRuntime(rt);
        this.frames.delete(id);
      }
    }

    this.liveFrames = snapshot.frames;
  }

  private liveFrames: Frame[] = [];

  private liveFrame(id: string): Frame | undefined {
    return this.liveFrames.find((f) => f.id === id);
  }

  attachCanvas(frameId: string, canvas: HTMLCanvasElement, host?: HTMLElement): void {
    const rt = this.frames.get(frameId);
    if (!rt || this.disposed) return;
    if (rt.surface) rt.surface.dispose();
    rt.canvas = canvas;
    rt.host = host;
    rt.surface = surface(this.gpu, canvas, {
      autoResize: true,
      dpr: [1, 2],
      alphaMode: "premultiplied",
      label: `frame:${frameId}`,
    });
    rt.window = null;
    rt.presentDirty = true;
    rt.dirty = true;
  }

  /**
   * Visible fraction of the frame the on-screen canvas covers, in host layout space (top-left origin).
   * Call from React layout whenever the clip rect moves so pan/zoom does not squash the image.
   */
  setPreviewWindow(frameId: string, window: UvWindow | null): void {
    const rt = this.frames.get(frameId);
    if (!rt || this.disposed) return;
    if (window === null) {
      if (rt.layoutWindow !== null) {
        rt.layoutWindow = null;
        rt.presentDirty = true;
      }
      return;
    }
    if (sameWindow(rt.layoutWindow, window)) return;
    rt.layoutWindow = window;
    rt.presentDirty = true;
  }

  detachCanvas(frameId: string, canvas: HTMLCanvasElement): void {
    const rt = this.frames.get(frameId);
    if (!rt || rt.canvas !== canvas) return;
    rt.surface?.dispose();
    rt.surface = undefined;
    rt.canvas = undefined;
    rt.host = undefined;
    rt.layoutWindow = null;
  }

  async renderToBytes(frameId: string, width: number, height: number): Promise<Uint8Array> {
    const size: [number, number] = [Math.max(1, Math.floor(width)), Math.max(1, Math.floor(height))];
    this.uploadVideoFrames();
    const pings = makePingTargets(this.gpu, size, "export");
    try {
      const frameDoc = this.liveFrame(frameId);
      const rt = this.frames.get(frameId);
      if (!frameDoc || !rt) throw new Error("Frame is not ready on the GPU yet.");
      await this.prepareGraphs(frameDoc, rt, size);
      let out: Target = pings[0];
      frame(this.gpu, (f) => {
        out = this.encodeStack(f, frameDoc, rt, pings, size, false, this.time.time);
      });
      return await out.read();
    } finally {
      for (const ping of pings) destroyTarget(ping);
    }
  }

  createExportSurface(canvas: HTMLCanvasElement, width: number, height: number): Surface {
    canvas.width = width;
    canvas.height = height;
    return surface(this.gpu, canvas, {
      size: [width, height],
      autoResize: false,
      alphaMode: "opaque",
      label: "export-video",
    });
  }

  renderToSurface(frameId: string, exportSurface: Surface): void {
    const frameDoc = this.liveFrame(frameId);
    const rt = this.frames.get(frameId);
    if (!frameDoc || !rt) return;
    this.uploadVideoFrames();
    const size = exportSurface.size as [number, number];
    const pings = makePingTargets(this.gpu, size, "export-v");
    try {
      frame(this.gpu, (f) => {
        const out = this.encodeStack(f, frameDoc, rt, pings, size, false, this.time.time);
        this.exportBlit.set({
          src: out.color,
          samp: this.linearSampler,
          params: { resolution: size, time: this.time.time },
        });
        f.pass(exportSurface, this.exportBlit);
      });
    } finally {
      for (const ping of pings) destroyTarget(ping);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.loop?.stop();
    for (const rt of this.frames.values()) this.disposeFrameRuntime(rt);
    this.frames.clear();
    for (const rt of this.assets.values()) rt.texture.destroy();
    this.assets.clear();
    for (const atlas of this.atlases.values()) atlas.texture.destroy();
    this.atlases.clear();
    this.white.destroy();
    this.gpu.dispose();
  }

  private createMixEffect(layerId: string): Effect {
    const dummy = this.white;
    return effect(this.gpu, mixSource.wgsl, {
      label: `mix:${layerId}`,
      set: {
        params: {
          resolution: [1, 1],
          time: 0,
          opacity: 1,
          invert: 0,
          feather: 0,
          contrast: 1,
          has_mask: 0,
        },
        src: dummy,
        orig: dummy,
        mask: dummy,
        samp: this.linearSampler,
      },
    });
  }

  private createBlitEffects(frameId: string): { blitPreview: Effect; blitOffscreen: Effect } {
    const dummy = this.white;
    return {
      blitOffscreen: effect(this.gpu, blitSource.wgsl, {
        label: `blit:${frameId}`,
        set: {
          params: { resolution: [1, 1], time: 0 },
          src: dummy,
          samp: this.linearSampler,
        },
      }),
      blitPreview: effect(this.gpu, blitSource.wgsl + PREVIEW_VERTEX_STAGE, {
        label: `blit-preview:${frameId}`,
        set: {
          params: { resolution: [1, 1], time: 0 },
          src: dummy,
          samp: this.linearSampler,
          studio_window: { origin: [0, 0], size: [1, 1] },
        },
      }),
    };
  }

  private makeSolidTexture(rgba: [number, number, number, number]): Texture {
    const texture = this.gpu.device.createTexture({
      size: [1, 1],
      format: "rgba8unorm",
      usage: ["texture_binding", "copy_dst", "render_attachment"],
      label: "solid",
    });
    this.gpu.gpu.queue.writeTexture({ texture: texture.gpu }, new Uint8Array(rgba), { bytesPerRow: 4 }, [1, 1]);
    return texture;
  }

  private createAssetRuntime(asset: Asset): void {
    const media = getMedia(asset.id);
    if (!media) return;
    const texture = this.gpu.device.createTexture({
      size: [media.width, media.height],
      format: "rgba8unorm",
      usage: ["texture_binding", "copy_dst", "render_attachment"],
      label: `asset:${asset.name}`,
    });
    const rt: AssetRuntime = { assetId: asset.id, texture, media, lastVideoTime: -1, version: 0 };
    this.assets.set(asset.id, rt);
    if (media.kind === "image") {
      this.gpu.gpu.queue.copyExternalImageToTexture({ source: media.bitmap }, { texture: texture.gpu }, [
        media.width,
        media.height,
      ]);
      rt.version += 1;
    } else {
      this.uploadVideo(rt, true);
    }
  }

  private createFrameRuntime(f: Frame): void {
    const asset = this.assets.get(f.assetId);
    if (!asset) return;
    const blits = this.createBlitEffects(f.id);
    const rt: FrameRuntime = {
      frameId: f.id,
      assetId: f.assetId,
      shaderKey: shaderKeyOf(f),
      encodeKey: encodeKeyOf(f),
      layerFx: new Map(),
      mixFx: new Map(),
      graphs: new Map(),
      blitPreview: blits.blitPreview,
      blitOffscreen: blits.blitOffscreen,
      pingSize: [1, 1],
      visible: f.visible,
      dirty: true,
      presentDirty: true,
      animated: frameAnimated(f),
      window: null,
      layoutWindow: null,
      assetVersion: asset.version,
    };
    this.rebuildLayerEffects(rt, f);
    this.frames.set(f.id, rt);
  }

  private disposeFrameRuntime(rt: FrameRuntime): void {
    rt.surface?.dispose();
    destroyTarget(rt.pingA);
    destroyTarget(rt.pingB);
    destroyTarget(rt.pingC);
    destroyTarget(rt.pingD);
    rt.stackOut = undefined;
    rt.layerFx.clear();
    rt.mixFx.clear();
    for (const g of rt.graphs.values()) g.dispose();
    rt.graphs.clear();
  }

  private rebuildLayerEffects(rt: FrameRuntime, f: Frame): void {
    rt.layerFx.clear();
    rt.mixFx.clear();
    const asset = this.assets.get(f.assetId);
    if (!asset) return;
    const graphs = new Map<string, GraphLayerRuntime>();
    for (const layer of f.layers) {
      const shader = getShader(layer.shaderId);
      if (shader.graph) {
        const existing = rt.graphs.get(layer.id);
        graphs.set(
          layer.id,
          existing && existing.shaderId === shader.id
            ? existing
            : new GraphLayerRuntime(this.gpu, shader, `${shader.id}:${layer.id}`, () => {
                rt.dirty = true;
              }),
        );
        rt.layerFx.set(layer.id, []);
        rt.mixFx.set(layer.id, this.createMixEffect(layer.id));
        continue;
      }
      const effects = getPasses(shader).map((pass, i) => this.createPassEffect(shader, pass, layer, asset, i));
      rt.layerFx.set(layer.id, effects);
      rt.mixFx.set(layer.id, this.createMixEffect(layer.id));
    }
    for (const [id, g] of rt.graphs) if (graphs.get(id) !== g) g.dispose();
    rt.graphs = graphs;
  }

  private graphContext(frameDoc: Frame, params: Record<string, ParamValue>, size: [number, number]) {
    const media = this.assets.get(frameDoc.assetId)?.media;
    if (!media) return null;
    return {
      params,
      size,
      frameMedia: mediaImage(media),
      assetMedia: (assetId: string) => {
        const m = this.assets.get(assetId)?.media ?? getMedia(assetId);
        return m ? mediaImage(m) : null;
      },
    };
  }

  /** Waits for every visible graph layer's analysis at `size` (export renders must not pass through). */
  private async prepareGraphs(frameDoc: Frame, rt: FrameRuntime, size: [number, number]): Promise<void> {
    await Promise.all(
      visibleLayers(frameDoc).map((layer) => {
        const graph = rt.graphs.get(layer.id);
        return graph?.whenReady(layer.params, size, () => this.graphContext(frameDoc, layer.params, size));
      }),
    );
  }

  private createPassEffect(
    shader: ShaderDefinition,
    pass: ShaderPass,
    layer: ShaderLayer,
    asset: AssetRuntime,
    index: number,
  ): Effect {
    const wgsl = wgslOf(pass);
    const uniforms = toUniformValues(shader, layer.params);
    const params: Record<string, number | number[]> = {
      resolution: [asset.media.width, asset.media.height],
      time: 0,
      ...uniforms,
      ...pass.constants,
    };
    if (pass.constants && "mode" in pass.constants && uniforms.sigma === undefined) {
      params.sigma = 1;
    }
    if (shader.usesAtlas) {
      params.atlas_cols = 1;
      params.atlas_rows = 1;
      params.char_count = 1;
      if (shader.atlasStyle === "label") {
        params.atlas_aspect = 1;
        params.digit_advance = 0.58;
        params.comma_advance = 0.26;
      }
    }
    if (shader.usesLayerMask) {
      params.has_mask = layer.maskAssetId ? 1 : 0;
      params.mask_invert = layer.maskInvert ? 1 : 0;
      params.mask_contrast = layer.maskContrast;
    }
    const set: Record<string, unknown> = {
      params,
      src: asset.texture,
      samp: this.linearSampler,
    };
    if (hasBinding(wgsl, "orig")) set.orig = asset.texture;
    if (hasBinding(wgsl, "mask")) set.mask = this.white;
    if (hasBinding(wgsl, "atlas")) {
      const atlas = this.atlasFor(shader, layer.params);
      set.atlas = atlas.texture;
      set.atlas_samp = this.atlasSampler(shader);
    }
    return effect(this.gpu, wgsl, {
      label: `${shader.id}:${layer.id}:${index}`,
      set,
    });
  }

  private atlasSampler(shader: ShaderDefinition): GPUSampler {
    return shader.atlasStyle === "label" ? this.linearSampler : this.nearestSampler;
  }

  private atlasFor(shader: ShaderDefinition, params: Record<string, ParamValue>): AtlasRuntime {
    const image = renderCharsetAtlas(params, {
      charset: shader.atlasCharset,
      style: shader.atlasStyle,
    });
    const key = `${shader.atlasStyle ?? "ascii"}:${shader.atlasCharset ?? ""}:${image.fontKey}:${image.count}:${image.cols}x${image.rows}:${image.canvas.width}x${image.canvas.height}:${String(params.charset_preset)}:${String(params.charset ?? "")}`;
    const existing = this.atlases.get(key);
    if (existing) return existing;
    const texture = this.gpu.device.createTexture({
      size: [image.canvas.width, image.canvas.height],
      format: "rgba8unorm",
      usage: ["texture_binding", "copy_dst", "render_attachment"],
      label: `atlas:${key}`,
    });
    this.gpu.gpu.queue.copyExternalImageToTexture(
      { source: image.canvas as OffscreenCanvas | HTMLCanvasElement },
      { texture: texture.gpu },
      [image.canvas.width, image.canvas.height],
    );
    const rt: AtlasRuntime = {
      key,
      texture,
      cols: image.cols,
      rows: image.rows,
      count: image.count,
      width: image.canvas.width,
      height: image.canvas.height,
      cellAspect: image.cellAspect,
      digitAdvance: image.digitAdvance,
      commaAdvance: image.commaAdvance,
    };
    this.atlases.set(key, rt);
    return rt;
  }

  private ensurePing(rt: FrameRuntime, width: number, height: number): [number, number] {
    const size = cappedSize(Math.max(1, width), Math.max(1, height), this.maxDim);
    if (!rt.pingA || !rt.pingB || !rt.pingC || !rt.pingD) {
      destroyTarget(rt.pingA);
      destroyTarget(rt.pingB);
      destroyTarget(rt.pingC);
      destroyTarget(rt.pingD);
      const [a, b, c, d] = makePingTargets(this.gpu, size, rt.frameId);
      rt.pingA = a;
      rt.pingB = b;
      rt.pingC = c;
      rt.pingD = d;
      rt.pingSize = size;
      rt.stackOut = undefined;
      return size;
    }
    if (rt.pingSize[0] !== size[0] || rt.pingSize[1] !== size[1]) {
      rt.pingA.resize(size);
      rt.pingB.resize(size);
      rt.pingC.resize(size);
      rt.pingD.resize(size);
      rt.pingSize = size;
      rt.stackOut = undefined;
    }
    return size;
  }

  private encodeStack(
    f: { pass: (dest: Target | Surface, fx: Effect) => void },
    frameDoc: Frame,
    rt: FrameRuntime,
    pings: Target[],
    size: [number, number],
    bypass: boolean,
    time: number,
  ): Target {
    const pingA = pings[0];
    const asset = this.assets.get(frameDoc.assetId);
    if (!asset) return pingA;

    if (bypass) {
      rt.blitOffscreen.set({
        src: asset.texture,
        samp: this.linearSampler,
        params: { resolution: size, time },
      });
      f.pass(pingA, rt.blitOffscreen);
      return pingA;
    }

    const layers = visibleLayers(frameDoc);
    let read: Texture = asset.texture;
    let last: Target | null = null;

    /** Next write target that is not `src` (`last`) and not a protected `orig` buffer. */
    const pickDest = (protect: Target | null): Target => {
      for (const t of pings) {
        if (t !== last && t !== protect) return t;
      }
      return pingA;
    };

    for (const layer of layers) {
      const shader = getShader(layer.shaderId);
      const layerInput = read;
      const graph = shader.graph ? rt.graphs.get(layer.id) : undefined;
      if (shader.graph) {
        if (!graph) continue;
        const origTarget = needsMix(layer) ? last : null;
        const dest = pickDest(origTarget);
        graph.encode({
          f,
          params: layer.params,
          size,
          input: read,
          dest,
          time,
          sampler: this.linearSampler,
          context: () => this.graphContext(frameDoc, layer.params, size),
        });
        read = dest.color;
        last = dest;
        if (needsMix(layer)) {
          const mixDest = pickDest(origTarget);
          this.encodeMix(f, rt, layer, mixDest, read, origTarget?.color ?? layerInput, size, time);
          read = mixDest.color;
          last = mixDest;
        }
        continue;
      }
      const passes = getPasses(shader);
      const effects = rt.layerFx.get(layer.id);
      if (!effects || effects.length !== passes.length) continue;

      const samplesOrig =
        needsMix(layer) || passes.some((pass) => hasBinding(wgslOf(pass), "orig"));
      // `last` is the ping that holds the previous layer (or null for media). Keep it
      // if a later pass or mix still needs to sample that image as `orig`.
      const origTarget = samplesOrig ? last : null;

      for (let i = 0; i < passes.length; i++) {
        const dest = pickDest(origTarget);
        const wgsl = wgslOf(passes[i]);
        const bag: Record<string, unknown> = {
          src: read,
          samp: this.linearSampler,
          params: this.passParams(shader, layer, passes[i], size, time),
        };
        if (hasBinding(wgsl, "orig")) bag.orig = origTarget ?? layerInput;
        if (shader.usesLayerMask) {
          const maskRt = layer.maskAssetId ? this.assets.get(layer.maskAssetId) : undefined;
          bag.mask = maskRt?.texture ?? this.white;
        }
        if (hasBinding(wgsl, "atlas")) {
          const atlas = this.atlasFor(shader, layer.params);
          bag.atlas = atlas.texture;
          bag.atlas_samp = this.atlasSampler(shader);
        }
        effects[i].set(bag);
        f.pass(dest, effects[i]);
        read = dest.color;
        last = dest;
      }

      if (needsMix(layer)) {
        const dest = pickDest(origTarget);
        this.encodeMix(f, rt, layer, dest, read, origTarget?.color ?? layerInput, size, time);
        read = dest.color;
        last = dest;
      }
    }

    if (!last) {
      rt.blitOffscreen.set({
        src: asset.texture,
        samp: this.linearSampler,
        params: { resolution: size, time },
      });
      f.pass(pingA, rt.blitOffscreen);
      return pingA;
    }
    return last;
  }

  private encodeMix(
    f: { pass: (dest: Target | Surface, fx: Effect) => void },
    rt: FrameRuntime,
    layer: ShaderLayer,
    dest: Target,
    src: Texture,
    orig: Texture,
    size: [number, number],
    time: number,
  ): void {
    const maskRt = layer.maskAssetId ? this.assets.get(layer.maskAssetId) : undefined;
    let mix = rt.mixFx.get(layer.id);
    if (!mix) {
      mix = this.createMixEffect(layer.id);
      rt.mixFx.set(layer.id, mix);
    }
    mix.set({
      src,
      orig,
      mask: maskRt?.texture ?? this.white,
      samp: this.linearSampler,
      params: {
        resolution: size,
        time,
        opacity: layer.opacity,
        invert: layer.maskInvert ? 1 : 0,
        feather: layer.maskFeather,
        contrast: layer.maskContrast,
        has_mask: maskRt ? 1 : 0,
      },
    });
    f.pass(dest, mix);
  }

  private passParams(
    shader: ShaderDefinition,
    layer: ShaderLayer,
    pass: ShaderPass,
    size: [number, number],
    time: number,
  ): Record<string, number | number[]> {
    const atlas = shader.usesAtlas ? this.atlasFor(shader, layer.params) : null;
    const uniforms = toUniformValues(shader, layer.params);
    const values: Record<string, number | number[]> = {
      resolution: size,
      time,
      ...uniforms,
      ...pass.constants,
    };
    if (pass.constants && "mode" in pass.constants && uniforms.sigma === undefined) {
      values.sigma = 1;
    }
    if (atlas) {
      values.atlas_cols = atlas.cols;
      values.atlas_rows = atlas.rows;
      values.char_count = atlas.count;
      if (shader.atlasStyle === "label") {
        values.atlas_aspect = atlas.cellAspect;
        values.digit_advance = atlas.digitAdvance;
        values.comma_advance = atlas.commaAdvance;
      }
    }
    if (shader.usesLayerMask) {
      values.has_mask = layer.maskAssetId ? 1 : 0;
      values.mask_invert = layer.maskInvert ? 1 : 0;
      values.mask_contrast = layer.maskContrast;
    }
    return values;
  }

  private uploadVideoFrames(): void {
    for (const rt of this.assets.values()) {
      if (rt.media.kind === "video") this.uploadVideo(rt, false);
    }
  }

  private uploadVideo(rt: AssetRuntime, force: boolean): void {
    if (rt.media.kind !== "video") return;
    const video = rt.media.video;
    if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
    if (!force && video.currentTime === rt.lastVideoTime) return;
    if (video.videoWidth !== rt.media.width || video.videoHeight !== rt.media.height) return;
    try {
      this.gpu.gpu.queue.copyExternalImageToTexture({ source: video }, { texture: rt.texture.gpu }, [
        rt.media.width,
        rt.media.height,
      ]);
      rt.lastVideoTime = video.currentTime;
      rt.version += 1;
    } catch {
      // A frame can be transiently unavailable (seeking, decoder stall); try again next tick.
    }
  }

  private fitSurfaceToCanvas(rt: FrameRuntime): UvWindow | null {
    const canvas = rt.canvas!;
    const cssW = canvas.clientWidth;
    const cssH = canvas.clientHeight;
    if (cssW < 1 || cssH < 1) return null;
    const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    let w = Math.round(cssW * dpr);
    let h = Math.round(cssH * dpr);
    const scale = Math.min(1, this.maxDim / Math.max(w, h));
    w = Math.max(1, Math.floor(w * scale));
    h = Math.max(1, Math.floor(h * scale));
    const size = rt.surface!.size;
    if (size[0] !== w || size[1] !== h) {
      // Changing the backing store wipes the canvas, so it must be presented again. The stack
      // ping-pong still holds the full-res result, so this is a blit, not a re-encode.
      rt.surface!.resize([w, h]);
      rt.presentDirty = true;
    }
    if (rt.layoutWindow) return rt.layoutWindow;
    if (!rt.host) return FULL_WINDOW;
    return windowFromOffsets(canvas, rt.host) ?? FULL_WINDOW;
  }
}

type EngineGlobal = typeof globalThis & { __shaderStudioEngine?: Promise<StudioEngine> };

export function getEngine(): Promise<StudioEngine> {
  const g = globalThis as EngineGlobal;
  if (!g.__shaderStudioEngine) {
    g.__shaderStudioEngine = StudioEngine.create().catch((error) => {
      g.__shaderStudioEngine = undefined;
      throw error;
    });
  }
  return g.__shaderStudioEngine;
}

export function resetEngine(): void {
  const g = globalThis as EngineGlobal;
  const current = g.__shaderStudioEngine;
  g.__shaderStudioEngine = undefined;
  void current?.then((engine) => engine.dispose()).catch(() => undefined);
}

export function hasWebGPU(): boolean {
  return typeof navigator !== "undefined" && "gpu" in navigator && !!navigator.gpu;
}
