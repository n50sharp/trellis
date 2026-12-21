// The model call behind vision_analyze (v1.4.0 cu16: every model takes pictures, no capability gate; the models.toml value
// "image" is accepted and means nothing more). cu17a, owner 21 Dec 2026: the picture goes to the selected model, the one the
// chat turn is on, through the chat turn's own client (`look`). No other model stands in, whatever the reason.

import { ToolError } from "./registry.ts";
import { NO_VISION_MODEL_MESSAGE, VisionRefusedError, type VisionBackend, type VisionImage } from "./vision.ts";

export interface VisionModelEntry {
  id: string;
  provider: string;
  api: string;
  egress_profile?: string;
  capabilities?: string[];
  base_url?: string;
  baseUrl?: string;
  max_output?: number;
}

/** One question about one picture. */
export interface PictureRequest {
  image: VisionImage;
  question: string;
  sessionId: string;
  turnId?: string;
  signal?: AbortSignal;
}

/** What the model said, or its error (`status`: the HTTP status, when it answered at all). */
export type PictureReply = { text: string } | { error: string; status?: number };

/** The selected model, or why it cannot be asked; undefined when there is none. Never another model (cu17a). */
export function pickVisionModel<M extends VisionModelEntry>(selected: M | undefined): { model: M; problem?: undefined } | { model?: undefined; problem: string } | undefined {
  if (!selected) return undefined;
  if (selected.api === "anthropic-messages" || selected.api === "openai-completions") return { model: selected };
  return { problem: `the selected model ${selected.id} uses the api ${selected.api}, which Kheira cannot send pictures to. No other model was asked. Choose another model on the Welcome page.` };
}

export interface ModelVisionOptions<M extends VisionModelEntry> {
  /** The model the session is on now. */
  agentModel: (sessionId: string) => M | undefined;
  /** The chat turn's model client (agent-runtime model_call.ts lookAtPicture). */
  look: (model: M, req: PictureRequest) => Promise<PictureReply>;
  screenshot?: VisionBackend["screenshot"];
}

function clip(s: string, n: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
}

/** The provider's own error words: the `error.message` of the JSON in a "<status> <body>" error, else its text, cut short. */
function providerWords(error: string): string {
  try {
    const j = JSON.parse(error.slice(Math.max(0, error.indexOf("{"))));
    const m = j?.error?.message ?? j?.message ?? (typeof j?.error === "string" ? j.error : undefined);
    if (typeof m === "string" && m.trim()) return clip(m, 300);
  } catch {
    /* not JSON: the text itself */
  }
  return clip(error.replace(/^\d{3}\b:?/, ""), 300);
}

export function createModelVisionBackend<M extends VisionModelEntry>(o: ModelVisionOptions<M>): VisionBackend {
  return {
    ...(o.screenshot ? { screenshot: o.screenshot } : {}),
    hasModel: (sessionId) => pickVisionModel(o.agentModel(sessionId)) !== undefined,
    async analyze(req) {
      const pick = pickVisionModel(o.agentModel(req.sessionId));
      if (!pick) throw new ToolError("E_UNAVAILABLE", NO_VISION_MODEL_MESSAGE);
      if (!pick.model) throw new VisionRefusedError(pick.problem);
      const { id } = pick.model;
      const reply = await o.look(pick.model, req);
      if ("text" in reply) return reply.text;
      const { status } = reply;
      if (status === undefined || status < 400) throw new ToolError("E_UPSTREAM", `vision model ${id} did not answer: ${providerWords(reply.error)}`);
      const msg = `vision model ${id} answered HTTP ${status}: ${providerWords(reply.error)}`;
      // a client error (not 408 or 429) is the model's own answer to the picture: shown once, never retried (turn_stop.ts)
      throw status < 500 && status !== 408 && status !== 429 ? new VisionRefusedError(msg) : new ToolError("E_UPSTREAM", msg);
    },
  };
}
