import { analyzeTrail, type TrailAnalysis, type TrailAnalysisInput } from "./analysis";

export type TrailWorkerRequest = { id: number; input: TrailAnalysisInput };
export type TrailWorkerResponse = { id: number; result: TrailAnalysis } | { id: number; error: string };

self.onmessage = (event: MessageEvent<TrailWorkerRequest>) => {
  const { id, input } = event.data;
  try {
    const result = analyzeTrail(input);
    const transfer = [result.fields, result.curl, result.grain, result.bg].map((a) => a.buffer);
    self.postMessage({ id, result } satisfies TrailWorkerResponse, { transfer });
  } catch (error) {
    self.postMessage({ id, error: error instanceof Error ? error.message : String(error) } satisfies TrailWorkerResponse);
  }
};
