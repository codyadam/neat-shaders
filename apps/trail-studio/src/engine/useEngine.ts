import { useCallback, useEffect, useRef, useState } from "react";
import type { EngineStage, Preset, WorkerMessage } from "./protocol";
import EngineWorker from "./worker?worker";

export type EngineState =
  | { status: "loading"; stage: EngineStage }
  | { status: "ready"; presets: Preset[]; defaultPalette: string }
  | { status: "failed"; message: string };

export type RenderOutput = {
  width: number;
  height: number;
  rgba: ArrayBuffer;
  ms: number;
  scaled: boolean;
  noSubject: boolean;
};

type Pending = { resolve: (r: RenderOutput) => void; reject: (e: Error) => void };

export function useEngine() {
  const [state, setState] = useState<EngineState>({ status: "loading", stage: "runtime" });
  const workerRef = useRef<Worker | null>(null);
  const pending = useRef(new Map<number, Pending>());
  const nextId = useRef(1);

  useEffect(() => {
    const worker = new EngineWorker();
    const inflight = pending.current;
    workerRef.current = worker;
    worker.onmessage = (e: MessageEvent<WorkerMessage>) => {
      const msg = e.data;
      switch (msg.type) {
        case "status":
          setState({ status: "loading", stage: msg.stage });
          break;
        case "ready":
          setState({ status: "ready", presets: msg.presets, defaultPalette: msg.defaultPalette });
          break;
        case "result": {
          const { id, type: _type, ...out } = msg;
          inflight.get(id)?.resolve(out);
          inflight.delete(id);
          break;
        }
        case "error":
          if (msg.id === null) {
            setState({ status: "failed", message: msg.message });
            for (const p of inflight.values()) p.reject(new Error(msg.message));
            inflight.clear();
          } else {
            inflight.get(msg.id)?.reject(new Error(msg.message));
            inflight.delete(msg.id);
          }
          break;
        default: {
          const unreachable: never = msg;
          throw new Error(`Unknown worker message ${JSON.stringify(unreachable)}`);
        }
      }
    };
    return () => {
      worker.terminate();
      workerRef.current = null;
      inflight.clear();
    };
  }, []);

  const render = useCallback(async (photo: Blob, depth: Blob, palette: string) => {
    const worker = workerRef.current;
    if (!worker) throw new Error("Engine is not running");
    const [p, d] = await Promise.all([photo.arrayBuffer(), depth.arrayBuffer()]);
    const id = nextId.current++;
    return new Promise<RenderOutput>((resolve, reject) => {
      pending.current.set(id, { resolve, reject });
      worker.postMessage({ type: "render", id, photo: p, depth: d, palette }, [p, d]);
    });
  }, []);

  return { state, render };
}
