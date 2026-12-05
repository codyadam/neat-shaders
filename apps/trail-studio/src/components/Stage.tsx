import { ImageUp, Sparkles } from "lucide-react";
import { useCallback, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { ImageInput } from "../lib/images";

export type ViewMode = "compare" | "after" | "before" | "depth";

type Props = {
  photo?: ImageInput;
  depth?: ImageInput;
  resultUrl?: string;
  mode: ViewMode;
  busy: boolean;
  busyLabel: string;
  onFiles: (files: File[]) => void;
  onSample: () => void;
};

export function Stage({ photo, depth, resultUrl, mode, busy, busyLabel, onFiles, onSample }: Props) {
  const [over, setOver] = useState(false);
  const aspect = photo ? photo.width / photo.height : depth ? depth.width / depth.height : 16 / 9;

  let content: ReactNode;
  if (!photo && !depth) {
    content = <EmptyState onSample={onSample} />;
  } else {
    const before = mode === "depth" ? depth?.url : photo?.url;
    content = (
      <div
        className="relative overflow-hidden rounded-2xl bg-white shadow-[0_30px_60px_-30px_rgba(20,20,40,0.35)] ring-1 ring-black/5"
        style={{ width: `min(100cqw, calc(100cqh * ${aspect}))`, aspectRatio: `${aspect}` }}
      >
        {mode === "compare" && resultUrl && before ? (
          <CompareSlider before={before} after={resultUrl} />
        ) : (
          <SingleView
            url={mode === "after" ? (resultUrl ?? photo?.url) : before}
            label={mode === "after" ? (resultUrl ? "After" : "Not rendered yet") : mode === "depth" ? "Depth" : "Before"}
            dim={mode === "after" && !resultUrl}
          />
        )}
        {busy && (
          <div className="absolute inset-0 flex items-end justify-center bg-white/25 p-5 backdrop-blur-[2px]">
            <div className="shimmer relative overflow-hidden rounded-full bg-ink/85 px-4 py-2 text-xs font-medium text-white shadow-lg">
              {busyLabel}
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      className="relative flex min-h-0 flex-1 items-center justify-center p-6 [container-type:size] md:p-10"
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const files = [...e.dataTransfer.files].filter((f) => f.type.startsWith("image/"));
        if (files.length) onFiles(files);
      }}
    >
      {content}
      {over && (
        <div className="pointer-events-none absolute inset-3 flex items-center justify-center rounded-3xl border-2 border-dashed border-cobalt/60 bg-cobalt/5 backdrop-blur-sm">
          <div className="rounded-full bg-white px-4 py-2 text-sm font-medium shadow">
            Drop a photo, a depth map, or both
          </div>
        </div>
      )}
    </div>
  );
}

function SingleView({ url, label, dim }: { url?: string; label: string; dim?: boolean }) {
  return (
    <>
      {url && <img src={url} alt={label} className={`size-full object-cover ${dim ? "opacity-40 grayscale" : ""}`} />}
      <Tag className="left-3">{label}</Tag>
    </>
  );
}

function CompareSlider({ before, after }: { before: string; after: string }) {
  const [pos, setPos] = useState(50);
  const ref = useRef<HTMLDivElement>(null);
  const move = useCallback((clientX: number) => {
    const r = ref.current?.getBoundingClientRect();
    if (r) setPos(Math.min(100, Math.max(0, ((clientX - r.left) / r.width) * 100)));
  }, []);

  return (
    <div
      ref={ref}
      className="absolute inset-0 cursor-ew-resize touch-none select-none"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        move(e.clientX);
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) move(e.clientX);
      }}
    >
      <img src={before} alt="Before" draggable={false} className="absolute inset-0 size-full object-cover" />
      <img
        src={after}
        alt="After"
        draggable={false}
        className="absolute inset-0 size-full object-cover"
        style={{ clipPath: `inset(0 0 0 ${pos}%)` }}
      />
      <Tag className="left-3" style={{ opacity: pos > 12 ? 1 : 0 }}>
        Before
      </Tag>
      <Tag className="right-3" style={{ opacity: pos < 88 ? 1 : 0 }}>
        After
      </Tag>
      <div className="absolute inset-y-0 w-px bg-white shadow-[0_0_0_1px_rgba(0,0,0,0.08)]" style={{ left: `${pos}%` }}>
        <div
          role="slider"
          tabIndex={0}
          aria-label="Compare before and after"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(pos)}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft") setPos((p) => Math.max(0, p - 4));
            if (e.key === "ArrowRight") setPos((p) => Math.min(100, p + 4));
          }}
          className="absolute top-1/2 left-1/2 flex h-9 w-9 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-white shadow-[0_4px_16px_rgba(0,0,0,0.25)] ring-1 ring-black/5 outline-none focus-visible:ring-4 focus-visible:ring-cobalt/40"
        >
          <svg viewBox="0 0 20 20" className="size-4 text-ink" fill="currentColor" aria-hidden>
            <path d="M7.5 5 3 10l4.5 5V5Zm5 0v10L17 10l-4.5-5Z" />
          </svg>
        </div>
      </div>
    </div>
  );
}

function Tag({ children, className = "", style }: { children: ReactNode; className?: string; style?: CSSProperties }) {
  return (
    <span
      style={style}
      className={`pointer-events-none absolute top-3 rounded-full bg-black/45 px-2.5 py-1 text-[11px] font-medium tracking-wide text-white backdrop-blur-md transition-opacity ${className}`}
    >
      {children}
    </span>
  );
}

function EmptyState({ onSample }: { onSample: () => void }) {
  return (
    <div className="flex max-w-md flex-col items-center text-center">
      <div className="relative mb-6 h-28 w-48">
        <div className="brand-gradient absolute inset-x-6 top-6 h-14 rounded-full opacity-70 blur-2xl" />
        <div className="absolute inset-0 flex items-center justify-center">
          <div className="flex size-16 items-center justify-center rounded-2xl bg-white shadow-[0_12px_30px_-10px_rgba(20,20,40,0.35)] ring-1 ring-black/5">
            <ImageUp className="size-7 text-ink" strokeWidth={1.6} />
          </div>
        </div>
      </div>
      <h2 className="text-xl font-semibold tracking-tight">Drop a photo and its depth map</h2>
      <p className="mt-2 text-sm leading-relaxed text-muted">
        The subject keeps its leading edge sharp while chromatic dye trails stream off behind it. Drop both files
        here at once, or add them one at a time on the left.
      </p>
      <button
        type="button"
        onClick={onSample}
        className="mt-6 inline-flex items-center gap-2 rounded-full bg-ink px-4 py-2.5 text-sm font-medium text-white shadow-[0_8px_20px_-8px_rgba(20,20,30,0.6)] transition hover:bg-black disabled:opacity-50"
      >
        <Sparkles className="size-4" />
        Try the sample cat
      </button>
    </div>
  );
}
