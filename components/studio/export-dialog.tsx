"use client";

import * as React from "react";
import { SelectControl, Slider, TextControl, Toggle } from "dialkit";
import { Download, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useEngine } from "@/components/studio/engine-context";
import {
  downloadBlob,
  exportImage,
  exportVideo,
  formatBytes,
  formatDuration,
  safeFilename,
  supportedVideoFormats,
  type ImageFormat,
} from "@/lib/gpu/export";
import { stackLabel } from "@/lib/shaders/layers";
import { selectSelectedFrame, useStudio } from "@/lib/store";
import type { Asset, Frame } from "@/lib/types";
import { cn, truncateName } from "@/lib/utils";

const SCALE_PRESETS = [0.25, 0.5, 1, 2];

export function ExportDialog() {
  const open = useStudio((s) => s.exportOpen);
  const setOpen = useStudio((s) => s.setExportOpen);
  const frame = useStudio(selectSelectedFrame);
  const asset = useStudio((s) => s.assets.find((a) => a.id === frame?.assetId));
  const [busy, setBusy] = React.useState(false);

  return (
    <Dialog
      open={open && !!frame && !!asset}
      onOpenChange={(v) => {
        if (busy) return;
        setOpen(v);
      }}
    >
      <DialogContent className="border-white/[0.08] bg-[#181818] sm:max-w-md" showCloseButton={!busy}>
        {/* dialkit's unlayered `.dialkit-root { position: relative }` would override the dialog's `fixed`. */}
        <div className="dialkit-root grid gap-4">
          {frame && asset && (
            <ExportForm
              key={frame.id}
              frame={frame}
              asset={asset}
              busy={busy}
              setBusy={setBusy}
              close={() => setOpen(false)}
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ExportForm({
  frame,
  asset,
  busy,
  setBusy,
  close,
}: {
  frame: Frame;
  asset: Asset;
  busy: boolean;
  setBusy: (b: boolean) => void;
  close: () => void;
}) {
  const { engine } = useEngine();
  const isVideo = asset.kind === "video";
  const [videoFormats] = React.useState(() => supportedVideoFormats());
  const [mode, setMode] = React.useState<"image" | "video">(isVideo ? "video" : "image");
  const [scale, setScale] = React.useState(1);
  const [imageFormat, setImageFormat] = React.useState<ImageFormat>("png");
  const [quality, setQuality] = React.useState(0.92);
  const [filename, setFilename] = React.useState(`${safeFilename(frame.name)}-export`);
  const [fps, setFps] = React.useState(30);
  const [bitrate, setBitrate] = React.useState(12);
  const [videoMime, setVideoMime] = React.useState(videoFormats[0]?.mimeType ?? "");
  const [includeAudio, setIncludeAudio] = React.useState(Boolean(asset.hasAudio));
  const [progress, setProgress] = React.useState(0);
  const abortRef = React.useRef<AbortController | null>(null);

  const outW = Math.max(1, Math.round(frame.width * scale));
  const outH = Math.max(1, Math.round(frame.height * scale));
  const maxDim = engine ? engine.gpu.gpu.limits.maxTextureDimension2D : 8192;
  const tooLarge = Math.max(outW, outH) > maxDim;
  const selectedVideoFormat = videoFormats.find((f) => f.mimeType === videoMime);
  const audioCapable = selectedVideoFormat?.mimeType.includes(",") ?? false;

  const run = async () => {
    if (!engine) return;
    setBusy(true);
    setProgress(0);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      if (mode === "image") {
        const blob = await exportImage(engine, {
          frameId: frame.id,
          width: outW,
          height: outH,
          format: imageFormat,
          quality,
        });
        downloadBlob(blob, `${filename || "export"}.${imageFormat === "jpeg" ? "jpg" : imageFormat}`);
        toast.success("Image exported", { description: `${outW}×${outH} · ${formatBytes(blob.size)}` });
        close();
      } else {
        if (!selectedVideoFormat) throw new Error("No supported video format.");
        const blob = await exportVideo(engine, {
          frameId: frame.id,
          assetId: asset.id,
          width: outW,
          height: outH,
          fps,
          mimeType: selectedVideoFormat.mimeType,
          bitrateMbps: bitrate,
          includeAudio: includeAudio && audioCapable,
          onProgress: setProgress,
          signal: controller.signal,
        });
        downloadBlob(blob, `${filename || "export"}.${selectedVideoFormat.extension}`);
        toast.success("Video exported", {
          description: `${outW}×${outH} · ${formatDuration(asset.duration ?? 0)} · ${formatBytes(blob.size)}`,
        });
        close();
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        toast("Export cancelled");
      } else {
        console.error(err);
        toast.error("Export failed", { description: err instanceof Error ? err.message : String(err) });
      }
    } finally {
      setBusy(false);
      abortRef.current = null;
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle className="truncate text-sm font-medium" title={frame.name}>
          Export “{truncateName(frame.name)}”
        </DialogTitle>
        <DialogDescription className="text-xs text-white/50">
          {stackLabel(frame)} · {outW}×{outH}
          {isVideo && asset.duration ? ` · ${formatDuration(asset.duration)}` : ""}
        </DialogDescription>
      </DialogHeader>

      {isVideo && (
        <Tabs value={mode} onValueChange={(v) => setMode(v as "image" | "video")}>
          <TabsList className="w-full">
            <TabsTrigger value="video" disabled={busy}>
              Video
            </TabsTrigger>
            <TabsTrigger value="image" disabled={busy}>
              Still frame
            </TabsTrigger>
          </TabsList>
        </Tabs>
      )}

      <div className={cn("space-y-2", busy && "pointer-events-none opacity-50")}>
        <TextControl label="File name" value={filename} onChange={setFilename} />

        <div className="space-y-1.5">
          <Slider
            label="Scale"
            value={scale}
            min={0.1}
            max={4}
            step={0.05}
            unit="×"
            onChange={setScale}
          />
          <div className="flex items-center justify-between gap-2">
            <div className="flex gap-1">
              {SCALE_PRESETS.map((s) => (
                <Button
                  key={s}
                  variant={scale === s ? "secondary" : "ghost"}
                  size="xs"
                  className="h-6 px-2 font-mono text-[11px]"
                  onClick={() => setScale(s)}
                  disabled={busy}
                >
                  {s}×
                </Button>
              ))}
            </div>
            <span className="font-mono text-[11px] text-white/45 tabular-nums">
              {outW} × {outH}
            </span>
          </div>
          {tooLarge && (
            <p className="text-[11px] text-destructive">
              Exceeds max GPU texture size ({maxDim}px).
            </p>
          )}
        </div>

        {mode === "image" ? (
          <>
            <SelectControl
              label="Format"
              value={imageFormat}
              options={[
                { value: "png", label: "PNG (lossless)" },
                { value: "jpeg", label: "JPEG" },
                { value: "webp", label: "WebP" },
              ]}
              onChange={(v) => setImageFormat(v as ImageFormat)}
            />
            <div className={cn(imageFormat === "png" && "pointer-events-none opacity-40")}>
              <Slider
                label="Quality"
                min={0.1}
                max={1}
                step={0.01}
                value={quality}
                onChange={setQuality}
              />
            </div>
          </>
        ) : (
          <>
            <SelectControl
              label="Codec"
              value={videoMime}
              options={
                videoFormats.length > 0
                  ? videoFormats.map((f) => ({ value: f.mimeType, label: f.label }))
                  : [{ value: "", label: "Unsupported" }]
              }
              onChange={setVideoMime}
            />
            <SelectControl
              label="Frame rate"
              value={String(fps)}
              options={[24, 25, 30, 50, 60].map((f) => ({ value: String(f), label: `${f} fps` }))}
              onChange={(v) => setFps(Number(v))}
            />
            <Slider
              label="Bitrate"
              min={1}
              max={60}
              step={1}
              unit=" Mbps"
              value={bitrate}
              onChange={setBitrate}
            />
            <div className={cn((!audioCapable || !asset.hasAudio) && "pointer-events-none opacity-40")}>
              <Toggle
                label="Include audio"
                checked={includeAudio && audioCapable && Boolean(asset.hasAudio)}
                onChange={setIncludeAudio}
              />
            </div>
          </>
        )}

        {busy && mode === "video" && (
          <div className="space-y-1.5 pt-1">
            <Progress value={progress * 100} />
            <div className="flex justify-between text-[11px] text-white/50">
              <span>Recording…</span>
              <span className="font-mono">{Math.round(progress * 100)}%</span>
            </div>
          </div>
        )}
      </div>

      <DialogFooter>
        {busy ? (
          <Button variant="outline" size="sm" onClick={() => abortRef.current?.abort()}>
            <X data-icon="inline-start" />
            Cancel
          </Button>
        ) : (
          <Button variant="ghost" size="sm" onClick={close}>
            Close
          </Button>
        )}
        <Button size="sm" onClick={run} disabled={busy || tooLarge || (mode === "video" && !selectedVideoFormat)}>
          {busy ? (
            <Loader2 className="animate-spin" data-icon="inline-start" />
          ) : (
            <Download data-icon="inline-start" />
          )}
          {mode === "image" ? "Export image" : "Export video"}
        </Button>
      </DialogFooter>
    </>
  );
}
