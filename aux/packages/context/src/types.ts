// Shared types for @trellis/context (docs/spec/05-design.md 3.3 compaction / capsule_created, 3.4 capsules,
// 6.1 ContextCompiler, 8 context.toml; docs/spec/research/13-memory-context-selfmod.md 2.3).
import type { Message } from "@earendil-works/pi-ai";

export type { Message };

/** A ledger event as the context compiler needs it (structurally compatible with aux-sdk LedgerEvent). */
export interface ContextEvent {
  event_id: string;
  seq: number;
  kind: string;
  ts?: string;
  session_id?: string | null;
  turn_id?: string | null;
  payload?: unknown;
  /** The Pi message as the agent loop produced it; used instead of rendering from the payload. */
  message?: Message;
}

/** Ledger append input the library produces (kind is always an existing event kind). */
export interface AppendInput {
  kind: "compaction" | "capsule_created";
  session_id?: string | null;
  payload: Record<string, unknown>;
  sensitivity: "internal";
}

/** `append` writes events to the ledger (core.v1 ledger.append through the caller). */
export type AppendFn = (events: AppendInput[]) => Promise<unknown> | unknown;

/** Lane model call supplied by the caller (compaction lane). */
export interface SummarizeResult {
  text: string;
  usage?: unknown;
  model?: string;
}
export type SummarizeFn = (prompt: string, opts: { signal: AbortSignal }) => Promise<SummarizeResult>;

/** Secret redactor supplied by the caller (E19-S04). */
export type RedactFn = (text: string) => string;

/** Blob store supplied by the caller (core blob.put); returns the sha256 hex of the bytes. */
export type PutBlobFn = (bytes: Uint8Array) => Promise<string> | string;

export type TokenCounter = (text: string) => number;

export type CapsuleLevel = "segment" | "session" | "day" | "week";

/** Fixed capsule sections. Constraints and identifiers are deterministic (never model-written). */
export interface CapsuleSections {
  goal: string;
  constraints: string[];
  decisions: string;
  identifiers: string[];
  open_items: string;
  next_actions: string;
  last_user_message?: string;
}

export interface Capsule {
  capsule_id: string;
  level: CapsuleLevel;
  covers: [string, string];
  children: string[];
  session_id?: string | null;
  sections: CapsuleSections;
  text: string;
  model: string;
  prompt_version: string;
  fallback: boolean;
}

/** Retrieval hit for the current turn (memory.recall / history.search result). */
export interface RecallHit {
  id: string;
  text: string;
  source?: string;
  /** C6 (docs/78-v110-design.md 1 M3 point 3): shown as "since YYYY-MM-DD". */
  valid_from?: string;
  /** C6: shown as "sure x"; importance is shown when confidence is not set. */
  confidence?: number;
  importance?: number;
}

/** Strings the caller supplies for the stable prefix; frozen for an epoch. */
export interface PrefixParts {
  persona: string;
  notes: string;
  skillIndex: string;
  toolFrame: string;
}

export interface TurnInput {
  turn_id: string;
  /** The user's text for this turn; absent on tool-continuation requests of the same turn. */
  text?: string;
  retrieval?: RecallHit[];
  timestamp?: number;
}

export type Trigger = "T1" | "T2" | "T3" | "T4" | "manual";

/** One message of the verbatim history, rendered once at ingest so later builds repeat the same bytes. */
export interface ViewItem {
  event_id: string;
  seq: number;
  kind: string;
  turn_id?: string | null;
  message: Message;
  tokens: number;
  /** Tool name for tool results. */
  toolName?: string;
  /** Skill whose body this item loaded (skill_view result or /skill-name injection). */
  skill?: string;
  /** The user's own text (user_msg), before any decoration; constraints are read from it. */
  userText?: string;
  /** Plain text content of the event (for summary input and identifiers), before pruning. */
  sourceText: string;
  /** T0 blob sha when the tool result was cut to head + tail. */
  blob?: string;
  /** True once reduced to one line by the pre-summary prune. */
  digested?: boolean;
}
