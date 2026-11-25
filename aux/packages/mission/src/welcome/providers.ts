// Model provider presets (spec 015, tasks.md 'Provider presets'): DATA, never a branch in code.
// STUB(T196): the five presets (nous default, anthropic, openai, google, openrouter) are filled by T196.

export interface ProviderModel {
  id: string;
  label: string;
  context_window: number;
  max_output: number;
  cost?: unknown;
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

export const PROVIDER_PRESETS: ProviderPreset[] = [];
