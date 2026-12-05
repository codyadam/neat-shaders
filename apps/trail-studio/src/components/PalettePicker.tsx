import { Check } from "lucide-react";
import type { Preset } from "../engine/protocol";
import { paletteCopy, speciesColors, swatchGradient } from "../lib/palettes";

type Props = {
  presets: Preset[];
  value: string;
  defaultPalette: string;
  rendered: Set<string>;
  disabled?: boolean;
  onChange: (name: string) => void;
};

export function PalettePicker({ presets, value, defaultPalette, rendered, disabled, onChange }: Props) {
  return (
    <div role="radiogroup" aria-label="Palette" className="grid grid-cols-1 gap-1.5">
      {presets.map((p) => {
        const copy = paletteCopy(p.name);
        const active = p.name === value;
        return (
          <button
            key={p.name}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={disabled}
            onClick={() => onChange(p.name)}
            className={`group flex items-center gap-3 rounded-xl border p-2 text-left transition disabled:cursor-not-allowed disabled:opacity-60 ${
              active
                ? "border-ink/80 bg-white shadow-[0_1px_0_rgba(0,0,0,0.04),0_6px_18px_-8px_rgba(20,20,30,0.25)]"
                : "border-transparent hover:border-line hover:bg-white/70"
            }`}
          >
            <div className="relative h-9 w-14 shrink-0 overflow-hidden rounded-lg ring-1 ring-black/5">
              <div className="absolute inset-0" style={{ background: swatchGradient(p) }} />
              <div className="absolute inset-x-1 bottom-1 flex gap-0.5">
                {speciesColors(p).map((c, i) => (
                  <span key={i} className="h-1 flex-1 rounded-full ring-1 ring-white/60" style={{ background: c }} />
                ))}
              </div>
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 text-[13px] font-medium">
                {copy.label}
                {p.name === defaultPalette && (
                  <span className="rounded-full bg-cream/70 px-1.5 py-px text-[10px] font-medium text-[#8a6a3a]">
                    Default
                  </span>
                )}
                {rendered.has(p.name) && !active && (
                  <span className="size-1.5 rounded-full bg-emerald-500/80" title="Rendered" />
                )}
              </div>
              <div className="truncate text-xs text-muted">{copy.blurb}</div>
            </div>
            <div
              className={`flex size-5 shrink-0 items-center justify-center rounded-full transition ${
                active ? "bg-ink text-white" : "text-transparent"
              }`}
            >
              <Check className="size-3" strokeWidth={3} />
            </div>
          </button>
        );
      })}
    </div>
  );
}
