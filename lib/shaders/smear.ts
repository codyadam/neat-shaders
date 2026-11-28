import type { ParamDef, ShaderDefinition } from "./registry";
import fineGrainSource from "./wgsl/fine-grain.wgsl";
import smearCompositeSource from "./wgsl/smear-composite.wgsl";
import smearDriftSource from "./wgsl/smear-drift.wgsl";
import smearFlowSource from "./wgsl/smear-flow.wgsl";
import smearToneSource from "./wgsl/smear-tone.wgsl";

type Rgb = [number, number, number];

function hex(value: string): Rgb {
  const n = Number.parseInt(value.replace("#", ""), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** The iridescent palette: warm tips, pink fringe, cyan body, electric blue core, deep ink. */
export const IRIDESCENT = {
  tip: hex("#ffc48f"),
  fringe: hex("#ff6fc4"),
  light: hex("#46c6ff"),
  sky: hex("#8d97ff"),
  core: hex("#2f5dff"),
  indigo: hex("#2414b0"),
  deep: hex("#110a3c"),
  ground: hex("#d8d7ea"),
  blush: hex("#ffd3e6"),
  magenta: hex("#ff4fb0"),
};

const float = (
  key: string,
  label: string,
  min: number,
  max: number,
  step: number,
  value: number,
  section: string,
  description?: string,
): ParamDef => ({ type: "float", key, label, min, max, step, default: value, section, description });

const color = (key: string, label: string, value: Rgb, section: string, description?: string): ParamDef => ({
  type: "color",
  key,
  label,
  default: value,
  section,
  description,
});

const MASK_PARAMS: ParamDef[] = [
  float("threshold", "Threshold", 0, 1, 0.01, 0.45, "Ink", "Darkness where the subject starts to carry ink."),
  float("softness", "Softness", 0, 0.5, 0.01, 0.18, "Ink"),
  { type: "bool", key: "invert", label: "Invert", default: false, section: "Ink", description: "Light areas carry the ink instead of dark ones." },
  float("seed", "Seed", 0, 99, 1, 7, "Ink", "Reshuffles strokes, flow and misregistration."),
];

const TRAIL_PARAMS: ParamDef[] = [
  float("angle", "Angle", -180, 180, 1, 0, "Trail", "Direction the trail drags out, in degrees. 90 is up."),
  float("trail_length", "Length", 0, 1.2, 0.01, 0.32, "Trail", "Longest trail, as a fraction of the frame height."),
  float("front_keep", "Sharp front", 0, 0.5, 0.005, 0.08, "Trail", "Depth of subject, from its leading edge, that stays unsmeared."),
  float("front_softness", "Front softness", 0, 0.3, 0.005, 0.1, "Trail"),
  float("warp", "Flow warp", 0, 3, 0.01, 1, "Trail", "How hard the curl-noise flow bends the trail."),
  float("noise_scale", "Flow scale", 0.5, 10, 0.1, 3, "Trail"),
  float("noise_stretch", "Flow stretch", 0.5, 8, 0.1, 3, "Trail", "Stretches the flow along the trail so swirls read as wisps."),
  float("spread", "Spread", 0, 1.5, 0.01, 0.3, "Trail", "Sideways scatter that feathers the trail edges."),
  float("falloff", "Falloff", 0.2, 6, 0.05, 3, "Trail", "How fast ink thins down the trail."),
  float("gain", "Gain", 0.1, 4, 0.05, 1.2, "Trail"),
  float("streak", "Streak", 0, 1, 0.01, 0, "Trail", "Keeps the peak ink instead of the average: sharper, streakier trails."),
  float("strands", "Strands", 0, 1, 0.01, 0.35, "Trail", "Splits the trail into strands along the flow."),
  float("strand_width", "Strand width", 0.002, 0.1, 0.001, 0.028, "Trail"),
  { type: "int", key: "samples", label: "Samples", min: 8, max: 128, default: 64, section: "Trail" },
  color("trail_tip", "Tip", IRIDESCENT.tip, "Trail colors"),
  color("trail_fringe", "Fringe", IRIDESCENT.fringe, "Trail colors"),
  color("trail_light", "Light", IRIDESCENT.light, "Trail colors"),
  color("trail_core", "Core", IRIDESCENT.core, "Trail colors"),
  color("trail_deep", "Deep", IRIDESCENT.deep, "Trail colors", "The densest ink, and the unsmeared silhouette."),
  float("tip_shift", "Tip shift", 0, 1, 0.01, 0.25, "Trail colors", "Shifts the ends of the trail toward the warm tip colors."),
  float("haze", "Haze", 0, 1, 0.01, 0.5, "Trail colors"),
  float("haze_radius", "Haze radius", 0.002, 0.08, 0.001, 0.02, "Trail colors"),
  float("split", "Channel split", 0, 0.03, 0.0005, 0.004, "Trail colors", "Prism fringes along the trail."),
  float("fade", "Edge fade", 0.001, 0.6, 0.005, 0.16, "Trail colors"),
  float("levels_low", "Levels low", 0, 1, 0.01, 0.01, "Trail colors"),
  float("levels_high", "Levels high", 0, 1, 0.01, 0.95, "Trail colors"),
  float("trail_cover", "Cover subject", 0, 1, 0.01, 0, "Trail colors", "How much the trail paints over the subject itself."),
];

const PRINT_PARAMS: ParamDef[] = [
  float("strokes", "Strokes", 0, 6, 0.05, 2.6, "Print", "Strokes per cell. Lower is sparser."),
  float("stroke_open", "Openness", 0, 1, 0.01, 0.3, "Print", "Skips strokes so the ground shows between marks."),
  float("stroke_width", "Width", 0.0005, 0.03, 0.0005, 0.008, "Print", "Widest point of each blade."),
  float("stroke_length", "Length", 0.01, 0.4, 0.005, 0.1, "Print"),
  float("stroke_follow", "Follow shape", 0, 1, 0.01, 0.85, "Print", "Strokes run along contours instead of the brush angle."),
  float("clustering", "Clustering", 0, 1, 0.01, 0.6, "Print", "Gathers strokes into patches with bare fabric between them."),
  float("brush_angle", "Brush angle", -180, 180, 1, 70, "Print"),
  float("dryness", "Dry brush", 0, 1, 0.01, 0.45, "Print", "Bristle gaps, and ink running out toward each stroke's tail."),
  float("line_amount", "Keyline", 0, 1, 0.01, 0.4, "Print", "Thin features print whole as fine lines; solid shapes get a contour."),
  float("line_weight", "Keyline weight", 0.5, 8, 0.1, 2.5, "Print", "Contour width in pixels at 1000px tall."),
  float("misregister", "Misregister", 0, 0.03, 0.0005, 0.005, "Print", "How far each ink layer lands off register."),
  float("underbase_amount", "Underbase", 0, 1, 0.01, 0.6, "Print", "A fatter, offset underbase copy under each stroke."),
  float("accent_amount", "Accent", 0, 1, 0.01, 0.5, "Print", "Share of accent bursts: short spokes radiating from a center."),
  color("ground", "Ground", IRIDESCENT.ground, "Inks"),
  color("underbase", "Underbase", IRIDESCENT.blush, "Inks"),
  color("ink_light", "Light ink", IRIDESCENT.sky, "Inks"),
  color("ink_core", "Core ink", IRIDESCENT.core, "Inks"),
  color("ink_deep", "Deep ink", IRIDESCENT.indigo, "Inks"),
  color("accent", "Accent", IRIDESCENT.magenta, "Inks"),
];

const FINISH_PARAMS: ParamDef[] = [
  float("fabric_amount", "Fabric", 0, 1, 0.01, 0.35, "Surface", "Knit texture the ink thins over."),
  float("fabric_scale", "Fabric scale", 0.5, 4, 0.05, 1, "Surface"),
  float("lighting", "Lighting", 0, 1, 0.01, 0.2, "Surface", "Soft window light from the upper right."),
  float("grain_amount", "Grain", 0, 0.2, 0.001, 0.03, "Surface", "Fine 1px grain, strongest in the midtones."),
  float("grain_chroma", "Grain color", 0, 1, 0.01, 0.25, "Surface"),
];

const MOTION_PARAMS: ParamDef[] = [
  { type: "bool", key: "flow_animate", label: "Flowing trail", default: false, section: "Motion", sectionCollapsed: true, description: "The curl field drifts and loops." },
  float("flow_period", "Flow loop (s)", 1, 20, 0.5, 6, "Motion"),
  { type: "bool", key: "boil", label: "Boil strokes", default: false, section: "Motion", description: "Redraws strokes a few times a second, like hand-drawn animation." },
  float("boil_fps", "Boil rate", 1, 24, 1, 6, "Motion"),
  float("wobble", "Register wobble", 0, 1, 0.01, 0.15, "Motion", "Boiling frames also jitter the misregistration."),
];

const TONE_PASSES = [
  { source: smearToneSource, constants: { tone_axis: [1, 0] } },
  { source: smearToneSource, constants: { tone_axis: [0, 1] } },
];

export const SMEAR_SHADERS: ShaderDefinition[] = [
  {
    id: "smear-print",
    name: "Smear print",
    group: "Print",
    description:
      "Dry-brush screen print in misregistered inks on a knit ground, with a curl-noise drift trail and fine grain. Five GPU passes.",
    passes: [
      ...TONE_PASSES,
      { source: smearFlowSource, constants: { has_tone: 1 } },
      { source: smearDriftSource },
      { source: smearCompositeSource },
    ],
    params: [
      float("print_amount", "Print", 0, 1, 0.01, 1, "Mix"),
      float("trail_amount", "Trail", 0, 1, 0.01, 0.7, "Mix"),
      float("source_keep", "Keep source", 0, 1, 0.01, 0, "Mix", "Shows the media under the trail when the print is off."),
      ...MASK_PARAMS,
      ...TRAIL_PARAMS,
      ...PRINT_PARAMS,
      ...FINISH_PARAMS,
      ...MOTION_PARAMS,
    ],
  },
  {
    id: "screen-print",
    name: "Screen print",
    group: "Print",
    description: "Thin, open dry-brush strokes in misregistered inks on a knit ground. Three GPU passes.",
    passes: [...TONE_PASSES, { source: smearCompositeSource, constants: { print_amount: 1, trail_amount: 0, source_keep: 0 } }],
    params: [
      ...MASK_PARAMS,
      ...PRINT_PARAMS,
      ...FINISH_PARAMS,
      ...MOTION_PARAMS.filter((p) => !p.key.startsWith("flow")),
    ],
  },
  {
    id: "drift-trail",
    name: "Drift trail",
    group: "Print",
    description: "Curl-noise flow-field smear with an iridescent ramp, prism split and haze. Three GPU passes.",
    passes: [
      { source: smearFlowSource, constants: { has_tone: 0 } },
      { source: smearDriftSource },
      { source: smearCompositeSource, constants: { print_amount: 0, trail_amount: 1 } },
    ],
    params: [
      ...MASK_PARAMS,
      float("source_keep", "Keep source", 0, 1, 0.01, 1, "Ink", "Shows the media under the trail instead of the ground color."),
      color("ground", "Ground", IRIDESCENT.ground, "Ink"),
      ...TRAIL_PARAMS,
      float("lighting", "Lighting", 0, 1, 0.01, 0, "Surface"),
      float("grain_amount", "Grain", 0, 0.2, 0.001, 0, "Surface"),
      float("grain_chroma", "Grain color", 0, 1, 0.01, 0.25, "Surface"),
      ...MOTION_PARAMS.filter((p) => p.key.startsWith("flow")),
    ],
  },
  {
    id: "fine-grain",
    name: "Fine grain",
    group: "Atmosphere",
    description: "Soft ~1px film grain that sits in the midtones, without chunky specks.",
    source: fineGrainSource,
    params: [
      { type: "float", key: "amount", label: "Amount", min: 0, max: 0.2, step: 0.001, default: 0.035 },
      { type: "float", key: "size", label: "Size", min: 1, max: 4, step: 0.05, default: 1, description: "Above 1px the grain is interpolated, never blocky." },
      { type: "float", key: "chroma", label: "Color", min: 0, max: 1, step: 0.01, default: 0.2 },
      { type: "float", key: "midtones", label: "Midtone bias", min: 0, max: 1, step: 0.01, default: 0.8, description: "Keeps deep ink and bright paper clean." },
      { type: "bool", key: "animated", label: "Animated", default: false },
    ],
  },
];
