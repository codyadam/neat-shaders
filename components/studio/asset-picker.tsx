"use client";

import * as React from "react";
import { Check, ChevronsUpDown, Film, ImageIcon, Upload, X } from "lucide-react";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ASSET_DRAG_TYPE } from "@/components/studio/canvas-viewport";
import { useStudio } from "@/lib/store";
import type { Asset } from "@/lib/types";
import { cn, truncateName } from "@/lib/utils";

const MAX_SUGGESTIONS = 4;
const ICON_BUTTON =
  "grid size-6 place-items-center rounded-[5px] text-white/45 hover:bg-white/[0.06] hover:text-white/85 disabled:opacity-40";

/**
 * Generated files share long prefixes (`hf_20260910_000252_…`), so the row keeps a short head
 * and as much of the end of the name as fits.
 */
function shortName(name: string, max = 15): string {
  const chars = Array.from(name.trim());
  if (chars.length <= max) return chars.join("");
  const head = 4;
  return `${chars.slice(0, head).join("")}…${chars.slice(-(max - head - 1)).join("")}`;
}

/** Assets picked in any asset picker this session, most recent first. */
let recentPicks: string[] = [];

function rememberPick(id: string) {
  recentPicks = [id, ...recentPicks.filter((r) => r !== id)].slice(0, 8);
}

interface Suggestion {
  asset: Asset;
  reason: string;
}

/**
 * Likely picks, best first: names matching the param (e.g. "depth"), media of the frame being
 * edited and of the other frames on the canvas, recent picks, then the newest import.
 */
function suggestAssets(
  assets: readonly Asset[],
  frames: readonly { name: string; assetId: string }[],
  frameAssetId: string | undefined,
  match: RegExp | undefined,
): Suggestion[] {
  const byId = new Map(assets.map((a) => [a.id, a]));
  const out: Suggestion[] = [];
  const add = (id: string | undefined, reason: string) => {
    const asset = id ? byId.get(id) : undefined;
    if (asset && !out.some((s) => s.asset.id === asset.id)) out.push({ asset, reason });
  };
  if (match) {
    for (const a of [...assets].reverse()) if (match.test(a.name)) add(a.id, `Name matches “${match.source}”`);
  }
  add(frameAssetId, "This frame's image");
  for (const f of frames) if (f.assetId !== frameAssetId) add(f.assetId, `On canvas · ${f.name}`);
  for (const id of recentPicks) add(id, "Recently used");
  add(assets[assets.length - 1]?.id, "Newest import");
  return out;
}

/** Every whitespace-separated term must appear in the name; case-insensitive. */
function matchesQuery(name: string, query: string): boolean {
  const lower = name.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((term) => lower.includes(term));
}

function Thumb({ asset, className }: { asset: Asset; className?: string }) {
  return (
    <span
      className={cn("block shrink-0 rounded-[4px] bg-white/[0.06] bg-cover bg-center", className)}
      style={{ backgroundImage: `url(${asset.thumbnail})` }}
    />
  );
}

export interface AssetPickerProps {
  label: string;
  /** Selected asset id; "" means none. */
  value: string;
  onChange: (id: string) => void;
  assets: readonly Asset[];
  /** The edited frame's own media, suggested as "This frame's image". */
  frameAssetId?: string;
  /** Names matching this are suggested first. */
  match?: RegExp;
  /** Import a file; resolves to the new asset id. */
  onImport?: () => Promise<string | null>;
  importDisabled?: boolean;
  description?: string;
}

/**
 * Searchable asset picker with thumbnails, one-click suggestions, and drag-and-drop from the
 * assets panel. Laid out like a DialKit select row: label left, truncated value right.
 */
