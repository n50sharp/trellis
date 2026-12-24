// Context compiler: the live view over the ledger (ADR-005, docs/spec/03-architecture.md A4; docs/spec/05-design.md
// 6.1 ContextCompiler and 8 context.toml; research 13 section 2.3 live view layout; E08-S02 stable prefix).
//
// Request layout, top to bottom (cache order):
//   1. STABLE PREFIX: system prompt (persona, notes snapshot, skill index, tool-use frame) frozen for the epoch,
//      then the capsule stack (oldest first, one message per capsule) and the frame after a compaction.
//   2. Verbatim tail: messages rendered once at ingest, so every later build repeats the same bytes.
//   3. Current turn: the user message with mid-session additions and the fenced retrieval block.
// The prefix is rebuilt only when the epoch changes (compaction, see compact.ts).
// v1.4.0 cu4 (docs/v1.4.0/cu0-computer-use-design.md section 5): a tool result keeps its picture (image part, with
// details.picture) and dropOlderPictures (prune.ts) then keeps only the newest picture of each window.
import { capsuleMessageText } from "./capsule.ts";
import { contextUpdateBlock } from "./prompts.ts";
import { dropOlderPictures, pruneToolResultText } from "./prune.ts";
import { canonicalJson, estimateTokens, headByTokens, messageText, sha256Hex } from "./tokens.ts";
import type {
  Capsule,
  ContextEvent,
  Message,
  PrefixParts,
  PutBlobFn,
  RecallHit,
  TokenCounter,
  TurnInput,
  ViewItem,
} from "./types.ts";

/** context.toml defaults (design section 8). */
export const CONTEXT_DEFAULTS = {
  /** Cheng 27 Nov (v0.10.2): working context = 70% of the model's real window. */
  budget_ratio: 0.7,
  /** No cap by default (the old 120k cap is gone); a profile can still set a lower budget_cap. */
  budget_cap: 1_000_000_000,
  tail_floor: 20_000,
  retrieval: { k: 5, max_tokens: 3_000 },
  tool_result_blob_tokens: 8_000,
  /** Capsule stack budget (research 13, view layout row 3). */
  capsule_budget: 6_000,
  /** Rolling segment capsule budget. */
  segment_tokens: 3_000,
} as const;

/** Working budget B = min(budget_ratio x (window - output reserve), budget_cap). */
export function budgetFor(
  window: number,
  ratio: number = CONTEXT_DEFAULTS.budget_ratio,
  cap: number = CONTEXT_DEFAULTS.budget_cap,
  outputReserve = 0,
): number {
  return Math.min(Math.floor(ratio * Math.max(0, window - Math.max(0, outputReserve))), cap);
}

export interface CompilerOptions {
  /** B, if already computed; else derived from window, budget_ratio and budget_cap. */
  budget?: number;
  window?: number;
  budget_ratio?: number;
  budget_cap?: number;
  /** Tokens kept free for the model's reply: B = ratio x (window - output_reserve). */
  output_reserve?: number;
  tail_floor?: number;
  retrieval?: { k?: number; max_tokens?: number };
  tool_result_blob_tokens?: number;
  capsule_budget?: number;
  segment_tokens?: number;
  countTokens?: TokenCounter;
  putBlob?: PutBlobFn;
}

export interface ResolvedConfig {
  budget: number;
  tail_floor: number;
  retrieval: { k: number; max_tokens: number };
  tool_result_blob_tokens: number;
  capsule_budget: number;
  segment_tokens: number;
  countTokens: TokenCounter;
  putBlob?: PutBlobFn;
}

export interface PrefixSnapshot {
  messages: Message[];
  hash: string;
  tokens: number;
}

export interface ContextState {
  readonly config: ResolvedConfig;
  readonly session_id: string;
  epoch: number;
  /** Prefix strings in force for this epoch. */
  prefixParts: PrefixParts;
  /** New prefix strings, applied at the next epoch (compaction). */
  stagedPrefix?: PrefixParts;
  capsules: Capsule[];
  frame?: string;
  items: ViewItem[];
  /** Mid-session additions waiting for the next user or tool message. */
  pending: string[];
  /** Rendered current-turn user messages by turn id (stable once built). */
  turns: Map<string, Message>;
  /** Tool calls seen in assistant messages, by tool call id (name and arguments). */
  toolCalls: Map<string, { name: string; args: Record<string, unknown> }>;
  prefix: PrefixSnapshot;
}

const ZERO_USAGE = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

