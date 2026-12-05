// Colour presets for the motion-trail shader, ported from trail.PALETTES. Palettes only change dye
// colour: each species ("core" body ghosts, "cyan" rising top plume, "orange" front undersides,
// "pink" rear undersides) eases through its ramp of (density, colour) stops.

type Rgb = [number, number, number];
type Ramp = [number, Rgb][];

export const TRAIL_SPECIES = ["core", "cyan", "orange", "pink"] as const;
type Species = (typeof TRAIL_SPECIES)[number];

interface TrailPalette {
  id: string;
  label: string;
  ramps: Record<Species, Ramp>;
  tint?: Partial<Record<Species, number>>;
}

/** Overlap-mix weight per species unless a palette overrides it. */
export const TRAIL_TINT: Record<Species, number> = { core: 1.0, cyan: 0.6, orange: 0.9, pink: 1.0 };

const rgb = (r: number, g: number, b: number): Rgb => [r / 255, g / 255, b / 255];

const WAVE = {
  cobalt: rgb(35, 80, 240),
  royal: rgb(25, 28, 150),
  navy: rgb(14, 14, 70),
  violet: rgb(110, 70, 200),
  lavender: rgb(140, 125, 222),
  red: rgb(245, 75, 80),
  coral: rgb(250, 140, 115),
  peach: rgb(238, 185, 155),
  cream: rgb(242, 222, 190),
  champagne: rgb(225, 198, 155),
};

const CONTRAST = { ...WAVE, cobalt: rgb(20, 60, 245), red: rgb(255, 85, 40), orange: rgb(255, 135, 55) };

/** In trail.PALETTES order; the select value is the index. */
export const TRAIL_PALETTES: TrailPalette[] = [
  {
    id: "waves-cream",
    label: "Waves cream",
    ramps: {
      core: [[0.4, WAVE.lavender], [1.6, WAVE.cobalt], [4.6, WAVE.royal]],
      cyan: [[0.2, WAVE.champagne], [1.0, WAVE.lavender]],
      orange: [[0.3, WAVE.peach], [1.6, WAVE.coral], [3.0, WAVE.red]],
      pink: [[0.3, WAVE.cream], [1.6, WAVE.peach], [3.0, WAVE.coral]],
    },
    tint: { orange: 1.2, pink: 1.4 },
  },
  {
    id: "waves-faithful",
    label: "Waves faithful",
    ramps: {
      core: [[1.6, WAVE.cobalt], [4.6, WAVE.royal]],
      cyan: [[0.0, WAVE.violet]],
      orange: [[0.0, WAVE.red]],
      pink: [[0.0, WAVE.coral]],
    },
  },
  {
    id: "waves-banded",
    label: "Waves banded",
    ramps: {
      core: [[1.0, WAVE.violet], [2.4, WAVE.royal], [4.6, WAVE.navy]],
      cyan: [[0.0, WAVE.cobalt]],
      orange: [[0.0, WAVE.red]],
      pink: [[0.3, WAVE.peach], [1.5, WAVE.coral]],
    },
    tint: { cyan: 0.9 },
  },
  {
    id: "waves-contrast",
    label: "Waves contrast",
    ramps: {
      core: [[1.6, CONTRAST.cobalt], [4.6, CONTRAST.navy]],
      cyan: [[0.0, CONTRAST.cobalt]],
      orange: [[0.0, CONTRAST.red]],
      pink: [[0.0, CONTRAST.orange]],
    },
    tint: { orange: 1.1, pink: 1.1 },
  },
  {
    id: "original",
    label: "Original",
    ramps: {
      core: [[1.6, [0.24, 0.16, 1.0]], [4.6, [0.07, 0.04, 0.3]]],
      cyan: [[0.0, [0.22, 0.58, 1.0]]],
      orange: [[0.0, [1.0, 0.5, 0.16]]],
      pink: [[0.0, [1.0, 0.36, 0.62]]],
    },
  },
];

export const TRAIL_PALETTE_OPTIONS = TRAIL_PALETTES.map((p, value) => ({ value, label: p.label }));

const MAX_STOPS = 3;

/**
 * Uniforms for `trail-composite.wgsl`: `ramp{species * 3 + i}` = (rgb, density) of stop i,
 * `ramp_n` = stop count per species, `tint` = overlap weight per species.
 */
export function trailPaletteUniforms(index: number): Record<string, number[]> {
  const pal = TRAIL_PALETTES[index] ?? TRAIL_PALETTES[0];
  const out: Record<string, number[]> = {};
  const counts: number[] = [];
  const tint: number[] = [];
  TRAIL_SPECIES.forEach((k, s) => {
    const ramp = pal.ramps[k];
    counts.push(ramp.length);
    tint.push(pal.tint?.[k] ?? TRAIL_TINT[k]);
    for (let i = 0; i < MAX_STOPS; i++) {
      const [d, c] = ramp[Math.min(i, ramp.length - 1)];
      out[`ramp${s * MAX_STOPS + i}`] = [c[0], c[1], c[2], d];
    }
  });
  return { ...out, ramp_n: counts, tint };
}
