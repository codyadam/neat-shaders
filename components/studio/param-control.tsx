"use client";

import * as React from "react";
import { ColorControl, DialPad, SelectControl, Slider, TextControl, Toggle } from "dialkit";
import { Input } from "@/components/ui/input";
import { AssetPicker } from "@/components/studio/asset-picker";
import { ColorRangeControl } from "@/components/studio/color-range-control";
import { CurveEditor } from "@/components/studio/curve-editor";
import { normalizeColorRange, normalizeCurve, type ColorRangeValue, type CurvePoint } from "@/lib/shaders/param-values";
import type { ParamDef, ParamValue } from "@/lib/shaders/registry";
import type { Asset } from "@/lib/types";
import { cn } from "@/lib/utils";

interface ParamControlProps {
  def: ParamDef;
  value: ParamValue;
  onChange: (value: ParamValue) => void;
  disabled?: boolean;
  /** Choices for `asset` params. */
  assets?: readonly Asset[];
  /** The edited frame's own media, offered as a suggestion by `asset` params. */
  frameAssetId?: string;
  /** Import a file for an `asset` param; resolves to the new asset id. */
  onImportAsset?: () => Promise<string | null>;
  importDisabled?: boolean;
}

function decimalsFor(step: number): number {
  if (step >= 1) return 0;
  return Math.min(6, Math.ceil(-Math.log10(step)));
}

/** Numeric input that commits on blur/Enter, styled to match DialKit surfaces. */
export function NumberField({
  value,
  onChange,
  min,
  max,
  step,
  className,
  id,
  suffix,
  disabled,
}: {
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  className?: string;
  id?: string;
  suffix?: string;
  disabled?: boolean;
}) {
  const decimals = decimalsFor(step ?? 1);
  const format = (v: number) => {
    if (!Number.isFinite(v)) return "";
    const fixed = v.toFixed(decimals);
    return fixed.includes(".") ? fixed.replace(/0+$/, "").replace(/\.$/, "") : fixed;
  };
  const [text, setText] = React.useState(format(value));
  const [focused, setFocused] = React.useState(false);
  const [syncedValue, setSyncedValue] = React.useState(value);

  if (value !== syncedValue) {
    setSyncedValue(value);
    if (!focused) setText(format(value));
  }

  const commit = () => {
    const n = Number.parseFloat(text);
    if (Number.isFinite(n)) {
      let v = n;
      if (min !== undefined) v = Math.max(min, v);
      if (max !== undefined) v = Math.min(max, v);
      onChange(v);
      setText(format(v));
    } else {
      setText(format(value));
    }
  };

  return (
    <div className={cn("relative", className)}>
      <Input
        id={id}
        type="text"
        inputMode="decimal"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          commit();
        }}
        onKeyDown={(e) => {
          if (disabled) return;
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            const delta = (step ?? 1) * (e.shiftKey ? 10 : 1) * (e.key === "ArrowUp" ? 1 : -1);
            let v = value + delta;
            if (min !== undefined) v = Math.max(min, v);
            if (max !== undefined) v = Math.min(max, v);
            onChange(Number(v.toFixed(6)));
          }
        }}
        disabled={disabled}
        className={cn(
          "h-8 rounded-lg border-white/[0.08] bg-white/[0.05] px-2 font-mono text-xs tabular-nums focus-visible:border-white/25 focus-visible:ring-0",
          suffix && "pr-5",
        )}
      />
      {suffix && (
        <span className="pointer-events-none absolute top-1/2 right-1.5 -translate-y-1/2 text-[10px] text-muted-foreground">
          {suffix}
        </span>
      )}
    </div>
  );
}