export function AssetPicker({
  label,
  value,
  onChange,
  assets,
  frameAssetId,
  match,
  onImport,
  importDisabled,
  description,
}: AssetPickerProps) {
  const frames = useStudio((s) => s.frames);
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [dragOver, setDragOver] = React.useState(false);
  const listId = React.useId();

  const selected = assets.find((a) => a.id === value);
  const suggestions = suggestAssets(assets, frames, frameAssetId, match);
  const chips = suggestions.filter((s) => s.asset.id !== value).slice(0, MAX_SUGGESTIONS);
  const searching = query.trim().length > 0;
  const newestFirst = [...assets].reverse();
  const results = searching ? newestFirst.filter((a) => matchesQuery(a.name, query)) : null;

  const pick = (id: string) => {
    if (id) rememberPick(id);
    onChange(id);
    setOpen(false);
    setQuery("");
  };

  return (
    <div className="space-y-1" title={description}>
      <div className="flex items-center gap-1.5">
        <Popover
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            if (!next) setQuery("");
          }}
        >
          <PopoverTrigger asChild>
            <button
              type="button"
              role="combobox"
              aria-expanded={open}
              aria-controls={listId}
              aria-label={label}
              data-open={open}
              className={cn(
                "dialkit-select-trigger min-w-0 flex-1 gap-3",
                dragOver && "ring-1 ring-(--selection) ring-inset",
              )}
              onDragOver={(e) => {
                if (!e.dataTransfer.types.includes(ASSET_DRAG_TYPE)) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "copy";
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                setDragOver(false);
                const id = e.dataTransfer.getData(ASSET_DRAG_TYPE);
                if (!id || !assets.some((a) => a.id === id)) return;
                e.preventDefault();
                pick(id);
              }}
            >
              <span className="dialkit-select-label">{label}</span>
              <span className="dialkit-select-right min-w-0">
                {selected && <Thumb asset={selected} className="size-5" />}
                <span className="dialkit-select-value min-w-0" title={selected?.name}>
                  {selected ? shortName(selected.name) : "None"}
                </span>
                <ChevronsUpDown className="size-3.5 shrink-0 opacity-60" />
              </span>
            </button>
          </PopoverTrigger>
          <PopoverContent id={listId} className="w-80 p-0" align="end">
            <Command shouldFilter={false}>
              <CommandInput placeholder="Search assets…" value={query} onValueChange={setQuery} />
              <CommandList className="max-h-80">
                <CommandEmpty>No asset matches.</CommandEmpty>
                {results ? (
                  results.length > 0 && (
                    <CommandGroup heading="Results">
                      {results.map((a) => (
                        <AssetItem key={a.id} asset={a} selected={a.id === value} onPick={pick} />
                      ))}
                    </CommandGroup>
                  )
                ) : (
                  <>
                    <CommandGroup>
                      <CommandItem value="__none" onSelect={() => pick("")}>
                        <Check className={cn("size-3.5", !selected ? "opacity-100" : "opacity-0")} />
                        <span className="text-muted-foreground">None</span>
                      </CommandItem>
                    </CommandGroup>
                    {suggestions.length > 0 && (
                      <CommandGroup heading="Suggested">
                        {suggestions.map((s) => (
                          <AssetItem
                            key={s.asset.id}
                            asset={s.asset}
                            reason={s.reason}
                            selected={s.asset.id === value}
                            onPick={pick}
                            keyPrefix="s"
                          />
                        ))}
                      </CommandGroup>
                    )}
                    <CommandGroup heading={`All assets · ${assets.length}`}>
                      {newestFirst.map((a) => (
                        <AssetItem key={a.id} asset={a} selected={a.id === value} onPick={pick} />
                      ))}
                    </CommandGroup>
                  </>
                )}
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
      </div>
      {(chips.length > 0 || selected || onImport) && (
        <div className="flex h-7 items-center gap-1 pl-3">
          {chips.length > 0 && <span className="mr-0.5 text-[10px] text-white/40">Quick pick</span>}
          {chips.map((s) => (
            <Tooltip key={s.asset.id}>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label={`Use ${s.asset.name} as ${label.toLowerCase()}`}
                  className="rounded-[5px] p-px ring-1 ring-white/10 transition hover:ring-white/50 focus-visible:ring-(--selection) focus-visible:outline-none"
                  onClick={() => pick(s.asset.id)}
                >
                  <Thumb asset={s.asset} className="size-6" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom" className="max-w-64">
                <div className="flex flex-col">
                  <span className="font-medium">{s.reason}</span>
                  <span className="break-all opacity-70">{s.asset.name}</span>
                </div>
              </TooltipContent>
            </Tooltip>
          ))}
          <div className="ml-auto flex items-center gap-0.5">
            {onImport && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label={`Import ${label.toLowerCase()}`}
                    className={ICON_BUTTON}
                    disabled={importDisabled}
                    onClick={async () => {
                      const id = await onImport();
                      if (id) pick(id);
                    }}
                  >
                    <Upload className="size-3.5" />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="left">Import {label.toLowerCase()}</TooltipContent>
              </Tooltip>
            )}
            {selected && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label={`Clear ${label.toLowerCase()}`}
                    className={ICON_BUTTON}
                    onClick={() => pick("")}
                  >
                    <X className="size-3.5" />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="left">Clear</TooltipContent>
              </Tooltip>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function AssetItem({
  asset,
  reason,
  selected,
  onPick,
  keyPrefix = "a",
}: {
  asset: Asset;
  reason?: string;
  selected: boolean;
  onPick: (id: string) => void;
  keyPrefix?: string;
}) {
  return (
    <CommandItem value={`${keyPrefix}:${asset.id}`} onSelect={() => onPick(asset.id)} title={asset.name}>
      <Check className={cn("size-3.5 shrink-0", selected ? "opacity-100" : "opacity-0")} />
      <Thumb asset={asset} className="size-8" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-xs">{truncateName(asset.name, 34)}</span>
        <span className="flex items-center gap-1 truncate text-[10px] text-muted-foreground">
          {asset.kind === "video" ? <Film className="size-2.5 shrink-0" /> : <ImageIcon className="size-2.5 shrink-0" />}
          {reason ?? `${asset.width}×${asset.height}`}
        </span>
      </span>
    </CommandItem>
  );
}
