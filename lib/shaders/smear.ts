import type { ParamDef, ShaderDefinition } from "./registry";
import fineGrainSource from "./wgsl/fine-grain.wgsl";
import smearBlurSource from "./wgsl/smear-blur.wgsl";
import smearColorSource from "./wgsl/smear-color.wgsl";
import smearFinishSource from "./wgsl/smear-finish.wgsl";
import smearFocusSource from "./wgsl/smear-focus.wgsl";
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
  float("length", "Length", 0.02, 1.5, 0.01, 0.42, "Motion", "Smear length as a fraction of the frame height."),
  float("warp", "Flow warp", 0, 3, 0.01, 0.45, "Motion", "How hard the curl-noise flow bends the smear."),
  float("noise_scale", "Flow scale", 0.5, 10, 0.1, 2.5, "Motion"),
  float("noise_stretch", "Flow stretch", 0.5, 8, 0.1, 3, "Motion", "Stretches the flow along the smear so swirls read as wisps."),
  float("drag", "Drag", 0, 1, 0.01, 0.2, "Motion", "Displaces the smeared part of the subject downstream."),

  float("transition", "Sharp until", 0, 1, 0.01, 0.4, "Sharpness", "Where along the subject, front (0) to back (1), the blur takes over."),
  float("transition_width", "Transition", 0.02, 1, 0.01, 0.7, "Sharpness", "How gradually the subject goes from sharp to smeared."),
  float("extent", "Subject reach", 0.1, 1.5, 0.01, 0.8, "Sharpness", "How far the front-to-back measure looks; about the subject's length."),
  float("front_band", "Front band", 0, 0.3, 0.005, 0.08, "Sharpness", "Width the measure looks across, so legs follow the body."),
  float("dof", "Defocus", 0, 1, 0.01, 1, "Sharpness", "Depth-of-field blur that grows with the smear."),
  float("dof_blur", "Defocus radius", 0.005, 0.3, 0.001, 0.06, "Sharpness"),

  {
    type: "select",
    key: "kernel",
    label: "Kernel",
    default: 0,
    section: "Smear",
    description: "Weighting of the motion blur along the flow.",
    options: [
      { value: 0, label: "Decay" },
      { value: 1, label: "Box" },
      { value: 2, label: "Gaussian" },
    ],
  },
  float("absorb", "Density", 0.1, 4, 0.01, 1.3, "Smear", "How quickly the smear becomes opaque."),
  float("tail_gamma", "Tail curve", 0.2, 4, 0.01, 0.6, "Smear", "Decay kernel: falloff toward the transparent tail."),
  float("tail_decay", "Tail decay", 0, 6, 0.05, 0.2, "Smear", "Extra exponential fade along the smear."),
  float("feather", "Feather", 0, 1, 0.01, 0.3, "Smear", "Each strand gets its own length, so tails taper into feathers."),
  float("strand_scale", "Strand scale", 2, 120, 0.5, 11, "Smear"),
  float("strand_opacity", "Strand layering", 0, 1, 0.01, 0.15, "Smear", "Opacity varies smoothly across strands."),
  { type: "int", key: "steps", label: "Steps", min: 8, max: 160, default: 72, section: "Smear" },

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
  float("opacity_gamma", "Opacity curve", 0.2, 3, 0.01, 0.75, "Color", "Above 1 the smear turns translucent sooner."),
  float("bleed", "Bleed", 0, 1, 0.01, 0.45, "Color", "How much of the dense smear keeps the body's own tone before the palette."),
  float("age_mix", "Map by age", 0, 1, 0.01, 0.5, "Color", "0 maps color by how thin the smear is (dense stays dark); 1 by distance down the smear."),
  float("tail_fade", "Tail fade", 0, 1, 0.01, 0.7, "Color", "Fades the far end of the smear out, so it feathers instead of stopping."),
  float("ramp_shift", "Ramp shift", -0.5, 0.5, 0.01, 0, "Color", "Slides the palette along the smear."),
  float("ramp_scale", "Ramp scale", 0.3, 3, 0.01, 1.6, "Color"),
  float("strand_hue", "Strand hue", 0, 1, 0.01, 0.4, "Color", "Strands shift along the palette, so trails differ in color."),
  float("highlight", "Highlight", 0, 1, 0.01, 0.55, "Color", "Soft glow band through the smear."),
  float("highlight_pos", "Highlight at", 0, 1, 0.01, 0.4, "Color"),
  float("blend", "Ink blend", 0, 1, 0.01, 0, "Color", "0 lays color over the ground; 1 layers it like transparent ink."),
  float("mesh_warp", "Mesh warp", 0, 1, 0.01, 0.4, "Color", "Mesh gradient: how far the control points bend."),

  color("deep", "Core", IRIDESCENT.deep, "Palette"),
  color("core", "Blue", IRIDESCENT.core, "Palette"),
  color("light", "Cyan", IRIDESCENT.light, "Palette"),
  color("glow", "Glow", IRIDESCENT.glow, "Palette"),
  color("fringe", "Fringe", IRIDESCENT.fringe, "Palette"),
  color("tip", "Tip", IRIDESCENT.tip, "Palette"),

  float("focus_amount", "Progressive blur", 0, 0.2, 0.001, 0.04, "Focus", "Largest defocus radius, reached where the focus ramp is full."),
  {
    type: "select",
    key: "focus_ramp",
    label: "Focus ramp",
    default: 0,
    section: "Focus",
    description: "What drives the progressive blur: the subject front to back, or a fixed screen gradient.",
    options: [
      { value: 0, label: "Subject" },
      { value: 1, label: "Horizontal" },
      { value: 2, label: "Diagonal" },
    ],
  },
  {
    type: "select",
    key: "focus_curve",
    label: "Focus curve",
    default: 0,
    section: "Focus",
    options: [
      { value: 0, label: "Smooth" },
      { value: 1, label: "Ease in" },
      { value: 2, label: "Late" },
    ],
  },
  float("focus_start", "Focus from", -1, 1, 0.01, -0.25, "Focus", "Screen ramps: where blur starts, along the smear from the frame centre."),
  float("focus_end", "Focus to", -1, 1.5, 0.01, 0.45, "Focus", "Screen ramps: where blur is full."),
  {
    type: "select",
    key: "focus_stage",
    label: "Blur stage",
    default: 0,
    section: "Focus",
    description: "Blur the colored image, or the smear before it is colored.",
    options: [
      { value: 0, label: "After color" },
      { value: 1, label: "Before color" },
    ],
  },

  color("ground", "Ground", IRIDESCENT.ground, "Ground"),
  float("ground_mix", "Flat ground", 0, 1, 0.01, 0, "Ground", "0 keeps the photo's backdrop; 1 replaces it with the ground color."),
  float("lighting", "Lighting", 0, 1, 0.01, 0.15, "Ground", "Soft studio falloff toward the corners."),

  float("grain_amount", "Grain", 0, 0.2, 0.001, 0.022, "Grain", "Fine 1px grain, strongest in the midtones."),
  float("grain_chroma", "Grain color", 0, 1, 0.01, 0.1, "Grain"),
];

