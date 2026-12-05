"use client";

import * as React from "react";
import { SelectControl, Slider, TextControl, Toggle } from "dialkit";
import {
  ClipboardCopy,
  ClipboardPaste,
  Dices,
  Download,
  Link2,
  Link2Off,
  Pause,
  Play,
  Plus,
  Repeat,
  RotateCcw,
  Scan,
  Upload,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { NumberField, ParamControl } from "@/components/studio/param-control";
import { ParamGroup } from "@/components/studio/param-group";
import { ShaderCombobox } from "@/components/studio/shader-combobox";
import { ShaderStackList } from "@/components/studio/shader-stack-list";
import { copyFrameStack, pasteFrameStack } from "@/components/studio/stack-clipboard";
import { useImportFiles } from "@/components/studio/use-import";
import { formatBytes, formatDuration } from "@/lib/gpu/export";
import { getVideo } from "@/lib/gpu/media";
import {
  COLOR_MAP_CUSTOM_PRESET,
  COLOR_MAP_STOP_KEYS,
  colorMapStopsFromPreset,
  isColorMapStopKey,
} from "@/lib/shaders/color-map";
import { MAX_LAYERS } from "@/lib/shaders/layers";
import {
  getShader,
  groupParamDefs,
  isParamEnabled,
  type ParamValue,
} from "@/lib/shaders/registry";
import { selectSelectedFrame, selectSelectedLayer, useStudio } from "@/lib/store";
import type { Asset, Frame, ShaderLayer } from "@/lib/types";
import { truncateName, cn } from "@/lib/utils";

function Section({
  title,
  action,
  children,
}: {
  title: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-2.5 px-3 py-3">
      <div className="flex h-5 items-center justify-between">
        <h3 className="text-[11px] font-medium tracking-wide text-white/50 uppercase">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

export function Inspector() {
  const frame = useStudio(selectSelectedFrame);
  return (
    <aside
      data-mode="inline"
      className="dialkit-root flex w-72 shrink-0 flex-col border-l border-white/[0.08] bg-[#181818]"
    >
      {frame ? <FrameInspector frame={frame} /> : <EmptyInspector />}
    </aside>
  );
}

function EmptyInspector() {
  return (
    <ScrollArea className="h-full">
      <Section title="Shortcuts">
        <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1.5 text-[11px]">
          {[
            ["Pan", "Space + drag · wheel"],
            ["Zoom", "⌘ + wheel · pinch"],
            ["Select / Hand", "V · H"],
            ["Import", "⌘ I"],
            ["Paste image or stack", "⌘ V"],
            ["Copy stack", "⌘ C"],
            ["Export", "⌘ E"],
            ["Duplicate", "⌘ D"],
            ["Delete", "⌫"],
            ["Zoom to fit", "⇧ 1"],
            ["Zoom to selection", "⇧ 2"],
            ["Zoom 100%", "⇧ 0"],
            ["Hide / show UI", "⇧ G"],
            ["Compare original", "Space (hold)"],
          ].map(([k, v]) => (
            <React.Fragment key={k}>
              <dt className="text-white/50">{k}</dt>
              <dd className="text-right font-mono text-white/80">{v}</dd>
            </React.Fragment>
          ))}
        </dl>
      </Section>
    </ScrollArea>
  );
}

function FrameInspector({ frame }: { frame: Frame }) {
  const asset = useStudio((s) => s.assets.find((a) => a.id === frame.assetId));
  const layer = useStudio(selectSelectedLayer);
  const { setExportOpen } = useStudio.getState();

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ScrollArea className="min-h-0 flex-1">
        <FrameSection frame={frame} asset={asset} />
        <Separator className="bg-white/[0.06]" />
        {asset && <MediaSection frame={frame} asset={asset} />}
        <Separator className="bg-white/[0.06]" />
        <ShaderStackSection frame={frame} layer={layer} />
      </ScrollArea>
      <div className="border-t border-white/[0.08] p-3">
        <Button className="w-full" size="sm" onClick={() => setExportOpen(true)}>
          <Download data-icon="inline-start" />
          Export {asset?.kind === "video" ? "video or still" : "image"}
        </Button>
      </div>
    </div>
  );
}

function ShaderStackSection({ frame, layer }: { frame: Frame; layer: ShaderLayer | null }) {
  const { addLayer } = useStudio.getState();
  return (
    <Section
      title="Shaders"
      action={
        <div className="flex items-center gap-0.5">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon-xs" onClick={() => void copyFrameStack(frame)}>
                <ClipboardCopy />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="left">Copy stack ⌘ C</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon-xs" onClick={() => void pasteFrameStack(frame.id)}>
                <ClipboardPaste />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="left">Paste stack ⌘ V</TooltipContent>
          </Tooltip>
          <Button
            variant="ghost"
            size="icon-xs"
            disabled={frame.layers.length >= MAX_LAYERS}
            onClick={() => addLayer(frame.id)}
          >
            <Plus />
          </Button>
        </div>
      }
    >
      <ShaderStackList frame={frame} />
      {layer ? (
        <LayerEditor frame={frame} layer={layer} />
      ) : (
        <p className="text-[11px] text-white/45">Select a shader layer to edit.</p>
      )}
    </Section>
  );
}

function LayerEditor({ frame, layer }: { frame: Frame; layer: ShaderLayer }) {
  const shader = getShader(layer.shaderId);
  const assets = useStudio((s) => s.assets);
  const { setLayerShader, setLayerParam, setLayerParams, resetLayerParams, randomizeLayerParams, updateLayer } =
    useStudio.getState();
  const { openPicker, busy } = useImportFiles();
  const charsetPreset = Number(layer.params.charset_preset ?? 0);
  const colorMapPreset = Number(layer.params.preset ?? 0);
  const pixelSortInterval = Number(layer.params.interval ?? 0);
  const isPixelSort = layer.shaderId.startsWith("pixel-sort");
  const visibleParams = shader.params.filter((p) => {
    if (p.key === "charset" && charsetPreset !== 4) return false;
    if (shader.id === "color-map" && isColorMapStopKey(p.key) && colorMapPreset !== COLOR_MAP_CUSTOM_PRESET) {
      return false;
    }
    if (isPixelSort) {
      if (p.key === "length" && pixelSortInterval < 2) return false;
      if (p.key === "upper" && pixelSortInterval !== 0) return false;
      if (p.key === "lower" && pixelSortInterval > 1) return false;
      if (p.key === "invert_interval" && pixelSortInterval > 1) return false;
    }
    return true;
  });
  const paramGroups = groupParamDefs(visibleParams);
  const maskOn = Boolean(layer.maskAssetId);

  const renderParam = (p: (typeof shader.params)[number]) => (
    <ParamControl
      key={p.key}
      def={p}
      disabled={!isParamEnabled(p, layer.params)}
      value={layer.params[p.key] ?? p.default}
      assets={assets}
      onImportAsset={async () => (await openPicker({ placeFrames: false }))[0] ?? null}
      onChange={(v) => {
        if (shader.id === "color-map" && p.key === "preset") {
          const next = Number(v);
          const patch: Record<string, ParamValue> = { preset: next };
          if (next === COLOR_MAP_CUSTOM_PRESET) {
            const stops = colorMapStopsFromPreset(colorMapPreset);
            COLOR_MAP_STOP_KEYS.forEach((key, i) => {
              const [r, g, b] = stops[i];
              patch[key] = [r, g, b];
            });
          }
          setLayerParams(frame.id, layer.id, patch);
          return;
        }
        setLayerParam(frame.id, layer.id, p.key, v);
      }}
    />
  );

  return (
    <div className="space-y-2.5 border-t border-white/[0.06] pt-3">
      <div className="flex items-center gap-1.5">
        <div className="min-w-0 flex-1">
          <ShaderCombobox value={layer.shaderId} onChange={(id) => setLayerShader(frame.id, layer.id, id)} />
        </div>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon-xs" onClick={() => randomizeLayerParams(frame.id, layer.id)}>
              <Dices />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="left">Randomize parameters</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon-xs" onClick={() => resetLayerParams(frame.id, layer.id)}>
              <RotateCcw />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="left">Reset parameters</TooltipContent>
        </Tooltip>
      </div>

      <div className="space-y-1.5">
        {paramGroups.map((group) => (
          <ParamGroup
            key={group.title || "parameters"}
            title={group.title}
            defaultOpen={!group.params.some((p) => p.sectionCollapsed)}
          >
            {group.params.map(renderParam)}
          </ParamGroup>
        ))}
      </div>

      <ParamGroup title="Blend" defaultOpen={false}>
        <Slider
          label="Opacity"
          min={0}
          max={1}
          step={0.01}
          value={layer.opacity}
          onChange={(v) => updateLayer(frame.id, layer.id, { opacity: v })}
        />
        <div className="flex items-center gap-1.5">
          <div className="min-w-0 flex-1">
            <SelectControl
              label="Mask"
              value={layer.maskAssetId ?? "none"}
              options={[
                { value: "none", label: "None" },
                ...assets.map((a) => ({ value: a.id, label: truncateName(a.name) })),
              ]}
              onChange={(v) => updateLayer(frame.id, layer.id, { maskAssetId: v === "none" ? null : v })}
            />
          </div>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                className="h-8 w-8 shrink-0 rounded-lg border border-white/[0.08] bg-white/[0.05] hover:bg-white/[0.09]"
                disabled={busy}
                aria-label="Import mask"
                onClick={async () => {
                  const ids = await openPicker({ placeFrames: false });
                  if (ids[0]) updateLayer(frame.id, layer.id, { maskAssetId: ids[0] });
                }}
              >
                <Upload className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="left">Import mask</TooltipContent>
          </Tooltip>
        </div>
        <div className={cn(!maskOn && "pointer-events-none opacity-40")}>
          <Toggle
            label="Invert mask"
            checked={layer.maskInvert}
            onChange={(v) => updateLayer(frame.id, layer.id, { maskInvert: v })}
          />
        </div>
        <div className={cn(!maskOn && "pointer-events-none opacity-40")}>
          <Slider
            label="Feather"
            min={0}
            max={8}
            step={0.1}
            value={layer.maskFeather}
            onChange={(v) => updateLayer(frame.id, layer.id, { maskFeather: v })}
          />
        </div>
        <div className={cn(!maskOn && "pointer-events-none opacity-40")}>
          <Slider
            label="Mask contrast"
            min={0}
            max={4}
            step={0.05}
            value={layer.maskContrast}
            onChange={(v) => updateLayer(frame.id, layer.id, { maskContrast: v })}
          />
        </div>
      </ParamGroup>
    </div>
  );
}

function FrameSection({ frame, asset }: { frame: Frame; asset?: Asset }) {
  const { updateFrame } = useStudio.getState();
  const [lockAspect, setLockAspect] = React.useState(true);
  const aspect = frame.width / Math.max(1, frame.height);

  const setSize = (patch: { width?: number; height?: number }) => {
    let { width, height } = { ...frame, ...patch };
    if (lockAspect) {
      if (patch.width !== undefined) height = Math.round(patch.width / aspect);
      if (patch.height !== undefined) width = Math.round(patch.height * aspect);
    }
    updateFrame(frame.id, { width: Math.max(1, width), height: Math.max(1, height) });
  };

  return (
    <Section
      title="Frame"
      action={
        <div className="flex items-center gap-0.5">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant={lockAspect ? "secondary" : "ghost"}
                size="icon-xs"
                onClick={() => setLockAspect((v) => !v)}
                aria-label="Lock aspect ratio"
              >
                {lockAspect ? <Link2 /> : <Link2Off />}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">
              {lockAspect ? "Aspect ratio locked" : "Aspect ratio free"}
            </TooltipContent>
          </Tooltip>
          {asset && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Native size"
                  onClick={() => updateFrame(frame.id, { width: asset.width, height: asset.height })}
                >
                  <Scan />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                Native size ({asset.width} × {asset.height})
              </TooltipContent>
            </Tooltip>
          )}
        </div>
      }
    >
      <div className="space-y-1.5">
        <TextControl
          label="Name"
          value={frame.name}
          onChange={(v) => updateFrame(frame.id, { name: v })}
        />
        <div className="grid grid-cols-2 gap-1.5">
          <Field label="X">
            <NumberField
              value={frame.x}
              onChange={(v) => updateFrame(frame.id, { x: Math.round(v) })}
              step={1}
            />
          </Field>
          <Field label="Y">
            <NumberField
              value={frame.y}
              onChange={(v) => updateFrame(frame.id, { y: Math.round(v) })}
              step={1}
            />
          </Field>
          <Field label="W">
            <NumberField
              value={frame.width}
              onChange={(v) => setSize({ width: Math.round(v) })}
              min={1}
              step={1}
            />
          </Field>
          <Field label="H">
            <NumberField
              value={frame.height}
              onChange={(v) => setSize({ height: Math.round(v) })}
              min={1}
              step={1}
            />
          </Field>
        </div>
        <Toggle
          label="Visible"
          checked={frame.visible}
          onChange={(v) => updateFrame(frame.id, { visible: v })}
        />
        <Toggle
          label="Locked"
          checked={frame.locked}
          onChange={(v) => updateFrame(frame.id, { locked: v })}
        />
      </div>
    </Section>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-1.5">
      <span className="w-3 text-[11px] text-white/45">{label}</span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

function MediaSection({ frame, asset }: { frame: Frame; asset: Asset }) {
  const assets = useStudio((s) => s.assets);
  const { updateFrame } = useStudio.getState();
  return (
    <Section title="Media">
      <div className="flex items-center gap-2.5">
        <div
          className="size-11 shrink-0 rounded-lg border border-white/[0.08] bg-cover bg-center"
          style={{ backgroundImage: `url(${asset.thumbnail})` }}
        />
        <div className="min-w-0 flex-1 text-[11px] leading-snug">
          <div className="truncate font-medium text-white/90" title={asset.name}>
            {truncateName(asset.name)}
          </div>
          <div className="text-white/50">
            {asset.width} × {asset.height} · {formatBytes(asset.fileSize)}
          </div>
          {asset.kind === "video" && (
            <div className="text-white/50">Video · {formatDuration(asset.duration ?? 0)}</div>
          )}
        </div>
      </div>
      {assets.length > 1 && (
        <SelectControl
          label="Source"
          value={frame.assetId}
          options={assets.map((a) => ({ value: a.id, label: truncateName(a.name) }))}
          onChange={(v) => updateFrame(frame.id, { assetId: v })}
        />
      )}
      {asset.kind === "video" && <VideoControls assetId={asset.id} />}
    </Section>
  );
}

interface VideoSnapshot {
  paused: boolean;
  loop: boolean;
  currentTime: number;
  duration: number;
}

function readVideo(assetId: string): VideoSnapshot | null {
  const v = getVideo(assetId);
  if (!v) return null;
  return { paused: v.paused, loop: v.loop, currentTime: v.currentTime, duration: v.duration || 0 };
}

function VideoControls({ assetId }: { assetId: string }) {
  const [snap, setSnap] = React.useState<VideoSnapshot | null>(() => readVideo(assetId));

  React.useEffect(() => {
    let raf = 0;
    const tick = () => {
      setSnap((prev) => {
        const next = readVideo(assetId);
        if (
          prev &&
          next &&
          prev.paused === next.paused &&
          prev.loop === next.loop &&
          prev.currentTime === next.currentTime &&
          prev.duration === next.duration
        ) {
          return prev;
        }
        return next;
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [assetId]);

  if (!snap) return null;

  return (
    <div className="space-y-1.5 rounded-lg border border-white/[0.08] bg-white/[0.03] p-2">
      <div className="flex items-center gap-1">
        <Button
          variant="secondary"
          size="icon-xs"
          aria-label={snap.paused ? "Play" : "Pause"}
          onClick={() => {
            const v = getVideo(assetId);
            if (!v) return;
            if (v.paused) void v.play();
            else v.pause();
          }}
        >
          {snap.paused ? <Play /> : <Pause />}
        </Button>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant={snap.loop ? "secondary" : "ghost"}
              size="icon-xs"
              aria-label="Loop"
              onClick={() => {
                const v = getVideo(assetId);
                if (v) v.loop = !v.loop;
              }}
            >
              <Repeat />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">Loop playback</TooltipContent>
        </Tooltip>
        <span className="ml-auto font-mono text-[11px] text-white/50 tabular-nums">
          {formatDuration(snap.currentTime)} / {formatDuration(snap.duration)}
        </span>
      </div>
      <Slider
        label="Time"
        min={0}
        max={Math.max(0.01, snap.duration)}
        step={1 / 60}
        unit="s"
        value={snap.currentTime}
        onChange={(t) => {
          const v = getVideo(assetId);
          if (!v) return;
          if (!v.paused) v.pause();
          v.currentTime = t;
        }}
      />
    </div>
  );
}