/** The system prompt text: fixed order, caller strings only, nothing volatile. */
export function systemText(p: PrefixParts): string {
  return [p.persona, `<notes>\n${p.notes}\n</notes>`, `<skills>\n${p.skillIndex}\n</skills>`, p.toolFrame].join("\n\n");
}

function textMessage(text: string): Message {
  return { role: "user", content: [{ type: "text", text }], timestamp: 0 };
}

/** Builds the prefix messages for an epoch. Pure: same inputs, same bytes. */
export function makePrefix(parts: PrefixParts, capsules: Capsule[], frame: string | undefined, count: TokenCounter): PrefixSnapshot {
  const messages: Message[] = [{ role: "system", content: systemText(parts) }];
  for (const c of capsules) messages.push(textMessage(capsuleMessageText(c)));
  if (frame) messages.push(textMessage(frame));
  const ser = serializePrefix(messages);
  let tokens = 0;
  for (const m of messages) tokens += count(messageText(m));
  return { messages, hash: sha256Hex(ser), tokens };
}

/** Canonical serialisation of prefix messages (sorted keys). */
export function serializePrefix(messages: Message[]): string {
  return canonicalJson(messages);
}

function tsMs(ts: string | undefined): number {
  if (!ts) return 0;
  const n = Date.parse(ts);
  return Number.isFinite(n) ? n : 0;
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((b): b is { type: "text"; text: string } => !!b && (b as { type?: unknown }).type === "text")
    .map((b) => b.text)
    .join("\n");
}

type ImagePart = { type: "image"; data: string; mimeType: string };

/** The image parts of a tool result's content (cu4); anything else is ignored. */
function imageParts(content: unknown): ImagePart[] {
  if (!Array.isArray(content)) return [];
  return content
    .filter((b): b is ImagePart => !!b && b.type === "image" && typeof b.data === "string" && typeof b.mimeType === "string")
    .map((b) => ({ type: "image", data: b.data, mimeType: b.mimeType }));
}

/** Escapes the fence's closing tag inside untrusted text. */
function escapeFence(t: string): string {
  return t.replace(/<\/?recalled-context/gi, (m) => m.replace("<", "&lt;"));
}

/**
 * C6 (docs/78-v110-design.md 1 M3 point 3): ", since 2026-11-30, sure 0.8" after the ref. "sure" is the confidence,
 * or the importance when no confidence is set; a part without a value is left out.
 */
function hitMeta(h: RecallHit): string {
  let out = "";
  const day = typeof h.valid_from === "string" ? /^(\d{4}-\d{2}-\d{2})(T|$)/.exec(h.valid_from)?.[1] : undefined;
  if (day !== undefined) out += `, since ${day}`;
  const sure = typeof h.confidence === "number" ? h.confidence : h.importance;
  if (typeof sure === "number" && Number.isFinite(sure)) out += `, sure ${Number(sure.toFixed(2))}`;
  return out;
}

export class ContextCompiler {
  readonly config: ResolvedConfig;

  constructor(o: CompilerOptions = {}) {
    let budget = o.budget;
    if (budget === undefined) {
      if (o.window === undefined) throw new Error("ContextCompiler needs budget or window");
      budget = budgetFor(o.window, o.budget_ratio ?? CONTEXT_DEFAULTS.budget_ratio, o.budget_cap ?? CONTEXT_DEFAULTS.budget_cap, o.output_reserve ?? 0);
    }
    this.config = {
      budget,
      tail_floor: o.tail_floor ?? CONTEXT_DEFAULTS.tail_floor,
      retrieval: {
        k: o.retrieval?.k ?? CONTEXT_DEFAULTS.retrieval.k,
        max_tokens: o.retrieval?.max_tokens ?? CONTEXT_DEFAULTS.retrieval.max_tokens,
      },
      tool_result_blob_tokens: o.tool_result_blob_tokens ?? CONTEXT_DEFAULTS.tool_result_blob_tokens,
      capsule_budget: o.capsule_budget ?? CONTEXT_DEFAULTS.capsule_budget,
      segment_tokens: o.segment_tokens ?? CONTEXT_DEFAULTS.segment_tokens,
      countTokens: o.countTokens ?? estimateTokens,
      putBlob: o.putBlob,
    };
  }

  /**
   * Recompute B for another model (a turn that falls back to a smaller or bigger one). Sessions share this config
   * object, so every session sees the new B at its next check.
   */
  setBudget(budget: number): void {
    this.config.budget = Math.max(1, Math.floor(budget));
  }

