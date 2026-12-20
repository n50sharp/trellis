// The model call behind vision_analyze: the agent's own model (v1.4.0 cu16, owner 20 Dec 2026: every model takes pictures,
// no capability gate; the models.toml value "image" is still accepted and means nothing more). Only when the agent's model
// speaks an API this file cannot build a request for (or there is none) does the first catalog model that can be called take
// over. The request goes through `fetchFor(model)`: the agent's core egress fetch for that model's egress
// profile, which adds the credential; this file never sees a key.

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

export type VisionFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal },
) => Promise<{ status: number; text(): Promise<string> }>;

/** cu16: every model, existing and future, takes pictures; the flag is not read. */
export function acceptsImages(_m: VisionModelEntry): boolean {
  return true;
}

/** The agent's own model when its API can be called here, else the first catalog model that can; undefined when there is none. */
export function pickVisionModel(catalog: readonly VisionModelEntry[], agentModel: VisionModelEntry | undefined): { model: VisionModelEntry; via: "agent" | "configured" } | undefined {
  const supported = (m: VisionModelEntry) => acceptsImages(m) && (m.api === "anthropic-messages" || m.api === "openai-completions");
  if (agentModel && supported(agentModel)) return { model: agentModel, via: "agent" };
  const other = catalog.find(supported);
  return other ? { model: other, via: "configured" } : undefined;
}

export interface ModelVisionOptions {
  catalog: () => readonly VisionModelEntry[];
  /** The model the agent is running on now. */
  agentModel: (agentId: string) => VisionModelEntry | undefined;
  fetchFor: (model: VisionModelEntry) => VisionFetch;
  screenshot?: VisionBackend["screenshot"];
  maxTokens?: number;
}

const trimSlash = (s: string) => s.replace(/\/+$/, "");

function clip(s: string, n: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
}

/** The provider's own error words: the `error.message` of a JSON body, else the body itself, cut short. */
function providerWords(body: string): string {
  try {
    const j = JSON.parse(body);
    const m = j?.error?.message ?? j?.message ?? (typeof j?.error === "string" ? j.error : undefined);
    if (typeof m === "string" && m.trim()) return clip(m, 200);
  } catch {
    /* not JSON: the text itself */
  }
  return clip(body, 200);
}

export function buildVisionRequest(model: VisionModelEntry, image: VisionImage, question: string, maxTokens: number): { url: string; headers: Record<string, string>; body: string } {
  const base = model.baseUrl ?? model.base_url;
  if (model.api === "anthropic-messages") {
    const root = trimSlash(base ?? "https://api.anthropic.com").replace(/\/v1$/, "");
    return {
      url: `${root}/v1/messages`,
      headers: { "content-type": "application/json", "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model: model.id,
        max_tokens: maxTokens,
        messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: image.mediaType, data: image.base64 } }, { type: "text", text: question }] }],
      }),
    };
  }
  return {
    url: `${trimSlash(base ?? "https://api.openai.com/v1")}/chat/completions`,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: model.id,
      max_tokens: maxTokens,
      messages: [{ role: "user", content: [{ type: "text", text: question }, { type: "image_url", image_url: { url: `data:${image.mediaType};base64,${image.base64}` } }] }],
    }),
  };
}

export function parseVisionReply(api: string, text: string): string {
  let j: any;
  try {
    j = JSON.parse(text);
  } catch {
    throw new ToolError("E_UPSTREAM", `the vision model sent no JSON: ${clip(text, 160)}`);
  }
  if (api === "anthropic-messages") {
    return (Array.isArray(j?.content) ? j.content : []).filter((c: any) => c?.type === "text" && typeof c.text === "string").map((c: any) => c.text).join("\n").trim();
  }
  const c = j?.choices?.[0]?.message?.content;
  if (typeof c === "string") return c.trim();
  if (Array.isArray(c)) return c.map((p: any) => (typeof p?.text === "string" ? p.text : "")).join("\n").trim();
  return "";
}

export function createModelVisionBackend(o: ModelVisionOptions): VisionBackend {
  return {
    ...(o.screenshot ? { screenshot: o.screenshot } : {}),
    hasModel: (agentId) => Boolean(pickVisionModel(o.catalog(), o.agentModel(agentId))),
    async analyze({ image, question, agentId, signal }) {
      const pick = pickVisionModel(o.catalog(), o.agentModel(agentId));
      if (!pick) throw new ToolError("E_UNAVAILABLE", NO_VISION_MODEL_MESSAGE);
      const req = buildVisionRequest(pick.model, image, question, o.maxTokens ?? 1024);
      let res: Awaited<ReturnType<VisionFetch>>;
      try {
        res = await o.fetchFor(pick.model)(req.url, { method: "POST", headers: req.headers, body: req.body, signal });
      } catch (e) {
        throw new ToolError("E_UPSTREAM", `vision model ${pick.model.id} unreachable: ${clip(e instanceof Error ? e.message : String(e), 160)}`);
      }
      const body = await res.text();
      if (res.status >= 400) {
        const msg = `vision model ${pick.model.id} answered HTTP ${res.status}: ${providerWords(body)}`;
        // a client error (not 408 or 429) is the model's own answer to the picture: shown once, never retried (turn_stop.ts)
        throw res.status < 500 && res.status !== 408 && res.status !== 429 ? new VisionRefusedError(msg) : new ToolError("E_UPSTREAM", msg);
      }
      return parseVisionReply(pick.model.api, body);
    },
  };
}
