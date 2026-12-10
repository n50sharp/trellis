// Usage and cost accounting per model call for @trellis/agent-runtime (E20-S04).
// Spec: schema/v1/events.json kind `usage`, docs/spikes/X1-pi-socket.md section 3.

import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import type { CatalogModel, TurnUsageSummary } from "./types.ts";

export interface UsageEventPayload {
  provider: string;
  model: string;
  lane: "main" | "compaction" | "curation" | "search" | "btw";
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
  cost?: number;
  unpriced?: boolean;
  billed: boolean;
}

export function emptyTurnUsage(): TurnUsageSummary {
  return { input: 0, output: 0, cache_read: 0, cache_write: 0, cost: 0 };
}

export function addTurnUsage(acc: TurnUsageSummary, call: UsageEventPayload): void {
  acc.input += call.input;
  acc.output += call.output;
  acc.cache_read += call.cache_read;
  acc.cache_write += call.cache_write;
  if (typeof call.cost === "number") acc.cost += call.cost;
}

/** Estimates character count of an LLM message transcript for chars/4 fallback estimation. */
export function estimateMessagesChars(messages: readonly Message[]): number {
  let chars = 0;
  for (const m of messages) {
    if (typeof m.content === "string") {
      chars += m.content.length;
    } else if (Array.isArray(m.content)) {
      for (const block of m.content) {
        if ("text" in block && typeof block.text === "string") chars += block.text.length;
        else if ("thinking" in block && typeof block.thinking === "string") chars += block.thinking.length;
        else if (block.type === "toolCall") {
          chars += block.name.length + JSON.stringify(block.arguments ?? {}).length;
        }
      }
    }
  }
  return chars;
}

function estimateContentChars(content: AssistantMessage["content"]): number {
  let chars = 0;
  for (const block of content) {
    if (block.type === "text") chars += block.text.length;
    else if (block.type === "thinking") chars += block.thinking.length;
    else if (block.type === "toolCall") chars += block.name.length + JSON.stringify(block.arguments ?? {}).length;
  }
  return chars;
}

function tokensFromChars(chars: number): number {
  return chars > 0 ? Math.ceil(chars / 4) : 0;
}

/**
 * Builds the `usage` ledger payload for one model call.
 * `billed: true` when the provider returned token counts; `billed: false` when estimated as chars/4.
 */
export function computeCallUsage(
  msg: AssistantMessage,
  catalogModel: CatalogModel,
  estimatedInputChars: number,
): UsageEventPayload {
  const u = msg.usage;
  const hasProviderUsage = Boolean(
    u && (u.input > 0 || u.output > 0 || u.cacheRead > 0 || u.cacheWrite > 0 || u.totalTokens > 0),
  );

  const input = hasProviderUsage ? Math.max(0, Math.trunc(u.input)) : tokensFromChars(estimatedInputChars);
  const output = hasProviderUsage
    ? Math.max(0, Math.trunc(u.output))
    : tokensFromChars(estimateContentChars(msg.content));
  const cache_read = hasProviderUsage ? Math.max(0, Math.trunc(u.cacheRead)) : 0;
  const cache_write = hasProviderUsage ? Math.max(0, Math.trunc(u.cacheWrite)) : 0;

  const rates = catalogModel.cost as Partial<CatalogModel["cost"]> | undefined;
  const hasRate =
    rates !== undefined &&
    ((typeof rates.input === "number" && Number.isFinite(rates.input)) ||
      (typeof rates.output === "number" && Number.isFinite(rates.output)) ||
      (typeof rates.cache_read === "number" && Number.isFinite(rates.cache_read)) ||
      (typeof rates.cache_write === "number" && Number.isFinite(rates.cache_write)));

  if (!hasRate) {
    return {
      provider: catalogModel.provider,
      model: catalogModel.id,
      lane: "main",
      input,
      output,
      cache_read,
      cache_write,
      unpriced: true,
      billed: hasProviderUsage,
    };
  }

  const longWrite = hasProviderUsage ? Math.max(0, Math.trunc(u.cacheWrite1h ?? 0)) : 0;
  const shortWrite = Math.max(0, cache_write - longWrite);
  const inRate = typeof rates.input === "number" && Number.isFinite(rates.input) ? rates.input : 0;
  const outRate = typeof rates.output === "number" && Number.isFinite(rates.output) ? rates.output : 0;
  const crRate = typeof rates.cache_read === "number" && Number.isFinite(rates.cache_read) ? rates.cache_read : 0;
  const cwRate = typeof rates.cache_write === "number" && Number.isFinite(rates.cache_write) ? rates.cache_write : 0;
  const cost =
    (inRate * input +
      outRate * output +
      crRate * cache_read +
      cwRate * shortWrite +
      inRate * 2 * longWrite) /
    1_000_000;

  return {
    provider: catalogModel.provider,
    model: catalogModel.id,
    lane: "main",
    input,
    output,
    cache_read,
    cache_write,
    cost,
    billed: hasProviderUsage,
  };
}
