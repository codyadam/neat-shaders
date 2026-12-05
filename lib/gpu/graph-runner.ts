"use client";

import { effect, target, type Effect, type Gpu, type Target } from "vgpu";
import type { Texture } from "vgpu/core";
import {
  toUniformValues,
  type GraphPrepareContext,
  type GraphPrepared,
  type ParamValue,
  type ShaderDefinition,
  type ShaderGraph,
} from "@/lib/shaders/registry";
import blitSource from "@/lib/shaders/wgsl/blit.wgsl";

interface PreparedState {
  key: string;
  size: [number, number];
  promise: Promise<void>;
  prepared?: GraphPrepared;
  textures?: Map<string, Texture>;
  error?: Error;
}

export interface GraphEncodeArgs {
  f: { pass: (dest: Target, fx: Effect) => void };
  params: Record<string, ParamValue>;
  size: [number, number];
  input: Texture;
  dest: Target;
  time: number;
  sampler: GPUSampler;
  /** Build the CPU-analysis context when this key has not been prepared yet. */
  context: () => GraphPrepareContext | null;
}

/** Most recent analyses kept per layer (typically the preview size plus one export size). */
const MAX_STATES = 2;

function hasBinding(wgsl: string, name: string): boolean {
  return new RegExp(`\\bvar ${name}\\s*:`).test(wgsl);
}

/**
 * Runs one layer of a graph shader: caches its async `prepare` result per key, uploads the
 * prepared textures, and encodes the passes through named `rgba32float` targets. Until the
 * analysis is ready the layer passes its input through (or reuses the last result at this size).
 */
export class GraphLayerRuntime {
  private readonly graph: ShaderGraph;
  private readonly states: PreparedState[] = [];
  private readonly targets = new Map<string, Target>();
  private targetSize: [number, number] = [0, 0];
  private effects: (Effect | null)[];
  private blit: Effect | null = null;
  private disposed = false;

  constructor(
    private readonly gpu: Gpu,
    private readonly shader: ShaderDefinition,
    private readonly label: string,
    private readonly onReady: () => void,
  ) {
    if (!shader.graph) throw new Error(`Shader "${shader.id}" has no graph.`);
    this.graph = shader.graph;
    this.effects = this.graph.passes.map(() => null);
  }

  get shaderId(): string {
    return this.shader.id;
  }

  keyFor(params: Record<string, ParamValue>, size: [number, number]): string {
    return this.graph.prepareKey(params, size);
  }

  /** Resolves once the analysis for these params and size is uploaded (export path). */
  async whenReady(params: Record<string, ParamValue>, size: [number, number], context: () => GraphPrepareContext | null) {
    const state = this.ensure(this.keyFor(params, size), size, context);
    await state?.promise;
    if (state?.error) throw state.error;
  }

  encode(args: GraphEncodeArgs): void {
    const key = this.keyFor(args.params, args.size);
    const exact = this.ensure(key, args.size, args.context);
    let state = exact?.prepared ? exact : undefined;
    if (!state) {
      state = this.states.findLast(
        (s) => s.prepared && s.size[0] === args.size[0] && s.size[1] === args.size[1],
      );
    }
    if (!state?.prepared || state.prepared.passthrough || !state.textures) {
      this.encodeBlit(args);
      return;
    }
    this.encodePasses(args, state.prepared, state.textures);
  }

  dispose(): void {
    this.disposed = true;
    for (const s of this.states) this.releaseState(s);
    this.states.length = 0;
    for (const t of this.targets.values()) (t as unknown as { destroy?: () => void }).destroy?.();
    this.targets.clear();
  }

