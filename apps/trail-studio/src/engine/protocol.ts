export type Species = "core" | "cyan" | "orange" | "pink";

export type RampStop = { density: number; color: string };

export type Preset = {
  name: string;
  species: Record<Species, RampStop[]>;
};

export type EngineStage = "runtime" | "packages" | "pipeline";

export type RenderRequest = {
  type: "render";
  id: number;
  photo: ArrayBuffer;
  depth: ArrayBuffer;
  palette: string;
};

export type WorkerMessage =
  | { type: "status"; stage: EngineStage }
  | { type: "ready"; presets: Preset[]; defaultPalette: string }
  | {
      type: "result";
      id: number;
      width: number;
      height: number;
      rgba: ArrayBuffer;
      ms: number;
      scaled: boolean;
      noSubject: boolean;
    }
  | { type: "error"; id: number | null; message: string };
