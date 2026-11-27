// B2 (card t_e2ac88e6) item 4: choose the node's embedder. "minilm" = the real all-MiniLM-L6-v2 model (meaning-based
// search); when it cannot load (no model file, onnxruntime missing, corrupt file) fall back to the feature-hash
// embedder and log a warning, so memory search keeps working. "hash" = test-only feature hashing, "off" = none.
import { HashEmbedder, type Embedder, type EmbedLogFn } from "./embed.ts";
import { MiniLmEmbedder, type MiniLmLoadOptions } from "./minilm.ts";

export type EmbedderChoice = "hash" | "minilm" | "off";

export interface SelectEmbedderOptions {
  stateDir?: string;
  modelDir?: string;
  log?: EmbedLogFn;
  /** Test seam: replaces MiniLmEmbedder.load. */
  load?: (o: MiniLmLoadOptions) => Promise<Embedder>;
}

export interface SelectedEmbedder {
  embedder: Embedder | null;
  /** The embedder actually in use ("hash" after a failed minilm load). */
  mode: EmbedderChoice;
  fellBack: boolean;
}

export async function selectEmbedder(mode: EmbedderChoice, o: SelectEmbedderOptions = {}): Promise<SelectedEmbedder> {
  if (mode === "off") return { embedder: null, mode, fellBack: false };
  if (mode === "hash") return { embedder: new HashEmbedder(), mode, fellBack: false };
  try {
    const load = o.load ?? ((x: MiniLmLoadOptions) => MiniLmEmbedder.load(x));
    const embedder = await load({
      ...(o.stateDir !== undefined ? { stateDir: o.stateDir } : {}),
      ...(o.modelDir !== undefined ? { modelDir: o.modelDir } : {}),
    });
    return { embedder, mode: "minilm", fellBack: false };
  } catch (err) {
    o.log?.("warn", "minilm embedder could not load; falling back to the hash embedder (search is keyword-weighted, not meaning-based)", {
      error: err instanceof Error ? err.message : String(err),
    });
    return { embedder: new HashEmbedder(), mode: "hash", fellBack: true };
  }
}
