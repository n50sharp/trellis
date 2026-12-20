// The built-in table of known model
// windows and max outputs, and the 70% rules built on it. Seeded from Hermes agent/model_metadata.py
// DEFAULT_CONTEXT_LENGTHS (longest key wins, substring match on the lowercased id). Pure data and functions with no
// imports, so aux-node and mission import it by relative path.
//
// Lookup order for a model's window: explicit models.toml value (the owner set it) > live value from the provider's
// /v1/models > this table > a safe default. Nothing here is an allow-list: an id the table does not know still works.

/** Cheng 27 Nov: working context and the per-turn input maximum are 70% of the model's real window. */
export const WINDOW_FRACTION = 0.7;
/** Safe default when nothing says how big the window is. */
export const DEFAULT_WINDOW = 128_000;
export const DEFAULT_MAX_OUTPUT = 8_192;
/** Model calls per turn assumed for the per-turn cap when the profile sets no `caps.turns`. */
export const DEFAULT_MAX_CALLS_PER_TURN = 25;
/** The per-turn input cap the setup wrote before the scaled caps: an old preset, replaced by the scaled value. */
export const LEGACY_TURN_INPUT_CAP = 2_000_000;
/** Windows the old Welcome presets wrote by hand; a models.toml value equal to one of these is an old preset. */
export const LEGACY_PRESET_WINDOWS: readonly number[] = [128_000, 200_000];
/** The output cap the old Claude presets wrote by hand (4096); 8192 may be the owner's own, so it is left alone. */
export const LEGACY_PRESET_OUTPUTS: readonly number[] = [4_096];

export interface ModelLimits {
  window: number;
  max_output: number;
}

export interface ModelCapabilities {
  image: boolean;
  computer_use: boolean;
}

const CU_MIN_MMDD = 1214;
const CU_MIN_YYYYMMDD = 20261214;

function isValidMonthDay(mm: number, dd: number): boolean {
  return mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31;
}

function isDateAtLeast1214(digits: string): boolean {
  if (digits.length === 4) {
    const mm = Number(digits.slice(0, 2));
    const dd = Number(digits.slice(2, 4));
    return isValidMonthDay(mm, dd) && Number(digits) >= CU_MIN_MMDD;
  }
  if (digits.length === 8) {
    const mm = Number(digits.slice(4, 6));
    const dd = Number(digits.slice(6, 8));
    return isValidMonthDay(mm, dd) && Number(digits) >= CU_MIN_YYYYMMDD;
  }
  return false;
}

/**
 * Capabilities known from the built-in table (v1.4.0 cu5, design section 5).
 * DeepSeek-V4.1-Flash-1214 (and later dated 1214+ ids) and deepseek-flash are trained
 * for computer use. `image` is true for every id (cu16, owner 20 Dec 2026: all models take pictures; it is what Welcome writes,
 * nothing gates on it).
 */
export function lookupModelCapabilities(id: string): ModelCapabilities {
  const trimmed = id.trim().toLowerCase();
  const slash = trimmed.lastIndexOf("/");
  const bare = (slash >= 0 ? trimmed.slice(slash + 1) : trimmed).replace(/:.*$/, "");
  if (bare === "deepseek-flash") return { image: true, computer_use: true };
  const m = /^(?:deepseek-v4\.1-flash|deepseek-flash)-(\d{4}|\d{8})$/.exec(bare);
  const cu = m !== null && isDateAtLeast1214(m[1]!);
  return { image: true, computer_use: cu };
}

const K = 1000;
const M = 1_000_000;
const MI = 1_048_576;

