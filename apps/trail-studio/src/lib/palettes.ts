import type { Preset, Species } from "../engine/protocol";

const COPY: Record<string, { label: string; blurb: string }> = {
  "waves-cream": { label: "Cream", blurb: "Soft and warm, with peach haze and a champagne halo" },
  "waves-faithful": { label: "Faithful", blurb: "Cobalt ghosts, a violet plume and red legs" },
  "waves-banded": { label: "Banded", blurb: "Electric-blue band over a purple mass, red below" },
  "waves-contrast": { label: "Contrast", blurb: "Pure cobalt against red-orange" },
  original: { label: "Original", blurb: "The first look: indigo core, sky-blue and neon warm accents" },
};

export function paletteCopy(name: string) {
  return COPY[name] ?? { label: name, blurb: "Custom preset" };
}

const ORDER: Species[] = ["pink", "orange", "core", "cyan"];

/** A left-to-right swatch: warm undersides fading into the body and plume. */
export function swatchGradient(preset: Preset): string {
  const colors = ORDER.flatMap((s) => preset.species[s]?.map((r) => r.color) ?? []);
  const unique = colors.filter((c, i) => c !== colors[i - 1]);
  return `linear-gradient(100deg, ${unique.join(", ")})`;
}

export function speciesColors(preset: Preset): string[] {
  return ORDER.map((s) => preset.species[s]?.at(-1)?.color ?? "#000");
}
