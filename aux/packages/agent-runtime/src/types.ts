// Types and model catalog helpers for @trellis/agent-runtime.
// Spec: schema/v1/aux-api.json, docs/spec/05-design.md section 6.1, docs/spikes/X1-pi-socket.md.
// V13J: the owner's reasoning effort per model (`reasoning_effort` in models.toml, chosen in Welcome).

import type { Model } from "@earendil-works/pi-ai";
import type { McpServerConfig } from "@trellis/tools";

/**
 * The line Kheira puts at the start of every turn it runs for an exploring session ("explore this app for 10
 * minutes" in Agent Chat). The runtime is its own process, so this line is how a turn learns it runs inside a safe exploring session
 * that Kheira already started: the profile's tool_calls cap is lifted (the session's time limit rules instead), the agent's own
 * skill_manage is refused (findings are saved with app_learn save, into Learned skills), and every tool call after the session's
 * time limit is refused. It only ever relaxes a count; the guard on the pane itself is the node's (wire_learn.ts).
 */
export function exploreMark(sessionId: string, untilMs: number): string {
  return `[kheira-explore ${sessionId} until=${Math.round(untilMs)}]`;
}

const EXPLORE_MARK = /\[kheira-explore ([A-Za-z0-9._:-]{1,128}) until=(\d{10,16})\]/;

/** The exploring session a turn's text says it runs in, or undefined. */
export function parseExploreMark(text: string | undefined): { id: string; until: number } | undefined {
  if (typeof text !== "string") return undefined;
  const m = EXPLORE_MARK.exec(text);
  return m ? { id: m[1]!, until: Number(m[2]) } : undefined;
}

export const EXPLORE_SKILL_REFUSAL = "E_EXPLORE_REFUSED while exploring you do not write skills yourself: save it with app_learn save (action save, a plain skill_name), and Kheira keeps it in Learned skills";

export type SupportedApi = "anthropic-messages" | "openai-completions";

export interface AgentCaps {
  turns?: number;
  tool_calls?: number;
  input_tokens?: number;
  wall_s?: number;
}

export interface AgentProfile {
  persona?: string;
  /** The default rules, name filled in, read by the aux node (the agent user cannot read <state>). "" = no rules. */
  rules?: string;
  role?: string;
  model: string;
  fallback?: string[];
  toolsets?: string[];
  caps?: AgentCaps;
  /** Sprint 4 (bus.hello profile): enabled skill names, empty = all. */
  skills?: string[];
  notes?: { memory_chars?: number; user_chars?: number };
  context?: {
    budget_ratio?: number;
    budget_cap?: number;
    tail_floor?: number;
    retrieval?: { k?: number; max_tokens?: number };
    tool_result_blob_tokens?: number;
  };
  lanes?: Partial<Record<"compaction" | "curation" | "search", { model?: string; fallback?: string[] }>>;
  /** Agents learn by themselves. review = one background review after a non-trivial turn; curator = daily skills tidy-up. */
  learning?: { review?: boolean; min_tool_calls?: number; curator?: boolean };
  /** The servers of <config>/mcp.toml, secrets resolved by the node. The agent connects and offers their tools as mcp__<server>__<tool>. */
  mcp_servers?: McpServerConfig[];
}

export interface CatalogModelCost {
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
}

export interface CatalogModel {
  id: string;
  provider: string;
  api: SupportedApi;
  egress_profile: string;
  context_window: number;
  max_output: number;
  cost: CatalogModelCost;
  /** Model capabilities from models.toml (e.g. "text", "tools", "reasoning", "image", "computer_use"). "image" is accepted and not read: every model takes pictures (cu16). */
  capabilities?: string[];
  reasoning_effort?: string;
  name?: string;
  base_url?: string;
  baseUrl?: string;
}

export interface BusHelloParams {
  agent: string;
  launch_id: string;
  version: string;
}

export interface BusHelloResult {
  profile: AgentProfile;
  catalog: CatalogModel[];
}

