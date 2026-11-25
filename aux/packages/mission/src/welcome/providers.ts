// Model provider presets (spec 015, tasks.md 'Provider presets'): DATA, never a branch in code.
// Model ids are only ones already named in this repository; the page also offers a free "other model id".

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
    models: [{ id: "deepseek/deepseek-v4-flash-0731", label: "DeepSeek V4 Flash", context_window: 128000, max_output: 8192, cost: zero }],
  },
  {
    id: "anthropic",
    label: "Anthropic",
    base_url: "https://api.anthropic.com",
    api: "anthropic-messages",
    key_header: "x-api-key",
    key_scheme: "",
    models: [
      { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6", context_window: 200000, max_output: 4096, cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 } },
      { id: "claude-haiku-4-5", label: "Claude Haiku 4.5", context_window: 200000, max_output: 4096, cost: { input: 1, output: 5, cache_read: 0.1, cache_write: 1.25 } },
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
      { id: "gpt-5", label: "GPT-5", context_window: 128000, max_output: 8192, cost: zero },
      { id: "gpt-4.1", label: "GPT-4.1", context_window: 128000, max_output: 8192, cost: zero },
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
    models: [{ id: "openai/gpt-4.1", label: "GPT-4.1 (OpenAI)", context_window: 128000, max_output: 8192, cost: zero }],
  },
];
