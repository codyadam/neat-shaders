/// <reference lib="webworker" />
import bridgeSource from "./bridge.py?raw";
import type { Preset, RenderRequest, WorkerMessage } from "./protocol";

const PYODIDE_URL = "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/";

type PyProxy = {
  toJs: (opts?: { create_pyproxies?: boolean }) => unknown;
  destroy: () => void;
};
type Pyodide = {
  loadPackage: (names: string[]) => Promise<void>;
  runPython: (code: string) => unknown;
  FS: { mkdirTree: (p: string) => void; writeFile: (p: string, data: string) => void };
  globals: { get: (name: string) => (...args: unknown[]) => unknown };
};

const scope = self as unknown as DedicatedWorkerGlobalScope;
const post = (msg: WorkerMessage, transfer: Transferable[] = []) => scope.postMessage(msg, transfer);

async function boot(): Promise<Pyodide> {
  post({ type: "status", stage: "runtime" });
  const mod = await import(/* @vite-ignore */ `${PYODIDE_URL}pyodide.mjs`);
  const py: Pyodide = await mod.loadPyodide({ indexURL: PYODIDE_URL });

  post({ type: "status", stage: "packages" });
  await py.loadPackage(["numpy", "opencv-python", "pillow"]);

  post({ type: "status", stage: "pipeline" });
  const res = await fetch(new URL(`${import.meta.env.BASE_URL}pipeline/trail.py`, scope.location.origin));
  if (!res.ok) throw new Error(`Could not load the pipeline (${res.status})`);
  py.FS.mkdirTree("/pipeline");
  py.FS.writeFile("/pipeline/trail.py", await res.text());
  py.runPython(bridgeSource);

  const { presets, default: defaultPalette } = JSON.parse(py.globals.get("presets")() as string) as {
    presets: Preset[];
    default: string;
  };
  post({ type: "ready", presets, defaultPalette });
  return py;
}

const ready = boot().catch((err: unknown) => {
  post({ type: "error", id: null, message: err instanceof Error ? err.message : String(err) });
  throw err;
});

let queue: Promise<void> = Promise.resolve();

async function render(py: Pyodide, req: RenderRequest) {
  const fn = py.globals.get("render");
  const result = fn(new Uint8Array(req.photo), new Uint8Array(req.depth), req.palette) as PyProxy;
  try {
    const [width, height, scaled, noSubject, ms, bytes] = result.toJs() as [
      number,
      number,
      boolean,
      boolean,
      number,
      Uint8Array,
    ];
    const rgba = bytes.slice().buffer;
    post({ type: "result", id: req.id, width, height, rgba, ms, scaled, noSubject }, [rgba]);
  } finally {
    result.destroy();
  }
}

scope.onmessage = (e: MessageEvent<RenderRequest>) => {
  const req = e.data;
  queue = queue.then(async () => {
    try {
      await render(await ready, req);
    } catch (err) {
      const message = err instanceof Error ? err.message.split("\n").filter(Boolean).pop() ?? err.message : String(err);
      post({ type: "error", id: req.id, message });
    }
  });
};