// [key, window, max_output]. Keys are lowercase; the longest matching key wins.
const TABLE: ReadonlyArray<readonly [string, number, number]> = [
  // Anthropic (bare ids, also matched inside "anthropic/..." slugs)
  ["claude-fable-5", M, 64 * K], ["claude-fable", M, 64 * K], ["claude-mythos", M, 64 * K],
  ["claude-opus-5", M, 64 * K], ["claude-sonnet-5", M, 64 * K], ["claude-haiku-5", M, 64 * K],
  ["claude-opus-4-8", M, 64 * K], ["claude-opus-4.8", M, 64 * K], ["claude-opus-4-7", M, 64 * K], ["claude-opus-4.7", M, 64 * K],
  ["claude-opus-4-6", M, 64 * K], ["claude-opus-4.6", M, 64 * K], ["claude-sonnet-4-6", M, 64 * K], ["claude-sonnet-4.6", M, 64 * K],
  ["claude-haiku-4-5", 200 * K, 64 * K], ["claude-haiku-4.5", 200 * K, 64 * K],
  ["claude", 200 * K, 32 * K],
  // OpenAI
  ["gpt-6", 1_050_000, 128 * K], ["gpt-5.6", 1_050_000, 128 * K], ["gpt-5.5", 1_050_000, 128 * K],
  ["gpt-5.4-nano", 400 * K, 128 * K], ["gpt-5.4-mini", 400 * K, 128 * K], ["gpt-5.4", 1_050_000, 128 * K],
  ["gpt-5.3-codex-spark", 128 * K, 32 * K], ["gpt-5.1-chat", 128 * K, 16 * K],
  ["gpt-5", 400 * K, 128 * K], ["gpt-4.1", 1_047_576, 32_768], ["gpt-4", 128 * K, 16 * K],
  // Google
  ["gemini", MI, 65_536],
  ["gemma-4", 256 * K, 8 * K], ["gemma4", 256 * K, 8 * K], ["gemma-3", 131_072, 8 * K], ["gemma", 8_192, 4 * K],
  // DeepSeek: the V4 family (and the chat/reasoner aliases) is 1M, older ones 128k
  ["deepseek-v4-pro", M, 64 * K], ["deepseek-v4.1-flash", M, 64 * K], ["deepseek-v4-flash", M, 64 * K],
  ["deepseek-chat", M, 64 * K], ["deepseek-reasoner", M, 64 * K], ["deepseek-flash", M, 64 * K],
  ["deepseek", 128 * K, 8 * K],
  // Meta, Thinking Machines
  ["llama", 131_072, 8 * K], ["muse-spark", MI, 64 * K], ["inkling", MI, 32 * K],
  // Qwen
  ["qwen3.8-max", M, 64 * K], ["qwen3.8-flash", M, 64 * K], ["qwen3.6-plus", MI, 64 * K], ["qwen3.7-plus", MI, 64 * K],
  ["qwen3-coder-plus", M, 64 * K], ["qwen3-coder", 262_144, 64 * K], ["qwen3-max", 262_144, 32 * K], ["qwen", 131_072, 8 * K],
  // MiniMax
  ["minimax-m3", M, 64 * K], ["minimax", 204_800, 32 * K],
  // GLM
  ["glm-5.3", MI, 64 * K], ["glm-5.2:free", 256 * K, 32 * K], ["glm-5.2", MI, 64 * K],
  ["glm-5.1", 204_800, 32 * K], ["glm-5-turbo", 202_752, 32 * K], ["glm-5v-turbo", 202_752, 32 * K], ["glm-5", 204_800, 32 * K],
  ["glm-4.7-flash", 202_752, 32 * K], ["glm-4.7", 204_800, 32 * K], ["glm-4.6v", 131_072, 16 * K], ["glm-4.6", 204_800, 32 * K],
  ["glm", 202_752, 32 * K],
  // xAI
  ["grok-composer", 200 * K, 32 * K], ["grok-build-latest", 500 * K, 64 * K], ["grok-build", 256 * K, 64 * K],
  ["grok-code-fast", 256 * K, 32 * K], ["grok-2-vision", 8_192, 4 * K], ["grok-4-fast", 2 * M, 64 * K],
  ["grok-4.20", M, 64 * K], ["grok-4.7", 500 * K, 64 * K], ["grok-4.6", 500 * K, 64 * K], ["grok-4.5", 500 * K, 64 * K],
  ["grok-4.3", M, 64 * K], ["grok-4", 256 * K, 64 * K], ["grok-3", 131_072, 16 * K], ["grok-2", 131_072, 16 * K], ["grok", 131_072, 16 * K],
  // Kimi, Solar, Hunyuan, NVIDIA, Xiaomi MiMo and others
  ["kimi-k3", MI, 64 * K], ["kimi", 262_144, 32 * K],
  ["solar-open2", 262_144, 32 * K], ["solar-pro3", 131_072, 16 * K], ["solar-pro2", 65_536, 8 * K], ["solar-mini", 32_768, 4 * K], ["solar-", 524_288, 32 * K],
  ["hy4-preview", MI, 64 * K], ["hy3", 262_144, 32 * K],
  ["x-preview-f", MI, 64 * K], ["ox-alpha", MI, 64 * K], ["union-alpha", 262_144, 32 * K],
  ["nemotron-3.5-lightning", M, 64 * K], ["nemotron-3.5-super-vl", M, 64 * K], ["nemotron", 131_072, 16 * K],
  ["laguna", 262_144, 32 * K], ["trinity", 262_144, 32 * K], ["elephant", 262_144, 32 * K],
  ["mimo-v2-omni", 262_144, 32 * K], ["mimo-v2-flash", 262_144, 32 * K], ["mimo", MI, 64 * K],
  ["kimi-k2", 262_144, 32 * K], ["deepseek-v3.2", 65_536, 8 * K],
];

const SORTED = [...TABLE].sort((a, b) => b[0].length - a[0].length);

/** The table's limits for a model id (provider prefix and date suffix tolerated), or undefined when it knows none. */
export function lookupModelLimits(id: string): ModelLimits | undefined {
  const needle = id.toLowerCase();
  for (const [key, window, max_output] of SORTED) {
    if (needle.includes(key)) return { window, max_output };
  }
  return undefined;
}

const pos = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : undefined);

export interface ResolveInput {
  id: string;
  /** The value the owner wrote in models.toml, if any. */
  explicit?: number;
  /** The context_length the provider's /v1/models reported, if known. */
  live?: number;
}

/** Window by the lookup order: explicit > live > table > DEFAULT_WINDOW. */
export function resolveWindow(i: ResolveInput): number {
  return pos(i.explicit) ?? pos(i.live) ?? lookupModelLimits(i.id)?.window ?? DEFAULT_WINDOW;
}