export interface TurnRunParams {
  session_id: string;
  turn_id: string;
  text: string;
  model?: string;
  skills?: string[];
  /** "cron" runs the turn unattended (no clarify, escalations parked, final text in the result). */
  trigger?: string;
  /** The mission task this turn works on (mission_finding reports for it). Set by the node, never the model. */
  mission?: { mission_id: string; task_id: string; pane_id?: string };
  /** Wall-time limit for this turn in seconds; replaces the agent's own caps.wall_s. Plain chat turns send none. */
  wall_s?: number;
}

/** `turn.steer`: owner text for a running turn (next model call) or a follow-up for the next turn. */
export interface TurnSteerParams {
  session_id: string;
  text: string;
  by?: string;
}

/** `turn.btw`: a short side question answered with the chat so far as context; it never joins the session's history. */
export interface TurnBtwParams {
  session_id: string;
  text: string;
}

export interface TurnUsageSummary {
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
  cost: number;
}

export type TurnStopReason =
  | "end"
  | "tool_cap"
  | "turn_cap"
  | "token_cap"
  | "wall_cap"
  | "cancelled"
  | "error"
  | "clarify";

export interface TurnRunResult {
  stop_reason: TurnStopReason;
  usage: TurnUsageSummary;
  /** Cron run mode only: the run's final assistant text. */
  text?: string;
}

export interface TurnCancelParams {
  session_id: string;
}

export interface ModelSetParams {
  scope: "agent" | "session";
  session_id?: string;
  model: string;
}

export interface BusEventNotification {
  agent: string;
  session_id: string;
  turn_id: string;
  type: string;
  ledger_event_id?: string;
  data: Record<string, unknown>;
}

const DEFAULT_BASE_URLS: Record<SupportedApi, string> = {
  "anthropic-messages": "https://api.anthropic.com",
  "openai-completions": "https://api.openai.com/v1",
};

const canReason = (caps: readonly string[]): boolean => caps.includes("reasoning") || caps.includes("thinking");

/** True when the model's capabilities include "computer_use" (pointer verbs and window pictures; v1.4.0 cu5). */
export function supportsComputerUse(entry: CatalogModel): boolean {
  return (entry.capabilities ?? []).includes("computer_use");
}

/** The effort to ask this model for, or undefined: none chosen, not a known level, or the model cannot reason. */
export function reasoningEffortOf(entry: CatalogModel): "low" | "medium" | "high" | undefined {
  const e = entry.reasoning_effort;
  return (e === "low" || e === "medium" || e === "high") && canReason(entry.capabilities ?? []) ? e : undefined;
}

// pi asks older Claude models for a thinking budget; these take (the newest ones only take) adaptive thinking with an effort.
const ADAPTIVE_THINKING = /^claude-(?:(?:sonnet|opus|haiku|fable)-5|opus-4-[678]|sonnet-4-6)/;

/** Converts a catalog model from bus.hello into a pi-ai Model with its real baseUrl. */
export function toPiModel(entry: CatalogModel): Model<SupportedApi> {
  const caps = entry.capabilities ?? [];
  // With an effort set, only the effort changes: pi would otherwise move the system prompt to the "developer" role,
  // which OpenAI-compatible providers behind the core egress need not know.
  const compat = !reasoningEffortOf(entry)
    ? undefined
    : entry.api === "openai-completions"
      ? { supportsDeveloperRole: false }
      : ADAPTIVE_THINKING.test(entry.id)
        ? { forceAdaptiveThinking: true }
        : undefined;
  return {
    ...(compat ? { compat } : {}),
    id: entry.id,
    name: entry.name ?? entry.id,
    api: entry.api,
    provider: entry.provider,
    baseUrl: entry.baseUrl ?? entry.base_url ?? DEFAULT_BASE_URLS[entry.api],
    input: ["text", "image"], // v1.4.0 cu16: every model takes pictures, whatever its capabilities say
    cost: {
      input: entry.cost.input,
      output: entry.cost.output,
      cacheRead: entry.cost.cache_read,
      cacheWrite: entry.cost.cache_write,
    },
    reasoning: canReason(caps),
    contextWindow: entry.context_window,
    maxTokens: entry.max_output,
  };
}

/** Finds a catalog model by id or "<provider>/<id>". */
export function resolveCatalogModel(catalog: readonly CatalogModel[], ref: string): CatalogModel | undefined {
  return catalog.find((m) => m.id === ref || `${m.provider}/${m.id}` === ref);
}
