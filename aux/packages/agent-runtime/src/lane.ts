// Compaction lane model calls (card T034 steps 3 and 7; docs/spec/03-architecture.md A4, ADR-005). The summary
// prompt goes through the same core net.request path as main turns (makeCoreFetch, purpose "model"); every call
// writes a `usage` event with lane "compaction". The lane tries its model, then its fallback list.
import { normalizeContext, type AssistantMessage, type Message, type Tool } from "@earendil-works/pi-ai";
import { stream as anthropicStream } from "@earendil-works/pi-ai/api/anthropic-messages";
import { stream as openaiStream } from "@earendil-works/pi-ai/api/openai-completions";
import type { SummarizeFn } from "@trellis/context";
import { makeCoreFetch, PLACEHOLDER_API_KEY } from "./fetch.ts";
import type { LaneConfig } from "./profile.ts";
import { resolveCatalogModel, toPiModel, type CatalogModel } from "./types.ts";
import { computeCallUsage, type UsageEventPayload } from "./usage.ts";

export interface LaneOptions {
  lane: "compaction" | "curation" | "search";
  config: LaneConfig;
  catalog: readonly CatalogModel[];
  coreEndpoint: string;
  /** Ledger-first usage write; awaited before the summary is returned. */
  onUsage(u: UsageEventPayload): Promise<void>;
}

const LANE_SYSTEM = "You write compact, faithful summaries for an agent's memory. Follow the format you are given exactly.";

function textOf(msg: AssistantMessage): string {
  return msg.content
    .filter((b): b is { type: "text"; text: string } => b.type === "text")
    .map((b) => b.text)
    .join("");
}

/** A SummarizeFn for @trellis/context compact() and handover() on the given lane. */
export function makeLaneSummarize(o: LaneOptions): SummarizeFn {
  return async (prompt, { signal }) => {
    const ids = [o.config.model, ...o.config.fallback];
    const errors: string[] = [];
    for (const id of ids) {
      const model = resolveCatalogModel(o.catalog, id);
      if (!model) {
        errors.push(`${id}: not in the model catalog`);
        continue;
      }
      if (model.api !== "anthropic-messages" && model.api !== "openai-completions") {
        errors.push(`${id}: unsupported api ${model.api}`);
        continue;
      }
      const ctx = normalizeContext({
        systemPrompt: LANE_SYSTEM,
        messages: [{ role: "user", content: [{ type: "text", text: prompt }], timestamp: 0 }],
      });
      const call = model.api === "anthropic-messages" ? anthropicStream : openaiStream;
      let msg: AssistantMessage;
      try {
        const s = call(toPiModel(model) as never, ctx, {
          apiKey: PLACEHOLDER_API_KEY,
          fetch: makeCoreFetch(o.coreEndpoint, model.egress_profile, "model"),
          maxRetries: 0,
          signal,
        });
        msg = await s.result();
      } catch (e) {
        errors.push(`${id}: ${e instanceof Error ? e.message : String(e)}`);
        continue;
      }
      if (msg.stopReason === "error" || msg.stopReason === "aborted") {
        errors.push(`${id}: ${msg.errorMessage ?? msg.stopReason}`);
        if (signal.aborted) break;
        continue;
      }
      const usage = { ...computeCallUsage(msg, model, prompt.length + LANE_SYSTEM.length), lane: o.lane };
      await o.onUsage(usage);
      return { text: textOf(msg), model: model.id, usage };
    }
    throw new Error(`${o.lane} lane failed: ${errors.join("; ") || "no model"}`);
  };
}

export interface LaneChatRequest {
  system: string;
  messages: Message[];
  tools: Tool[];
  signal: AbortSignal;
}

/** One model call on a lane with tool declarations; returns the assistant message (text and/or tool calls). */
export type LaneChatFn = (req: LaneChatRequest) => Promise<{ message: AssistantMessage; model: string }>;

/**
 * B2: a tool-capable call on the lane (the post-turn review runs a short tool loop on `curation`). Same path as
 * makeLaneSummarize: core net.request, model then fallbacks, every call writes a `usage` event with the lane name.
 */
export function makeLaneChat(o: LaneOptions): LaneChatFn {
  return async ({ system, messages, tools, signal }) => {
    const ids = [o.config.model, ...o.config.fallback];
    const errors: string[] = [];
    for (const id of ids) {
      const model = resolveCatalogModel(o.catalog, id);
      if (!model) {
        errors.push(`${id}: not in the model catalog`);
        continue;
      }
      if (model.api !== "anthropic-messages" && model.api !== "openai-completions") {
        errors.push(`${id}: unsupported api ${model.api}`);
        continue;
      }
      const ctx = normalizeContext({ systemPrompt: system, messages, tools });
      const call = model.api === "anthropic-messages" ? anthropicStream : openaiStream;
      let msg: AssistantMessage;
      try {
        const s = call(toPiModel(model) as never, ctx, {
          apiKey: PLACEHOLDER_API_KEY,
          fetch: makeCoreFetch(o.coreEndpoint, model.egress_profile, "model"),
          maxRetries: 0,
          signal,
        });
        msg = await s.result();
      } catch (e) {
        errors.push(`${id}: ${e instanceof Error ? e.message : String(e)}`);
        continue;
      }
      if (msg.stopReason === "error" || msg.stopReason === "aborted") {
        errors.push(`${id}: ${msg.errorMessage ?? msg.stopReason}`);
        if (signal.aborted) break;
        continue;
      }
      const chars = system.length + JSON.stringify(messages).length + JSON.stringify(tools).length;
      await o.onUsage({ ...computeCallUsage(msg, model, chars), lane: o.lane });
      return { message: msg, model: model.id };
    }
    throw new Error(`${o.lane} lane failed: ${errors.join("; ") || "no model"}`);
  };
}