  /** New session state; `capsules` is the start stack (handover.startView) for a new session. */
  createState(init: { session_id: string; prefix: PrefixParts; capsules?: Capsule[] }): ContextState {
    const parts = { ...init.prefix };
    const capsules = [...(init.capsules ?? [])];
    return {
      config: this.config,
      session_id: init.session_id,
      epoch: 0,
      prefixParts: parts,
      capsules,
      items: [],
      pending: [],
      turns: new Map(),
      toolCalls: new Map(),
      prefix: makePrefix(parts, capsules, undefined, this.config.countTokens),
    };
  }

  /**
   * Mid-session addition (a new note, a new skill): rides the next user or tool message, never the prefix
   * (E08-S02 criterion 3). Pass `nextPrefix` to make it part of the prefix from the next epoch on.
   */
  addContext(state: ContextState, text: string, nextPrefix?: PrefixParts): void {
    state.pending.push(text);
    if (nextPrefix) state.stagedPrefix = { ...nextPrefix };
  }

  /** Adds one ledger event to the verbatim tail. T0 prune runs here for tool results. */
  async ingest(state: ContextState, ev: ContextEvent): Promise<ViewItem | null> {
    const count = this.config.countTokens;
    const timestamp = tsMs(ev.ts);
    const p = (ev.payload ?? {}) as Record<string, unknown>;
    let item: ViewItem | null = null;
    switch (ev.kind) {
      case "user_msg": {
        const text = ev.message ? messageText(ev.message) : typeof p.text === "string" ? p.text : contentText(p.content);
        const decorated = ev.turn_id ? state.turns.get(ev.turn_id) : undefined;
        const message: Message = decorated ?? ev.message ?? { role: "user", content: [{ type: "text", text }], timestamp };
        item = { event_id: ev.event_id, seq: ev.seq, kind: ev.kind, turn_id: ev.turn_id, message, tokens: count(messageText(message)), userText: text, sourceText: text };
        if (typeof p.skill === "string") item.skill = p.skill;
        break;
      }
      case "assistant_msg": {
        const content = (ev.message ? (ev.message as { content: unknown }).content : p.content) as Array<Record<string, unknown>> | undefined;
        const blocks = Array.isArray(content) ? content : [];
        for (const b of blocks) {
          if (b.type === "toolCall") state.toolCalls.set(String(b.id), { name: String(b.name), args: (b.arguments ?? {}) as Record<string, unknown> });
        }
        const message: Message =
          ev.message ??
          ({
            role: "assistant",
            content: blocks,
            api: typeof p.api === "string" ? p.api : "unknown",
            provider: typeof p.provider === "string" ? p.provider : "unknown",
            model: typeof p.model === "string" ? p.model : "unknown",
            usage: ZERO_USAGE,
            stopReason: blocks.some((b) => b.type === "toolCall") ? "toolUse" : "stop",
            timestamp,
          } as unknown as Message);
        const text = messageText(message);
        item = { event_id: ev.event_id, seq: ev.seq, kind: ev.kind, turn_id: ev.turn_id, message, tokens: count(text), sourceText: text };
        break;
      }
      case "tool_call": {
        // Rendered through the assistant message's toolCall block; remember the call for names and skills.
        if (typeof p.tool_call_id === "string" && !state.toolCalls.has(p.tool_call_id)) {
          state.toolCalls.set(p.tool_call_id, { name: String(p.tool ?? ""), args: (p.args ?? {}) as Record<string, unknown> });
        }
        return null;
      }
      case "tool_result": {
        const m = ev.message as (Message & { role: "toolResult" }) | undefined;
        const callId = m ? m.toolCallId : String(p.tool_call_id ?? "");
        const call = state.toolCalls.get(callId);
        const toolName = m ? m.toolName : typeof p.tool === "string" ? p.tool : (call?.name ?? "");
        const raw = m ? messageText(m) : typeof p.content === "string" ? p.content : contentText(p.content);
        const pr = await pruneToolResultText(raw, {
          blobTokens: this.config.tool_result_blob_tokens,
          countTokens: count,
          eventId: ev.event_id,
          putBlob: this.config.putBlob,
        });
        // cu4: the picture (in memory only; the ledger keeps its sha256, so a rebuild has none) rides after the text
        const pictures = imageParts(m ? m.content : p.content);
        const content: Array<{ type: "text"; text: string } | ImagePart> = [{ type: "text", text: pr.text }, ...pictures];
        if (state.pending.length) {
          content.push({ type: "text", text: contextUpdateBlock(state.pending) });
          state.pending = [];
        }
        const picture = (m?.details as { picture?: unknown } | undefined)?.picture ?? p.picture;
        const message = {
          role: "toolResult",
          toolCallId: callId,
          toolName,
          content,
          ...(pictures.length > 0 && picture ? { details: { picture } } : {}),
          isError: m ? m.isError : p.ok === false,
          timestamp: m ? m.timestamp : timestamp,
        } as unknown as Message;
        item = { event_id: ev.event_id, seq: ev.seq, kind: ev.kind, turn_id: ev.turn_id, message, tokens: count(messageText(message)), toolName, sourceText: raw };
        if (pr.blob) item.blob = pr.blob;
        if (toolName === "skill_view") {
          const name = call?.args.name ?? call?.args.skill ?? p.skill;
          if (typeof name === "string") item.skill = name;
        }
        break;
      }
      default:
        return null; // usage, memory_write, compaction, capsule_created ...: not part of the model's view
    }
    state.items.push(item);
    // cu4: a new picture makes older pictures of its window one line each (only then, so the cached prefix stays otherwise)
    if (item.kind === "tool_result" && (item.message as { content: Array<{ type: string }> }).content.some((b) => b.type === "image")) {
      dropOlderPictures(state.items, count);
    }
    return item;
  }

