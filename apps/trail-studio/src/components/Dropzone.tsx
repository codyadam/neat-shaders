import { X } from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";
import { ACCEPT, type ImageInput } from "../lib/images";

type Props = {
  step: number;
  label: string;
  hint: string;
  icon: ReactNode;
  value?: ImageInput;
  onFiles: (files: File[]) => void;
  onClear: () => void;
};

export function Dropzone({ step, label, hint, icon, value, onFiles, onClear }: Props) {
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setOver(false);
        const files = [...e.dataTransfer.files].filter((f) => f.type.startsWith("image/"));
        if (files.length) onFiles(files);
      }}
      className={`group relative flex items-center gap-3 rounded-2xl border p-2.5 transition ${
        over
          ? "border-cobalt bg-cobalt/5 ring-4 ring-cobalt/10"
          : value
            ? "border-line bg-white"
            : "border-dashed border-[#d6d2c9] bg-white/60 hover:border-[#bdb8ad] hover:bg-white"
      }`}
    >
      <label htmlFor={inputId} className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
        <div className="relative size-14 shrink-0 overflow-hidden rounded-xl bg-canvas">
          {value ? (
            <img src={value.url} alt="" className="size-full object-cover" />
          ) : (
            <div className="flex size-full items-center justify-center text-muted transition group-hover:text-ink">
              {icon}
            </div>
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-[13px] font-medium">
            <span className="flex size-4 items-center justify-center rounded-full bg-ink text-[10px] font-semibold text-white">
              {step}
            </span>
            {label}
          </div>
          <div className="mt-0.5 truncate text-xs text-muted">
            {value ? (
              <>
                <span className="text-ink/80">{value.name}</span>
                <span className="mx-1.5 text-line">•</span>
                <span className="font-mono text-[11px]">
                  {value.width}×{value.height}
                </span>
              </>
            ) : (
              hint
            )}
          </div>
        </div>
      </label>
      {value && (
        <button
          type="button"
          onClick={onClear}
          aria-label={`Remove ${label.toLowerCase()}`}
          className="rounded-lg p-1.5 text-muted transition hover:bg-canvas hover:text-ink"
        >
          <X className="size-4" />
        </button>
      )}
      <input
        id={inputId}
        ref={input}
        type="file"
        accept={ACCEPT}
        className="sr-only"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          if (files.length) onFiles(files);
          if (input.current) input.current.value = "";
        }}
      />
    </div>
  );
}
