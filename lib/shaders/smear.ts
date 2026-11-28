import type { ParamDef, ShaderDefinition } from "./registry";
import fineGrainSource from "./wgsl/fine-grain.wgsl";
import smearColorSource from "./wgsl/smear-color.wgsl";
import smearFlowSource from "./wgsl/smear-flow.wgsl";
import smearSourceSource from "./wgsl/smear-source.wgsl";
import smearToneSource from "./wgsl/smear-tone.wgsl";
import smearTraceSource from "./wgsl/smear-trace.wgsl";

type Rgb = [number, number, number];

function hex(value: string): Rgb {
  const n = Number.parseInt(value.replace("#", ""), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** Navy-black core, electric blue, cyan, magenta fringe, warm tip, on a cool pale ground. */
export const IRIDESCENT = {
  deep: hex("#0b0a2e"),
  core: hex("#2236ff"),
  light: hex("#38b6ff"),
  fringe: hex("#ff4fd0"),
  tip: hex("#ffab6b"),
  ground: hex("#d7d8e8"),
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

const toggle = (key: string, label: string, value: boolean, section: string, description?: string): ParamDef => ({
  type: "bool",
  key,
  label,
  default: value,
  section,
  description,
});

const SMEAR_PARAMS: ParamDef[] = [
  float("threshold", "Threshold", 0, 1, 0.01, 0.45, "Mask", "Darkness where the subject starts."),
  float("softness", "Softness", 0, 0.5, 0.01, 0.18, "Mask"),
  toggle("invert", "Invert", false, "Mask", "Light subjects on a dark ground."),
  float("mask_blur", "Body blur", 0.002, 0.2, 0.001, 0.03, "Mask", "Soft body used for the aura field and depth blur."),
  float("seed", "Seed", 0, 99, 1, 7, "Mask"),

  float("angle", "Angle", -180, 180, 1, 0, "Motion field", "Direction the smear drags out, in degrees. 90 is up."),
  float("length", "Length", 0, 1.5, 0.01, 0.45, "Motion field", "Longest smear, as a fraction of the frame height."),
  float("front_keep", "Sharp front", 0, 0.6, 0.005, 0.12, "Motion field", "Depth of subject from its leading edge that stays sharp."),
  float("front_softness", "Front softness", 0, 0.4, 0.005, 0.1, "Motion field"),
  float("front_band", "Front band", 0, 0.3, 0.005, 0.08, "Motion field", "Width the sharp-front test looks across, so legs follow the body."),
  float("warp", "Flow warp", 0, 3, 0.01, 0.6, "Motion field", "How hard the curl-noise flow bends the smear."),
  float("noise_scale", "Flow scale", 0.5, 10, 0.1, 2.5, "Motion field"),
  float("noise_stretch", "Flow stretch", 0.5, 8, 0.1, 3, "Motion field", "Stretches the flow along the smear so swirls read as wisps."),
  float("aura", "Aura", 0, 1, 0.01, 0, "Motion field", "Pushes the smear outward from the silhouette instead of along one direction."),

  float("cone", "Spread", 0, 1.5, 0.01, 0.35, "Blur", "Sideways spread that grows down the smear."),
  float("dof", "Defocus", 0, 1, 0.01, 0.12, "Blur", "Disc blur that grows down the smear."),
  float("edge_blur", "Rim blur", 0, 0.1, 0.001, 0.008, "Blur", "Depth-of-field from the mask: the rim of the body defocuses."),
  float("falloff", "Falloff", 0, 8, 0.05, 2.2, "Blur", "How fast the smear thins toward its tips."),
  float("gain", "Gain", 0.1, 4, 0.05, 1, "Blur"),
  float("strands", "Strands", 0, 1, 0.01, 0.6, "Blur", "Fibrous streaks along the smear, stronger toward the tips."),
  float("strand_scale", "Strand scale", 5, 200, 1, 35, "Blur"),
  float("streak", "Streak", 0, 1, 0.01, 0, "Blur", "Keeps peak ink instead of the average: streakier."),
  { type: "int", key: "samples", label: "Samples", min: 8, max: 160, default: 96, section: "Blur" },
  toggle("noise_animate", "Living blur", false, "Blur", "Re-rolls the blur jitter every frame, like film."),

  {
    type: "select",
    key: "color_mode",
    label: "Color map",
    default: 0,
    section: "Color",
    options: [
      { value: 0, label: "Ramp" },
      { value: 1, label: "Thin film" },
      { value: 2, label: "Mesh gradient" },
      { value: 3, label: "Mono" },
      { value: 4, label: "Spectral" },
    ],
  },
  {
    type: "select",
    key: "spectral_order",
    label: "Spectral tips",
    default: 0,
    section: "Color",
    enabledWhen: { key: "color_mode", equals: 4 },
    description: "Which channel's smear runs longest, and so colors the tips.",
    options: [
      { value: 0, label: "Magenta" },
      { value: 1, label: "Cyan" },
      { value: 2, label: "Warm" },
    ],
  },
  { ...float("spectral_spread", "Spectral spread", 0, 1, 0.01, 0.6, "Color", "How much shorter the other channels' smears are."), enabledWhen: { key: "color_mode", equals: 4 } },
  { ...float("absorb", "Absorb", 0.5, 12, 0.05, 5, "Color", "Spectral: ink strength; higher is a blacker core."), enabledWhen: { key: "color_mode", equals: 4 } },
  float("trail_amount", "Amount", 0, 1, 0.01, 1, "Color"),
  float("ramp_gamma", "Density curve", 0.2, 3, 0.01, 0.8, "Color", "Below 1 the core darkens sooner."),
  float("tip_shift", "Warm tips", 0, 1.5, 0.01, 0.8, "Color", "Older ink leaks toward the fringe and tip colors."),
  float("side_shift", "Warm rim", -1.5, 1.5, 0.01, 0.6, "Color", "One edge of the smear leans warmer."),
  float("warm_patches", "Warm patches", 0, 2, 0.01, 0.6, "Color", "Soft patches of warm light stretched along the smear."),
  float("fade", "Edge fade", 0.005, 0.8, 0.005, 0.3, "Color"),
  float("film_freq", "Film cycles", 0.2, 6, 0.05, 1.2, "Color", "Thin film: palette cycles across the density range."),
  float("mesh_motion", "Mesh drift", 0, 1, 0.01, 0.4, "Color", "Mesh gradient: how far the control points wander."),
  float("hue_speed", "Hue drift", -2, 2, 0.05, 0, "Color", "Thin film: palette turns per loop."),

  color("deep", "Core", IRIDESCENT.deep, "Palette"),
  color("core", "Blue", IRIDESCENT.core, "Palette"),
  color("light", "Cyan", IRIDESCENT.light, "Palette"),
  color("fringe", "Fringe", IRIDESCENT.fringe, "Palette"),
  color("tip", "Tip", IRIDESCENT.tip, "Palette"),

  float("subject_keep", "Sharp subject", 0, 1, 0.01, 1, "Subject & ground", "Keeps the unsmeared part of the subject photographic."),
  float("subject_tint", "Subject tint", 0, 1, 0.01, 0, "Subject & ground", "Pulls the sharp subject toward the core color."),
  float("source_keep", "Keep photo", 0, 1, 0.01, 1, "Subject & ground", "Shows the media under the smear instead of a flat ground."),
  color("ground", "Ground", IRIDESCENT.ground, "Subject & ground"),
  float("lighting", "Lighting", 0, 1, 0.01, 0.15, "Subject & ground", "Soft studio falloff toward the corners."),

  float("grain_amount", "Grain", 0, 0.2, 0.001, 0.03, "Grain", "Fine 1px grain, strongest in the midtones."),
  float("grain_chroma", "Grain color", 0, 1, 0.01, 0.15, "Grain"),
  toggle("grain_animate", "Animated grain", false, "Grain"),

  toggle("flow_animate", "Flowing", false, "Animation", "The flow drifts and loops; mesh and film colors follow."),
  float("flow_period", "Loop (s)", 1, 20, 0.5, 4, "Animation"),
];

export const SMEAR_SHADERS: ShaderDefinition[] = [
  {
    id: "iridescent-smear",
    name: "Iridescent smear",
    group: "Smear",
    description:
      "Motion smear off a dark silhouette: the front stays sharp while the body drags into a soft, widening blur along a curl-noise field, gradient-mapped from a navy core through electric blue and cyan to pink and warm fringes, with fine grain. Six GPU passes.",
    passes: [
      { source: smearToneSource, constants: { tone_axis: [1, 0] } },
      { source: smearToneSource, constants: { tone_axis: [0, 1] } },
      { source: smearFlowSource, constants: { has_tone: 1 } },
      { source: smearSourceSource },
      { source: smearTraceSource },
      { source: smearColorSource },
    ],
    params: SMEAR_PARAMS,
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