function rgbToHex([r, g, b]: [number, number, number]): string {
  const c = (v: number) =>
    Math.round(Math.min(1, Math.max(0, v)) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${c(r)}${c(g)}${c(b)}`;
}

let colorProbeCtx: CanvasRenderingContext2D | null = null;

function cssColorToRgb(input: string, fallback: [number, number, number]): [number, number, number] {
  const trimmed = input.trim();
  const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(trimmed);
  if (hexMatch) {
    const raw = hexMatch[1];
    if (raw.length === 3) {
      return [
        Number.parseInt(raw[0] + raw[0], 16) / 255,
        Number.parseInt(raw[1] + raw[1], 16) / 255,
        Number.parseInt(raw[2] + raw[2], 16) / 255,
      ];
    }
    const n = Number.parseInt(raw.slice(0, 6), 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }

  if (typeof document !== "undefined") {
    if (!colorProbeCtx) {
      const canvas = document.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      colorProbeCtx = canvas.getContext("2d", { willReadFrequently: true });
    }
    if (colorProbeCtx) {
      colorProbeCtx.clearRect(0, 0, 1, 1);
      colorProbeCtx.fillStyle = "#000000";
      colorProbeCtx.fillStyle = trimmed;
      colorProbeCtx.fillRect(0, 0, 1, 1);
      const data = colorProbeCtx.getImageData(0, 0, 1, 1).data;
      return [data[0] / 255, data[1] / 255, data[2] / 255];
    }
  }

  return fallback;
}

export function ParamControl({
  def,
  value,
  onChange,
  disabled,
  assets = [],
  frameAssetId,
  onImportAsset,
  importDisabled,
}: ParamControlProps) {
  const wrap = (node: React.ReactNode) => (
    <div
      title={def.description}
      className={cn(disabled && "pointer-events-none opacity-40")}
    >
      {node}
    </div>
  );

  switch (def.type) {
    case "float":
    case "int": {
      const step = def.type === "int" ? (def.step ?? 1) : def.step;
      return wrap(
        <Slider
          label={def.label}
          value={Number(value)}
          min={def.min}
          max={def.max}
          step={step}
          onChange={(v) => onChange(def.type === "int" ? Math.round(v) : v)}
        />,
      );
    }
    case "vec2": {
      const pair: [number, number] =
        Array.isArray(value) && value.length === 2 && typeof value[0] === "number" && typeof value[1] === "number"
          ? [value[0], value[1]]
          : def.default;
      const labels = def.labels ?? ["X", "Y"];
      return wrap(
        <DialPad
          label={def.label}
          value={{ x: pair[0], y: pair[1] }}
          x={[def.default[0], def.min, def.max, def.step]}
          y={[def.default[1], def.min, def.max, def.step]}
          labels={{ x: labels[0], y: labels[1] }}
          onChange={({ x, y }) => onChange([x, y])}
        />,
      );
    }
    case "bool":
      return wrap(
        <Toggle
          label={def.label}
          checked={Boolean(value)}
          onChange={(checked) => onChange(checked)}
        />,
      );
    case "select": {
      const current = def.options.some((o) => o.value === Number(value)) ? Number(value) : def.default;
      return wrap(
        <SelectControl
          label={def.label}
          value={String(current)}
          options={def.options.map((o) => ({ value: String(o.value), label: o.label }))}
          onChange={(v) => onChange(Number(v))}
        />,
      );
    }
    case "string":
      return wrap(
        <TextControl
          label={def.label}
          value={String(value ?? def.default)}
          placeholder={def.placeholder}
          onChange={(v) => onChange(v)}
        />,
      );
    case "curve":
      return (
        <CurveEditor
          label={def.label}
          description={def.description}
          disabled={disabled}
          value={normalizeCurve(value, def.default)}
          onChange={(points: CurvePoint[]) => onChange(points)}
        />
      );
    case "colorRange": {
      const range = normalizeColorRange(value, def.default);
      return (
        <ColorRangeControl
          label={def.label}
          fallback={def.default}
          disabled={disabled}
          value={range}
          onChange={(next: ColorRangeValue) => onChange(next)}
        />
      );
    }
    case "asset":
      return (
        <div className={cn(disabled && "pointer-events-none opacity-40")}>
          <AssetPicker
            label={def.label}
            description={def.description}
            value={typeof value === "string" ? value : ""}
            onChange={onChange}
            assets={assets}
            frameAssetId={frameAssetId}
            match={def.match}
            onImport={onImportAsset}
            importDisabled={importDisabled}
          />
        </div>
      );
    case "color": {
      const rgb =
        Array.isArray(value) && value.length === 3 && value.every((n) => typeof n === "number")
          ? ([value[0], value[1], value[2]] as [number, number, number])
          : def.default;
      const hex = rgbToHex(rgb);
      return wrap(
        <ColorControl
          label={def.label}
          value={hex}
          onChange={(next) => onChange(cssColorToRgb(next, rgb))}
        />,
      );
    }
    default: {
      const _exhaustive: never = def;
      return _exhaustive;
    }
  }
}