export const SMEAR_SHADERS: ShaderDefinition[] = [
  {
    id: "iridescent-smear",
    name: "Iridescent smear",
    group: "Smear",
    description:
      "Motion smear of the photo itself: the front of a dark subject stays sharp while its back progressively smears, bleeds and defocuses along a curl-noise field, colour-mapped from the body's own tone through a navy core, electric blue, cyan and a soft glow to pink and warm feathered tips that fade to nothing, with fine grain. A progressive blur then defocuses from the sharp front to the melted rear. Eleven GPU passes, half-float in between.",
    passes: [
      { source: smearSourceSource, float: true },
      { source: smearBlurSource, constants: { blur_axis: [1, 0] }, float: true },
      { source: smearBlurSource, constants: { blur_axis: [0, 1] }, float: true },
      { source: smearFlowSource, constants: { has_tone: 1 }, float: true },
      { source: smearTraceSource, float: true },
      { source: smearFocusSource, constants: { focus_axis: [1, 0], focus_slot: 1 }, float: true },
      { source: smearFocusSource, constants: { focus_axis: [0, 1], focus_slot: 1 }, float: true },
      { source: smearColorSource, float: true },
      { source: smearFocusSource, constants: { focus_axis: [1, 0], focus_slot: 0 }, float: true },
      { source: smearFocusSource, constants: { focus_axis: [0, 1], focus_slot: 0 }, float: true },
      { source: smearFinishSource },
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