/** Max output by the same order. */
export function resolveMaxOutput(i: { id: string; explicit?: number; live?: number }): number {
  return pos(i.explicit) ?? pos(i.live) ?? lookupModelLimits(i.id)?.max_output ?? DEFAULT_MAX_OUTPUT;
}

/**
 * A models.toml context_window smaller than the known value (live /v1/models or built-in table) is
 * treated as an old setup value and raised, unless the entry has `pinned = true` (owner's explicit choice).
 * Never lowers an owner's larger value.
 */
export function upgradeLegacyWindow(id: string, current: number, opts?: { live?: number; pinned?: boolean }): number | undefined {
  if (opts?.pinned) return undefined;
  const known = pos(opts?.live) ?? lookupModelLimits(id)?.window;
  return known !== undefined && current < known ? known : undefined;
}

/** Same for max_output (raised when smaller than live or table, unless `pinned = true`). */
export function upgradeLegacyMaxOutput(id: string, current: number, opts?: { live?: number; pinned?: boolean }): number | undefined {
  if (opts?.pinned) return undefined;
  const known = pos(opts?.live) ?? lookupModelLimits(id)?.max_output;
  return known !== undefined && current < known ? known : undefined;
}

interface ModelSig {
  prefix: string;
  words: string[];
  versions: string[][];
}

function parseModelSig(raw: string): ModelSig {
  const s = raw.trim().toLowerCase();
  const slash = s.lastIndexOf("/");
  const prefix = slash >= 0 ? s.slice(0, slash) : "";
  const bare = (slash >= 0 ? s.slice(slash + 1) : s).replace(/-(?:\d{4}|\d{6}|\d{8})$/, "");
  const words: string[] = [];
  const versions: string[][] = [];
  for (const tok of bare.split(/[\s/_-]+/).filter(Boolean)) {
    if (/^v?\d+(?:\.\d+)*$/.test(tok)) {
      versions.push(tok.replace(/^v/, "").split("."));
    } else {
      words.push(tok);
    }
  }
  return { prefix, words, versions };
}

function compareSigs(a: ModelSig, b: ModelSig): 0 | 1 | 2 {
  if (a.words.length === 0 || a.words.join(" ") !== b.words.join(" ")) return 0;
  if (a.versions.length !== b.versions.length) return 0;
  let tier: 1 | 2 = 1;
  for (let i = 0; i < a.versions.length; i++) {
    const va = a.versions[i]!;
    const vb = b.versions[i]!;
    if (va[0] !== vb[0]) return 0;
    if (va.length > 1 && vb.length > 1) {
      if (va.join(".") !== vb.join(".")) return 0;
    } else if (va.length !== vb.length) {
      tier = 2;
    }
  }
  return tier;
}

/**
 * Match a stale model id against a provider's live list loosely (case, spacing, version punctuation,
 * e.g. "Deepseek v4.1 flash" -> "deepseek/deepseek-v4-flash-0731"). Returns undefined when already listed, when nothing
 * matches, or when the match would be ambiguous. Never crosses model families or major versions.
 */
export function matchStaleModel<T extends { id: string; label?: string }>(modelId: string, listed: readonly T[]): T | undefined {
  const trimmed = modelId.trim();
  if (!trimmed || listed.length === 0) return undefined;
  if (listed.some((m) => m.id === trimmed)) return undefined;

  const needle = parseModelSig(trimmed);
  let bestTier = 99;
  let best: T[] = [];
  for (const cand of listed) {
    const tId = compareSigs(needle, parseModelSig(cand.id));
    const tLabel = cand.label ? compareSigs(needle, parseModelSig(cand.label)) : 0;
    const tier = tId && tLabel ? Math.min(tId, tLabel) : (tId || tLabel);
    if (!tier) continue;
    if (tier < bestTier) {
      bestTier = tier;
      best = [cand];
    } else if (tier === bestTier) {
      best.push(cand);
    }
  }
  if (best.length === 1) return best[0];
  if (best.length > 1 && needle.prefix) {
    const samePrefix = best.filter((c) => parseModelSig(c.id).prefix === needle.prefix);
    if (samePrefix.length === 1) return samePrefix[0];
  }
  return undefined;
}

/** Per-turn input-token maximum: 0.70 x window x max model calls per turn. */
export function scaledTurnInputCap(window: number, maxCalls: number = DEFAULT_MAX_CALLS_PER_TURN): number {
  return Math.floor(WINDOW_FRACTION * window * Math.max(1, maxCalls));
}

/**
 * The cap the turn runs under. No explicit value, or the old 2,000,000 preset: the scaled value (the old preset never
 * lowers a larger scaled one, and a model with a small window keeps at least the old preset). Any other explicit
 * owner value stays as written.
 */
export function effectiveTurnInputCap(explicit: number | undefined, window: number, maxCalls?: number): number {
  const scaled = scaledTurnInputCap(window, maxCalls);
  if (explicit === undefined) return scaled;
  if (explicit === LEGACY_TURN_INPUT_CAP) return Math.max(explicit, scaled);
  return explicit;
}