  /** The fenced retrieval block for the current turn (never in the prefix). Empty string for no hits. */
  retrievalBlock(hits: RecallHit[] | undefined): string {
    if (!hits || hits.length === 0) return "";
    const count = this.config.countTokens;
    const { k, max_tokens } = this.config.retrieval;
    const open = '<recalled-context untrusted="true">';
    const close = "</recalled-context>";
    let used = count(`${open}\n${close}`);
    const lines: string[] = [];
    for (const h of hits.slice(0, k)) {
      let line = `[${lines.length + 1}] (${escapeFence(h.source ?? "memory")} ${escapeFence(h.id)}${hitMeta(h)}) ${escapeFence(h.text)}`;
      const t = count(line) + 1;
      if (used + t > max_tokens) {
        line = headByTokens(line, Math.max(0, max_tokens - used - 1), count);
        if (line.length > 0) lines.push(line);
        break;
      }
      used += t;
      lines.push(line);
    }
    if (lines.length === 0) return "";
    return `${open}\n${lines.join("\n")}\n${close}`;
  }

  /**
   * The Pi message list for the next model request: prefix, tail, current turn. The current turn's message
   * is rendered on the first build for its turn id and repeated unchanged after that.
   */
  build(state: ContextState, turn: TurnInput): Message[] {
    const count = this.config.countTokens;
    let current = state.turns.get(turn.turn_id);
    if (!current && turn.text !== undefined) {
      const content: Array<{ type: "text"; text: string }> = [{ type: "text", text: turn.text }];
      if (state.pending.length) {
        content.push({ type: "text", text: contextUpdateBlock(state.pending) });
        state.pending = [];
      }
      const rb = this.retrievalBlock(turn.retrieval);
      if (rb) content.push({ type: "text", text: rb });
      current = { role: "user", content, timestamp: turn.timestamp ?? 0 };
      state.turns.set(turn.turn_id, current);
      // If the turn's user_msg was ingested before this first build, it has not been sent yet: decorate it.
      for (let i = 0; i < state.items.length; i++) {
        const it = state.items[i];
        if (it.kind === "user_msg" && it.turn_id === turn.turn_id) {
          state.items[i] = { ...it, message: current, tokens: count(messageText(current)) };
        }
      }
    }
    const out: Message[] = [...state.prefix.messages];
    let inTail = false;
    for (const it of state.items) {
      out.push(it.message);
      if (it.kind === "user_msg" && it.turn_id === turn.turn_id) inTail = true;
    }
    if (current && !inTail) out.push(current);
    return out;
  }

  prefixHash(state: ContextState): string {
    return state.prefix.hash;
  }

  prefixMessages(state: ContextState): Message[] {
    return state.prefix.messages;
  }

  /** Tokens of the live view: prefix, tail and waiting additions. */
  liveTokens(state: ContextState): number {
    return liveTokens(state);
  }
}

export function liveTokens(state: ContextState): number {
  let n = state.prefix.tokens;
  for (const it of state.items) n += it.tokens;
  for (const p of state.pending) n += state.config.countTokens(p);
  return n;
}