  private ensure(key: string, size: [number, number], context: () => GraphPrepareContext | null) {
    const existing = this.states.find((s) => s.key === key);
    if (existing) return existing;
    const ctx = context();
    if (!ctx) return undefined;
    const state: PreparedState = { key, size, promise: Promise.resolve() };
    state.promise = this.graph
      .prepare(ctx)
      .then((prepared) => {
        if (this.disposed || !this.states.includes(state)) return;
        state.prepared = prepared;
        state.textures = this.upload(prepared);
        this.onReady();
      })
      .catch((error: unknown) => {
        state.error = error instanceof Error ? error : new Error(String(error));
        console.error(`[${this.shader.id}] prepare failed`, state.error);
      });
    this.states.push(state);
    while (this.states.length > MAX_STATES) {
      const old = this.states.shift()!;
      this.releaseState(old);
    }
    return state;
  }

  private releaseState(state: PreparedState): void {
    for (const t of state.textures?.values() ?? []) t.destroy();
    state.textures = undefined;
  }

  private upload(prepared: GraphPrepared): Map<string, Texture> {
    const out = new Map<string, Texture>();
    for (const [name, tex] of Object.entries(prepared.textures)) {
      const texture = this.gpu.device.createTexture({
        size: [tex.width, tex.height],
        format: tex.format,
        usage: ["texture_binding", "copy_dst"],
        label: `${this.label}:${name}`,
      });
      const channels = tex.format === "rgba32float" ? 4 : 1;
      this.gpu.gpu.queue.writeTexture(
        { texture: texture.gpu },
        tex.data as Float32Array<ArrayBuffer>,
        { bytesPerRow: tex.width * channels * 4, rowsPerImage: tex.height },
        [tex.width, tex.height],
      );
      out.set(name, texture);
    }
    return out;
  }

  private ensureTargets(size: [number, number]): void {
    if (this.targetSize[0] === size[0] && this.targetSize[1] === size[1] && this.targets.size) return;
    for (const name of this.graph.targets) {
      const existing = this.targets.get(name);
      if (existing) existing.resize(size);
      else this.targets.set(name, target(this.gpu, { size, format: "rgba32float", label: `${this.label}:${name}` }));
    }
    this.targetSize = size;
  }

  private encodePasses(args: GraphEncodeArgs, prepared: GraphPrepared, textures: Map<string, Texture>): void {
    this.ensureTargets(prepared.workSize);
    const uniforms = toUniformValues(this.shader, args.params);
    this.graph.passes.forEach((pass, i) => {
      const wgsl = pass.source.wgsl;
      const dest = pass.out === "out" ? args.dest : this.targets.get(pass.out);
      if (!dest) throw new Error(`[${this.shader.id}] unknown graph target "${pass.out}"`);
      const constants = typeof pass.constants === "function" ? pass.constants(prepared, args.params) : pass.constants;
      const bag: Record<string, unknown> = {
        params: {
          resolution: pass.out === "out" ? args.size : prepared.workSize,
          time: args.time,
          ...uniforms,
          ...prepared.uniforms,
          ...constants,
        },
      };
      for (const [binding, source] of Object.entries(pass.inputs)) {
        const texture =
          source === "input" ? args.input : (this.targets.get(source)?.color ?? textures.get(source));
        if (!texture) throw new Error(`[${this.shader.id}] unknown graph input "${source}"`);
        bag[binding] = texture;
      }
      if (hasBinding(wgsl, "samp")) bag.samp = args.sampler;
      let fx = this.effects[i];
      if (!fx) {
        fx = effect(this.gpu, wgsl, { label: `${this.label}:${i}`, set: bag });
        this.effects[i] = fx;
      } else {
        fx.set(bag);
      }
      args.f.pass(dest, fx);
    });
  }

  private encodeBlit(args: GraphEncodeArgs): void {
    const bag = {
      src: args.input,
      samp: args.sampler,
      params: { resolution: args.size, time: args.time },
    };
    if (!this.blit) this.blit = effect(this.gpu, blitSource.wgsl, { label: `${this.label}:blit`, set: bag });
    else this.blit.set(bag);
    args.f.pass(args.dest, this.blit);
  }
}
