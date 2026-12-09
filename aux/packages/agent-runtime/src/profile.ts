// Sprint-4 profile keys from bus.hello with the contract defaults (schema/v1/aux-api.json bus.hello profile;
// docs/spec/05-design.md section 8 defaults; card T034 step 1). Missing file or key -> the default; a lane
// without a model uses the agent model.
import type { AgentProfile } from "./types.ts";

export interface LaneConfig {
  model: string;
  fallback: string[];
}

export interface ResolvedProfile {
  skills: string[];
  notes: { memory_chars: number; user_chars: number };
  context: {
    budget_ratio: number;
    budget_cap: number;
    tail_floor: number;
    retrieval: { k: number; max_tokens: number };
    tool_result_blob_tokens: number;
    /** T078: consecutive policy denials that end the turn (E10-S05). */
    denial_breaker: number;
  };
  lanes: { compaction: LaneConfig; curation: LaneConfig; search: LaneConfig };
  toolsets: string[];
  /** B2: post-turn review (default on), the tool-call count that makes a turn worth reviewing, the daily skills curator (default on). */
  learning: { review: boolean; min_tool_calls: number; curator: boolean };
}

export const PROFILE_DEFAULTS = {
  // R182: x3 (was 2200 / 1375). A stored value that is exactly the old default is raised to the new one on load.
  notes: { memory_chars: 6600, user_chars: 4125 },
  context: {
    // v0.10.2: 70% of the model's real window, no cap (a profile can still set a lower budget_cap)
    budget_ratio: 0.7,
    budget_cap: 1_000_000_000,
    tail_floor: 20_000,
    retrieval: { k: 5, max_tokens: 3_000 },
    tool_result_blob_tokens: 8_000,
    denial_breaker: 3,
  },
} as const;

/** Toolsets enabled when the profile names none of the sprint-4 ones explicitly. */
export const DEFAULT_MEMORY_TOOLSETS = ["memory", "history"] as const;

function num(v: unknown, d: number): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : d;
}

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function strs(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length > 0) : [];
}

function lane(v: unknown, agentModel: string, agentFallback: string[]): LaneConfig {
  const o = obj(v);
  const model = typeof o.model === "string" && o.model ? o.model : "";
  if (!model) return { model: agentModel, fallback: [...agentFallback] };
  return { model, fallback: strs(o.fallback) };
}

/**
 * The profile toolsets plus `memory` and `history` (on by default). An explicit empty `toolsets` list still gets
 * them: sprint-3 profiles never name them.
 */
export function effectiveToolsets(toolsets: readonly string[] | undefined): string[] {
  const out = [...(toolsets ?? [])];
  for (const t of DEFAULT_MEMORY_TOOLSETS) if (!out.includes(t)) out.push(t);
  return out;
}

/** R182: a notes budget stored as exactly the old default is raised to the new default; any other value is the owner's. */
function raiseOldNotesDefault(v: number, old: number, next: number): number {
  return v === old ? next : v;
}

export function resolveProfile(p: AgentProfile): ResolvedProfile {
  const raw = p as AgentProfile & Record<string, unknown>;
  const notes = obj(raw.notes);
  const ctx = obj(raw.context);
  const retrieval = obj(ctx.retrieval);
  const lanes = obj(raw.lanes);
  const fb = p.fallback ?? [];
  const D = PROFILE_DEFAULTS;
  return {
    skills: strs(raw.skills),
    notes: {
      memory_chars: raiseOldNotesDefault(num(notes.memory_chars, D.notes.memory_chars), 2200, D.notes.memory_chars),
      user_chars: raiseOldNotesDefault(num(notes.user_chars, D.notes.user_chars), 1375, D.notes.user_chars),
    },
    context: {
      budget_ratio: num(ctx.budget_ratio, D.context.budget_ratio),
      budget_cap: num(ctx.budget_cap, D.context.budget_cap),
      tail_floor: num(ctx.tail_floor, D.context.tail_floor),
      retrieval: {
        k: num(retrieval.k, D.context.retrieval.k),
        max_tokens: num(retrieval.max_tokens, D.context.retrieval.max_tokens),
      },
      tool_result_blob_tokens: num(ctx.tool_result_blob_tokens, D.context.tool_result_blob_tokens),
      denial_breaker: Math.max(1, Math.floor(num(ctx.denial_breaker, D.context.denial_breaker))),
    },
    lanes: {
      compaction: lane(lanes.compaction, p.model, fb),
      curation: lane(lanes.curation, p.model, fb),
      search: lane(lanes.search, p.model, fb),
    },
    toolsets: effectiveToolsets(p.toolsets),
    learning: {
      review: obj(raw.learning).review !== false,
      min_tool_calls: Math.max(1, Math.floor(num(obj(raw.learning).min_tool_calls, 3))),
      curator: obj(raw.learning).curator !== false,
    },
  };
}

/** v1.1.0 C18 (docs/78-v110-design.md 6.2): the only toolsets of the background agent. */
export const BACKGROUND_TOOLSETS = ["memory", "notes", "skills"] as const;

/**
 * v1.1.0 C18: the background agent's profile, whatever agents/background.toml says: no chat, no persona, its own
 * `[learning] review = false, curator = false` (it never reviews its own work or runs the in-agent curator; it RUNS the
 * curator as a job), toolsets memory, notes and skills only, the curation lane for its model jobs. No day budget and no
 * token cap (R189).
 */
export function resolveBackgroundProfile(p: AgentProfile): ResolvedProfile {
  const r = resolveProfile(p);
  return { ...r, toolsets: [...BACKGROUND_TOOLSETS], learning: { ...r.learning, review: false, curator: false } };
}
