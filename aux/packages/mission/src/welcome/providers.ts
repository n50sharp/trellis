// Model provider presets (spec 015, tasks.md 'Provider presets'): DATA, never a branch in code.
// Model ids are only ones already named in this repository; the page also offers a free "other model id".

import { DEFAULT_MAX_OUTPUT, DEFAULT_WINDOW, lookupModelLimits } from "../../../agent-runtime/src/model_table.ts";

export interface ProviderCost {
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
}

export interface ProviderModel {
  id: string;
  label: string;
  context_window: number;
  max_output: number;
  cost?: ProviderCost;
  /** The model can think before it answers, so Welcome offers a reasoning effort for it (V13J). */
  reasoning?: true;
}

export interface ProviderPreset {
  id: string;
  label: string;
  base_url: string;
  api: "openai-completions" | "anthropic-messages";
  key_header: string;
  key_scheme: string;
  models: ProviderModel[];
  default?: boolean;
}

/** A preset model: its window and max output come from the built-in model table, never typed by hand here. */
function preset(id: string, label: string, cost: ProviderCost, can?: "reasoning"): ProviderModel {
  const known = lookupModelLimits(id);
  return { id, label, context_window: known?.window ?? DEFAULT_WINDOW, max_output: known?.max_output ?? DEFAULT_MAX_OUTPUT, cost, ...(can ? { reasoning: true } : {}) };
}

const zero: ProviderCost = { input: 0, output: 0, cache_read: 0, cache_write: 0 };

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: "nous",
    label: "Nous Research",
    base_url: "https://inference-api.nousresearch.com/v1",
    api: "openai-completions",
    key_header: "Authorization",
    key_scheme: "Bearer",
    default: true,
    models: [preset("deepseek/deepseek-v4-flash-0731", "DeepSeek V4 Flash", zero, "reasoning")],
  },
  {
    id: "anthropic",
    label: "Anthropic",
    base_url: "https://api.anthropic.com",
    api: "anthropic-messages",
    key_header: "x-api-key",
    key_scheme: "",
    models: [
      preset("claude-sonnet-4-6", "Claude Sonnet 4.6", { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 }, "reasoning"),
      preset("claude-haiku-4-5", "Claude Haiku 4.5", { input: 1, output: 5, cache_read: 0.1, cache_write: 1.25 }, "reasoning"),
    ],
  },
  {
    id: "openai",
    label: "OpenAI",
    base_url: "https://api.openai.com/v1",
    api: "openai-completions",
    key_header: "Authorization",
    key_scheme: "Bearer",
    models: [
      preset("gpt-5", "GPT-5", zero, "reasoning"),
      preset("gpt-4.1", "GPT-4.1", zero),
    ],
  },
  {
    id: "google",
    label: "Google",
    base_url: "https://generativelanguage.googleapis.com/v1beta/openai",
    api: "openai-completions",
    key_header: "Authorization",
    key_scheme: "Bearer",
    models: [],
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    base_url: "https://openrouter.ai/api/v1",
    api: "openai-completions",
    key_header: "Authorization",
    key_scheme: "Bearer",
    models: [preset("openai/gpt-4.1", "GPT-4.1 (OpenAI)", zero)],
  },
  // K54 card 4: local Claude Code subscription CLI (no API key, no cost tracking; pinned from plugin model_catalog.py).
  {
    id: "claude",
    label: "Claude Code (subscription)",
    base_url: "https://api.anthropic.com",
    api: "anthropic-messages",
    key_header: "",
    key_scheme: "",
    models: [
      preset("claude-sonnet-5-5[1m]", "Claude Sonnet 5.5", zero, "reasoning"),
      preset("claude-sonnet-5[1m]", "Claude Sonnet 5", zero, "reasoning"),
      preset("claude-haiku-5-5[1m]", "Claude Haiku 5.5", zero, "reasoning"),
      preset("claude-haiku-4-5-20251001", "Claude Haiku 4.5", zero, "reasoning"),
      preset("claude-opus-5-5[1m]", "Claude Opus 5.5", zero, "reasoning"),
      preset("claude-opus-5[1m]", "Claude Opus 5", zero, "reasoning"),
      preset("claude-opus-4-8[1m]", "Claude Opus 4.8", zero, "reasoning"),
      preset("claude-fable-5-2[1m]", "Claude Fable 5.2 (usage credits on Pro)", zero, "reasoning"),
      preset("claude-fable-5-1[1m]", "Claude Fable 5.1 (usage credits on Pro)", zero, "reasoning"),
    ],
  },
];
