import type { ParamDef, ShaderDefinition } from "./registry";
import fineGrainSource from "./wgsl/fine-grain.wgsl";
import smearBlurSource from "./wgsl/smear-blur.wgsl";
import smearColorSource from "./wgsl/smear-color.wgsl";
import smearFlowSource from "./wgsl/smear-flow.wgsl";
import smearSourceSource from "./wgsl/smear-source.wgsl";
import smearTraceSource from "./wgsl/smear-trace.wgsl";

type Rgb = [number, number, number];

function hex(value: string): Rgb {
  const n = Number.parseInt(value.replace("#", ""), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** Navy-black core, electric blue, cyan, white-cyan glow, pink fringe, warm tip, on a cool pale ground. */
export const IRIDESCENT = {
  deep: hex("#090822"),
  core: hex("#2a35f0"),
  light: hex("#3f9dff"),
  glow: hex("#bfe9ff"),
  fringe: hex("#ff5cc8"),
  tip: hex("#ffb27a"),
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
  float("seed", "Seed", 0, 99, 1, 7, "Mask"),

  float("angle", "Angle", -180, 180, 1, 0, "Motion", "Direction the smear drags out, in degrees. 90 is up."),
  float("length", "Length", 0.02, 1.5, 0.01, 0.55, "Motion", "Smear length as a fraction of the frame height."),
  float("front_keep", "Sharp front", 0, 0.6, 0.005, 0.12, "Motion", "Depth of subject from its leading edge that stays sharp."),
  float("front_softness", "Front softness", 0, 0.4, 0.005, 0.12, "Motion"),
  float("front_band", "Front band", 0, 0.3, 0.005, 0.08, "Motion", "Width the sharp-front test looks across, so legs follow the body."),
  float("warp", "Flow warp", 0, 3, 0.01, 0.7, "Motion", "How hard the curl-noise flow bends the smear."),
  float("noise_scale", "Flow scale", 0.5, 10, 0.1, 2.5, "Motion"),
  float("noise_stretch", "Flow stretch", 0.5, 8, 0.1, 3, "Motion", "Stretches the flow along the smear so swirls read as wisps."),
  float("aura", "Aura", 0, 1, 0.01, 0, "Motion", "Pushes the smear outward from the silhouette instead of along one direction."),

  {
    type: "select",
    key: "gradient_mode",
    label: "Gradient",
    default: 1,
    section: "Gradient",
    description: "How the smear builds its gradient.",
    options: [
      { value: 0, label: "Distance along flow" },
      { value: 1, label: "Decay sum" },
      { value: 2, label: "Blur stack" },
    ],
  },
  float("absorb", "Density", 0.1, 4, 0.01, 1, "Gradient", "How quickly the smear becomes opaque near the body."),
  float("tail_gamma", "Tail curve", 0.2, 4, 0.01, 0.9, "Gradient", "Opacity falloff toward the transparent tail."),
  float("tail_decay", "Tail decay", 0, 6, 0.05, 0.4, "Gradient", "Extra exponential fade along the smear."),
  float("tail_blur", "Tail blur", 0.005, 0.3, 0.001, 0.08, "Gradient", "Blur the smear reaches at its tail."),
  float("body_soft", "Body softness", 0, 1, 0.01, 0.6, "Gradient", "Blur already present right behind the body, so the smeared silhouette dissolves."),
  float("multiscale", "Defocus", 0, 1, 0.01, 0.85, "Gradient", "Blends from the sharp body to the tail blur down the smear."),
  float("feather", "Feather", 0, 1, 0.01, 0.55, "Gradient", "Each strand gets its own length, so tails taper into feathers."),
  float("strand_scale", "Strand scale", 2, 120, 0.5, 11, "Gradient"),
  float("strand_opacity", "Strand layering", 0, 1, 0.01, 0.25, "Gradient", "Opacity varies smoothly across strands."),
  { type: "int", key: "steps", label: "Steps", min: 8, max: 160, default: 72, section: "Gradient" },

  {
    type: "select",
    key: "color_mode",
    label: "Color map",
    default: 0,
    section: "Color",
    options: [
      { value: 0, label: "Ramp" },
      { value: 1, label: "Mesh gradient" },
      { value: 2, label: "Duotone" },
    ],
  },
  float("trail_amount", "Amount", 0, 1, 0.01, 1, "Color"),
  float("opacity_gamma", "Opacity curve", 0.2, 3, 0.01, 1, "Color", "Above 1 the smear turns translucent sooner."),
  float("ramp_shift", "Ramp shift", -0.5, 0.5, 0.01, 0, "Color", "Slides the palette along the smear."),
  float("ramp_scale", "Ramp scale", 0.3, 3, 0.01, 1.2, "Color"),
  float("strand_hue", "Strand hue", 0, 1, 0.01, 0.25, "Color", "Strands shift along the palette, so trails differ in color."),
  float("highlight", "Highlight", 0, 1, 0.01, 0.45, "Color", "Soft glow band through the smear."),
  float("highlight_pos", "Highlight at", 0, 1, 0.01, 0.4, "Color"),
  float("blend", "Ink blend", 0, 1, 0.01, 0, "Color", "0 lays color over the ground; 1 layers it like transparent ink."),
  float("mesh_motion", "Mesh drift", 0, 1, 0.01, 0.4, "Color", "Mesh gradient: how far the control points wander."),

  color("deep", "Core", IRIDESCENT.deep, "Palette"),
  color("core", "Blue", IRIDESCENT.core, "Palette"),
  color("light", "Cyan", IRIDESCENT.light, "Palette"),
  color("glow", "Glow", IRIDESCENT.glow, "Palette"),
  color("fringe", "Fringe", IRIDESCENT.fringe, "Palette"),
  color("tip", "Tip", IRIDESCENT.tip, "Palette"),

  float("subject_keep", "Sharp subject", 0, 1, 0.01, 1, "Subject & ground", "Keeps the unsmeared part of the subject photographic."),
  float("source_keep", "Keep photo", 0, 1, 0.01, 1, "Subject & ground", "Shows the media under the smear instead of a flat ground."),
  color("ground", "Ground", IRIDESCENT.ground, "Subject & ground"),
  float("lighting", "Lighting", 0, 1, 0.01, 0.15, "Subject & ground", "Soft studio falloff toward the corners."),

  float("grain_amount", "Grain", 0, 0.2, 0.001, 0.022, "Grain", "Fine 1px grain, strongest in the midtones."),
  float("grain_chroma", "Grain color", 0, 1, 0.01, 0.1, "Grain"),
  toggle("grain_animate", "Animated grain", false, "Grain"),

  toggle("flow_animate", "Flowing", false, "Animation", "The flow and strands drift and loop; the mesh follows."),
  float("flow_period", "Loop (s)", 1, 20, 0.5, 4, "Animation"),
];

export const SMEAR_SHADERS: ShaderDefinition[] = [
  {
    id: "iridescent-smear",
    name: "Iridescent smear",
    group: "Smear",
    description:
      "Motion smear off a dark silhouette: the front stays sharp while the body drags along a curl-noise field into one continuous gradient, from a navy core through electric blue, cyan and a soft glow to pink and warm feathered tips that fade to nothing, with fine grain. Six GPU passes, half-float in between.",
    passes: [
      { source: smearSourceSource, float: true },
      { source: smearBlurSource, constants: { blur_axis: [1, 0] }, float: true },
      { source: smearBlurSource, constants: { blur_axis: [0, 1] }, float: true },
      { source: smearFlowSource, constants: { has_tone: 1 }, float: true },
      { source: smearTraceSource, float: true },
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
