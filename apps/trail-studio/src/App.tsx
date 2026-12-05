import { AlertTriangle, Check, Cpu, Download, Image as ImageIcon, Layers, Loader2, Sparkles, Wand2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Dropzone } from "./components/Dropzone";
import { PalettePicker } from "./components/PalettePicker";
import { Stage, type ViewMode } from "./components/Stage";
import type { EngineStage } from "./engine/protocol";
import { useEngine } from "./engine/useEngine";
import { assignDropped, baseName, fetchImage, readImage, rgbaToPng, type ImageInput } from "./lib/images";
import { paletteCopy } from "./lib/palettes";

type Result = { url: string; width: number; height: number; ms: number; scaled: boolean; noSubject: boolean };

const STAGE_LABEL: Record<EngineStage, string> = {
  runtime: "Starting Python runtime",
  packages: "Loading NumPy, OpenCV and Pillow",
  pipeline: "Preparing the pipeline",
};

const MODES: { id: ViewMode; label: string }[] = [
  { id: "compare", label: "Compare" },
  { id: "after", label: "After" },
  { id: "before", label: "Before" },
  { id: "depth", label: "Depth" },
];

export default function App() {
  const { state: engine, render } = useEngine();
  const [photo, setPhoto] = useState<ImageInput>();
  const [depth, setDepth] = useState<ImageInput>();
  const [version, setVersion] = useState(0);
  const [palette, setPalette] = useState<string | null>(null);
  const [results, setResults] = useState<Map<string, Result>>(new Map());
  const [rendering, setRendering] = useState<string | null>(null);
  const [autoRender, setAutoRender] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<ViewMode>("compare");
  const [elapsed, setElapsed] = useState(0);
  const versionRef = useRef(version);
  versionRef.current = version;

  const ready = engine.status === "ready";
  const presets = ready ? engine.presets : [];
  const defaultPalette = ready ? engine.defaultPalette : "waves-cream";
  const activePalette = palette ?? defaultPalette;
  const result = results.get(activePalette);
  const lastShown = useRef<Result | undefined>(undefined);
  if (result) lastShown.current = result;
  else if (!results.size) lastShown.current = undefined;
  // Keep the previous palette on screen while the next one renders.
  const shown = result ?? (rendering ? lastShown.current : undefined);

  useEffect(() => {
    if (ready && palette === null) setPalette(engine.defaultPalette);
  }, [ready, palette, engine]);

  const replaceInputs = useCallback((next: { photo?: ImageInput; depth?: ImageInput }, auto: boolean) => {
    if (next.photo) setPhoto((old) => (old && URL.revokeObjectURL(old.url), next.photo));
    if (next.depth) setDepth((old) => (old && URL.revokeObjectURL(old.url), next.depth));
    setResults((old) => {
      for (const r of old.values()) URL.revokeObjectURL(r.url);
      return new Map();
    });
    setVersion((v) => v + 1);
    setAutoRender(auto);
    setError(null);
  }, []);

  const addFiles = useCallback(
    async (files: File[], slot?: "photo" | "depth") => {
      try {
        const images = await Promise.all(files.slice(0, 2).map((f) => readImage(f, f.name)));
        if (slot) replaceInputs({ [slot]: images[0] }, false);
        else {
          const sorted = assignDropped(images);
          if (!sorted.photo && !sorted.depth) return;
          replaceInputs(sorted, false);
        }
        setMode("compare");
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [replaceInputs],
  );

  const loadSample = useCallback(async () => {
    try {
      const base = import.meta.env.BASE_URL;
      const [p, d] = await Promise.all([
        fetchImage(`${base}samples/cat.png`, "cat.png"),
        fetchImage(`${base}samples/cat-depth.png`, "cat-depth.png"),
      ]);
      replaceInputs({ photo: p, depth: d }, true);
      setMode("compare");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [replaceInputs]);

  const start = useCallback(
    async (name: string) => {
      if (!photo || !depth) return;
      const v = versionRef.current;
      setRendering(name);
      setError(null);
      try {
        const out = await render(photo.file, depth.file, name);
        const blob = await rgbaToPng(out.width, out.height, out.rgba);
        if (versionRef.current !== v) return;
        const entry: Result = { url: URL.createObjectURL(blob), ...out };
        setResults((old) => new Map(old).set(name, entry));
      } catch (e) {
        if (versionRef.current === v) {
          setError(e instanceof Error ? e.message : String(e));
          setAutoRender(false);
        }
      } finally {
        setRendering(null);
      }
    },
    [photo, depth, render],
  );

  useEffect(() => {
    if (!autoRender || !ready || rendering || !photo || !depth || results.has(activePalette)) return;
    void start(activePalette);
  }, [autoRender, ready, rendering, photo, depth, results, activePalette, start]);

  useEffect(() => {
    if (!rendering) return;
    const t0 = performance.now();
    setElapsed(0);
    const id = setInterval(() => setElapsed((performance.now() - t0) / 1000), 100);
    return () => clearInterval(id);
  }, [rendering]);

  const aspectMismatch = useMemo(() => {
    if (!photo || !depth) return false;
    return Math.abs(photo.width / photo.height - depth.width / depth.height) > 0.02;
  }, [photo, depth]);

  const canRender = !!photo && !!depth;
  const waitingForEngine = autoRender && canRender && !ready && !result;
  const busy = !!rendering || waitingForEngine;
  const busyLabel = rendering
    ? `Rendering ${paletteCopy(rendering).label} · ${elapsed.toFixed(1)} s`
    : engine.status === "loading"
      ? `${STAGE_LABEL[engine.stage]}…`
      : "Working…";

  const downloadName = `${baseName(photo?.name ?? "image")}-trail-${activePalette}.png`;

  return (
    <div className="flex h-full flex-col md:flex-row">
      <aside className="flex w-full shrink-0 flex-col border-line bg-[#faf9f6] md:h-full md:w-[360px] md:border-r">
        <header className="flex items-center gap-3 px-5 pt-5 pb-4">
          <img src={`${import.meta.env.BASE_URL}favicon.svg`} alt="" className="size-8" />
          <div>
            <h1 className="text-[15px] font-semibold tracking-tight">Trail Studio</h1>
            <p className="text-xs text-muted">Chromatic motion trails from depth</p>
          </div>
        </header>

        <div className="flex-1 space-y-6 overflow-y-auto px-5 pb-5">
          <section className="space-y-2">
            <SectionTitle>Inputs</SectionTitle>
            <Dropzone
              step={1}
              label="Photo"
              hint="Drop or click · PNG, JPG, WebP"
              icon={<ImageIcon className="size-5" strokeWidth={1.6} />}
              value={photo}
              onFiles={(f) => void addFiles(f, f.length > 1 ? undefined : "photo")}
              onClear={() => {
                if (photo) URL.revokeObjectURL(photo.url);
                setPhoto(undefined);
                replaceInputs({}, false);
              }}
            />
            <Dropzone
              step={2}
              label="Depth map"
              hint="Grayscale, brighter = closer"
              icon={<Layers className="size-5" strokeWidth={1.6} />}
              value={depth}
              onFiles={(f) => void addFiles(f, f.length > 1 ? undefined : "depth")}
              onClear={() => {
                if (depth) URL.revokeObjectURL(depth.url);
                setDepth(undefined);
                replaceInputs({}, false);
              }}
            />
            <button
              type="button"
              onClick={() => void loadSample()}
              className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs text-muted transition hover:bg-white hover:text-ink"
            >
              <Sparkles className="size-3.5" />
              <span>
                No depth map handy? <span className="font-medium text-ink underline-offset-2 hover:underline">Load the sample cat</span>
              </span>
            </button>
            {aspectMismatch && (
              <Note tone="warn">The depth map has a different aspect ratio. It will be stretched to fit the photo.</Note>
            )}
          </section>

          <section className="space-y-2">
            <SectionTitle>Palette</SectionTitle>
            {ready ? (
              <PalettePicker
                presets={presets}
                value={activePalette}
                defaultPalette={defaultPalette}
                rendered={new Set(results.keys())}
                onChange={(name) => {
                  setPalette(name);
                  if (results.size) setAutoRender(true);
                }}
              />
            ) : (
              <div className="grid gap-1.5">
                {Array.from({ length: 5 }, (_, i) => (
                  <div key={i} className="shimmer relative h-[54px] overflow-hidden rounded-xl bg-[#efede8]" />
                ))}
              </div>
            )}
          </section>
        </div>

        <footer className="space-y-2.5 border-t border-line bg-[#faf9f6] p-5">
          {error && <Note tone="error">{error}</Note>}
          {result?.noSubject && (
            <Note tone="warn">No subject stood out in the depth map, so the output is the unchanged photo.</Note>
          )}
          {result?.scaled && <Note tone="info">Large photo: rendered at 4096 px on the long side.</Note>}
          <div className="flex gap-2">
            <button
              type="button"
              disabled={!canRender || busy || !!result}
              onClick={() => setAutoRender(true)}
              className={`inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-xl text-sm font-medium transition disabled:cursor-not-allowed ${
                result
                  ? "border border-emerald-200 bg-emerald-50 text-emerald-800"
                  : "bg-ink text-white shadow-[0_8px_20px_-10px_rgba(20,20,30,0.7)] hover:bg-black disabled:bg-[#d9d6cf] disabled:text-[#8b8880] disabled:shadow-none"
              }`}
            >
              {busy ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  {rendering ? "Rendering…" : "Starting engine…"}
                </>
              ) : result ? (
                <>
                  <Check className="size-4" />
                  Rendered
                </>
              ) : (
                <>
                  <Wand2 className="size-4" />
                  {canRender ? `Render ${paletteCopy(activePalette).label}` : "Add a photo and depth map"}
                </>
              )}
            </button>
            <a
              href={result?.url}
              download={downloadName}
              aria-disabled={!result}
              title="Download PNG"
              className={`inline-flex h-11 items-center justify-center gap-2 rounded-xl border px-4 text-sm font-medium transition ${
                result
                  ? "border-line bg-white hover:border-[#cfcac0] hover:bg-white"
                  : "pointer-events-none border-line/70 text-[#b3afa6]"
              }`}
            >
              <Download className="size-4" />
              PNG
            </a>
          </div>
          <p className="text-center text-[11px] text-muted">
            {result
              ? `${result.width}×${result.height} · rendered in ${(result.ms / 1000).toFixed(1)} s`
              : "Everything runs in your browser. Photos never leave this device."}
          </p>
        </footer>
      </aside>

      <main className="flex min-h-[70vh] min-w-0 flex-1 flex-col md:h-full">
        <div className="flex items-center justify-between gap-3 px-6 pt-5 md:px-10">
          <div className="inline-flex rounded-xl border border-line bg-white/70 p-1 shadow-[0_1px_0_rgba(0,0,0,0.03)]">
            {MODES.map((m) => {
              const disabled = m.id === "depth" ? !depth : m.id === "before" ? !photo : !shown;
              return (
                <button
                  key={m.id}
                  type="button"
                  disabled={disabled}
                  onClick={() => setMode(m.id)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${
                    mode === m.id && !disabled ? "bg-ink text-white shadow-sm" : "text-muted hover:text-ink"
                  }`}
                >
                  {m.label}
                </button>
              );
            })}
          </div>
          <EnginePill engine={engine} />
        </div>
        <Stage
          photo={photo}
          depth={depth}
          resultUrl={shown?.url}
          mode={!shown && (mode === "compare" || mode === "after") ? "before" : mode}
          busy={busy}
          busyLabel={busyLabel}
          onFiles={(f) => void addFiles(f)}
          onSample={() => void loadSample()}
        />
      </main>
    </div>
  );
}

function SectionTitle({ children }: { children: string }) {
  return <h2 className="px-0.5 text-[11px] font-semibold tracking-[0.08em] text-muted uppercase">{children}</h2>;
}

function Note({ tone, children }: { tone: "warn" | "error" | "info"; children: string }) {
  const styles = {
    warn: "border-amber-200 bg-amber-50 text-amber-900",
    error: "border-red-200 bg-red-50 text-red-900",
    info: "border-line bg-white text-muted",
  }[tone];
  return (
    <div className={`flex gap-2 rounded-xl border px-3 py-2 text-xs leading-relaxed ${styles}`}>
      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
      <span>{children}</span>
    </div>
  );
}

function EnginePill({ engine }: { engine: ReturnType<typeof useEngine>["state"] }) {
  switch (engine.status) {
    case "loading":
      return (
        <div className="inline-flex items-center gap-2 rounded-full border border-line bg-white/70 px-3 py-1.5 text-xs text-muted">
          <Loader2 className="size-3.5 animate-spin" />
          <span className="hidden sm:inline">{STAGE_LABEL[engine.stage]}…</span>
          <span className="sm:hidden">Loading…</span>
        </div>
      );
    case "ready":
      return (
        <div
          className="inline-flex items-center gap-2 rounded-full border border-line bg-white/70 px-3 py-1.5 text-xs text-muted"
          title="The original Python pipeline running in WebAssembly via Pyodide"
        >
          <span className="relative flex size-2">
            <span className="absolute inset-0 animate-ping rounded-full bg-emerald-400/60" />
            <span className="relative size-2 rounded-full bg-emerald-500" />
          </span>
          <Cpu className="size-3.5" />
          <span className="hidden sm:inline">Python engine ready · runs locally</span>
          <span className="sm:hidden">Ready</span>
        </div>
      );
    case "failed":
      return (
        <div className="inline-flex max-w-xs items-center gap-2 truncate rounded-full border border-red-200 bg-red-50 px-3 py-1.5 text-xs text-red-800">
          <AlertTriangle className="size-3.5 shrink-0" />
          Engine failed: {engine.message}
        </div>
      );
    default: {
      const unreachable: never = engine;
      return unreachable;
    }
  }
}
