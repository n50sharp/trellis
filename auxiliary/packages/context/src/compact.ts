// Compaction (ADR-005; docs/spec/research/13-memory-context-selfmod.md 2.3 triggers T1-T4 and compact();
// docs/spec/05-design.md 3.3 `compaction` and `capsule_created` payloads; E08-S03; E19-S04 compaction input
// redaction; E02-S02 criterion 3 skill reload markers).
import { generateUuidV7 } from "@trellis/aux-sdk";
import {
  extractConstraints,
  extractIdentifiers,
  fallbackSections,
  fitSections,
  parseModelSections,
  quoteConstraint,
  summarizeWithTimeout,
} from "./capsule.ts";
import { FALLBACK_PROMPT_VERSION, SEGMENT_PROMPT, SEGMENT_PROMPT_VERSION, compactionFrame, skillReloadMarker } from "./prompts.ts";
import { digestOldToolResults } from "./prune.ts";
import { messageText } from "./tokens.ts";
import type { AppendFn, Capsule, CapsuleSections, RedactFn, SummarizeFn, Trigger, ViewItem } from "./types.ts";
import { liveTokens, makePrefix, type ContextState } from "./view.ts";

/** Idle time after which the provider cache is cold: an epoch boundary (5 min TTL). */
export const EPOCH_IDLE_MS = 5 * 60_000;
/** T4: idle this long (or session end) makes a session capsule. */
export const SESSION_IDLE_MS = 30 * 60_000;

export type CompactAction = "none" | "retain" | "compact" | "session_capsule";

export interface Decision {
  trigger: Trigger | null;
  action: CompactAction;
  /** True: act now. False: wait for the next epoch boundary (T2) or run in the background (T1). */
  immediate: boolean;
}

/**
 * Trigger table (research 13 section 2.3), pure:
 *   T3 live > 1.4 B           -> compact immediately, even mid-cache
 *   T4 idle >= 30 min or end  -> session capsule (cache is cold, so free)
 *   T2 live > B               -> compact at the next epoch boundary (immediate once idle >= 5 min)
 *   T1 live > 0.6 B           -> retain pass in the background
 */
export function decide(liveTokensNow: number, B: number, idleMs: number, sessionEnded: boolean): Decision {
  if (liveTokensNow > 1.4 * B) return { trigger: "T3", action: "compact", immediate: true };
  if (sessionEnded || idleMs >= SESSION_IDLE_MS) return { trigger: "T4", action: "session_capsule", immediate: true };
  if (liveTokensNow > B) return { trigger: "T2", action: "compact", immediate: idleMs >= EPOCH_IDLE_MS };
  if (liveTokensNow > 0.6 * B) return { trigger: "T1", action: "retain", immediate: false };
  return { trigger: null, action: "none", immediate: false };
}

export interface CompactDeps {
  summarize: SummarizeFn;
  append: AppendFn;
  redact: RedactFn;
  trigger?: Trigger;
  /** Summary call timeout; the fallback capsule is written when it passes. Default 60 s. */
  timeoutMs?: number;
  /** Compaction lane model name recorded in capsule_created when summarize does not say. */
  model?: string;
  /** Skip the "prune was enough" early exit (live <= 0.7 B after prune). */
  force?: boolean;
  newId?: () => string;
  /**
   * R82-C1 hand-over (T4, idle >= 30 min): the capsule covers the whole view and the next epoch starts with the
   * capsule and the frozen prefix only (empty verbatim tail). The cache is cold by then, so nothing is lost.
   */
  coverAll?: boolean;
  /**
   * Asked once, after the summary is back and before anything is written. True: stop and change nothing (the
   * owner wrote while the idle summary was running). The call that returns false is the point of no return.
   */
  shouldAbort?: () => boolean;
}

export interface CompactionPayload {
  covers: [string, string];
  capsule_id: string;
  trigger: string;
  tokens_before: number;
  tokens_after: number;
  coverage_ok: boolean;
}

export interface CompactionResult {
  status: "compacted" | "pruned" | "skipped";
  reason?: string;
  capsule?: Capsule;
  compaction?: CompactionPayload;
  tokens_before: number;
  tokens_after: number;
  /** Tokens reclaimed by the deterministic prune. */
  reclaimed: number;
  /** True when summarize failed or timed out and the deterministic capsule was written. */
  fallback?: boolean;
  error?: string;
}

/**
 * Start index of the verbatim tail: at least tail_floor tokens, cut on a turn boundary (a user message), else
 * on an assistant message so a tool call is never split from its result. 0 means nothing to compact.
 */
export function chooseCut(items: ViewItem[], tailFloor: number): number {
  let acc = 0;
  let i = items.length;
  while (i > 0 && acc < tailFloor) {
    i--;
    acc += items[i].tokens;
  }
  for (let j = i; j > 0; j--) if (items[j].kind === "user_msg") return j;
  for (let j = i; j > 0; j--) if (items[j].kind === "assistant_msg") return j;
  return 0;
}

function label(it: ViewItem): string {
  if (it.kind === "user_msg") return "user";
  if (it.kind === "assistant_msg") return "assistant";
  return `tool ${it.toolName ?? ""}`.trim();
}

function dedupe(xs: string[]): string[] {
  return [...new Set(xs)];
}

function redactSections(s: CapsuleSections, redact: RedactFn): CapsuleSections {
  const out: CapsuleSections = {
    goal: redact(s.goal),
    constraints: s.constraints.map(redact),
    decisions: redact(s.decisions),
    identifiers: s.identifiers.map(redact),
    open_items: redact(s.open_items),
    next_actions: redact(s.next_actions),
  };
  if (s.last_user_message !== undefined) out.last_user_message = redact(s.last_user_message);
  return out;
}

/**
 * compact(): deterministic prune, summary capsule over the oldest span (or the deterministic fallback), coverage
 * check, ledger append (compaction + capsule_created), then the switch to the new epoch.
 */
export async function compact(state: ContextState, deps: CompactDeps): Promise<CompactionResult> {
  const cfg = state.config;
  const count = cfg.countTokens;
  const B = cfg.budget;
  const trigger = deps.trigger ?? "manual";
  const tokens_before = liveTokens(state);

  const tailStart = deps.coverAll ? state.items.length : chooseCut(state.items, cfg.tail_floor);
  if (tailStart <= 0) {
    return { status: "skipped", reason: "nothing outside the verbatim tail", tokens_before, tokens_after: tokens_before, reclaimed: 0 };
  }

  // 1. Deterministic prune before any model call: old tool outputs outside the tail become one line each.
  const reclaimed = digestOldToolResults(state.items, tailStart, count);
  const afterPrune = liveTokens(state);
  if (!deps.force && afterPrune <= 0.7 * B) {
    return { status: "pruned", tokens_before, tokens_after: afterPrune, reclaimed };
  }

  // 2. The span to cover and its redacted text (E19-S04: every byte of summary input goes through redact).
  const span = state.items.slice(0, tailStart);
  const tail = state.items.slice(tailStart);
  const covers: [string, string] = [span[0].event_id, span[span.length - 1].event_id];
  // Identifiers come from the full covered text; the summary prompt sees the pruned view (one line per old
  // tool output).
  const redacted = span.map((it) => deps.redact(it.sourceText));
  const promptTexts = span.map((it, i) => (it.digested ? deps.redact(messageText(it.message)) : redacted[i]));
  const userTexts = span.flatMap((it, i) => (it.kind === "user_msg" ? [deps.redact(it.userText ?? redacted[i])] : []));
  const prevSegments = state.capsules.filter((c) => c.level === "segment");
  const prev = prevSegments[prevSegments.length - 1];

  // 3. Deterministic fields: constraints verbatim (carried from earlier capsules) and the identifiers index.
  const carried = state.capsules.flatMap((c) => c.sections.constraints.map(deps.redact));
  const constraints = dedupe([...carried, ...extractConstraints(userTexts)]);
  const identifiers = extractIdentifiers(redacted);
  const lastUser = userTexts.length ? userTexts[userTexts.length - 1] : undefined;

  const eventLines = span.map((it, i) => `[${it.event_id}] ${label(it)}: ${promptTexts[i]}`);
  const prompt = [
    SEGMENT_PROMPT,
    prev ? `<previous-capsule id="${prev.capsule_id}">\n${deps.redact(prev.text)}\n</previous-capsule>` : "",
    `<events covers="${covers[0]}..${covers[1]}">\n${eventLines.join("\n")}\n</events>`,
  ]
    .filter((x) => x.length > 0)
    .join("\n\n");

  // 4. Summary on the compaction lane, or the deterministic fallback.
  const capsule_id = (deps.newId ?? generateUuidV7)();
  let sections: CapsuleSections;
  let model: string;
  let prompt_version: string;
  let fallback = false;
  let error: string | undefined;
  try {
    const r = await summarizeWithTimeout(deps.summarize, prompt, deps.timeoutMs ?? 60_000);
    const m = parseModelSections(r.text);
    sections = redactSections({ ...m, constraints, identifiers }, deps.redact);
    model = r.model ?? deps.model ?? "unknown";
    prompt_version = SEGMENT_PROMPT_VERSION;
  } catch (e) {
    fallback = true;
    error = e instanceof Error ? e.message : String(e);
    sections = redactSections(fallbackSections(constraints, identifiers, lastUser ?? ""), deps.redact);
    model = "fallback";
    prompt_version = FALLBACK_PROMPT_VERSION;
  }
  if (deps.shouldAbort?.()) {
    return { status: "skipped", reason: "stopped before the capsule was written", tokens_before, tokens_after: tokens_before, reclaimed };
  }
  const fit = fitSections(capsule_id, "segment", sections, cfg.segment_tokens, count);
  sections = fit.sections;
  const text = fit.text;

  // 5. Coverage check: every covered id within covers, every detected constraint quoted in the text.
  const firstSeq = span[0].seq;
  const lastSeq = span[span.length - 1].seq;
  const idsOk = span.every((it) => it.seq >= firstSeq && it.seq <= lastSeq) && span.every((it, i) => i === 0 || it.seq > span[i - 1].seq);
  const constraintsOk = constraints.every((c) => text.includes(quoteConstraint(deps.redact(c))));
  const coverage_ok = idsOk && constraintsOk;

  const capsule: Capsule = {
    capsule_id,
    level: "segment",
    covers,
    children: prev ? [prev.capsule_id] : [],
    session_id: state.session_id,
    sections,
    text,
    model,
    prompt_version,
    fallback,
  };

  // 6. The next epoch's view, computed before the append so tokens_after is exact.
  const reloaded = new Set(tail.flatMap((it) => (it.skill ? [it.skill] : [])));
  const markers = dedupe(span.flatMap((it) => (it.skill && !reloaded.has(it.skill) ? [skillReloadMarker(it.skill)] : [])));
  const frame = compactionFrame(capsule_id, markers);
  let stack = [...state.capsules, capsule];
  const stackTokens = (cs: Capsule[]) => cs.reduce((n, c) => n + count(c.text), 0);
  // Fold: drop the oldest segment capsules from the view while over budget (they stay expandable by id;
  // the newest capsule's summary already took the previous one as input).
  while (stackTokens(stack) > cfg.capsule_budget) {
    const i = stack.findIndex((c) => c.level === "segment" && c !== capsule);
    if (i < 0) break;
    stack = [...stack.slice(0, i), ...stack.slice(i + 1)];
  }
  const parts = state.stagedPrefix ?? state.prefixParts;
  const prefix = makePrefix(parts, stack, frame, count);
  let tokens_after = prefix.tokens;
  for (const it of tail) tokens_after += it.tokens;
  for (const p of state.pending) tokens_after += count(p);

  const compaction: CompactionPayload = { covers, capsule_id, trigger, tokens_before, tokens_after, coverage_ok };
  await deps.append([
    { kind: "compaction", session_id: state.session_id, payload: { ...compaction }, sensitivity: "internal" },
    {
      kind: "capsule_created",
      session_id: state.session_id,
      payload: {
        capsule_id,
        level: "segment",
        covers,
        fields: { ...sections, children: capsule.children, text },
        model,
        prompt_version,
      },
      sensitivity: "internal",
    },
  ]);

  // 7. Ledger first, now switch the view to the new epoch.
  state.items = tail;
  state.capsules = stack;
  state.frame = frame;
  state.prefixParts = parts;
  state.stagedPrefix = undefined;
  state.prefix = prefix;
  state.epoch += 1;
  const keep = new Set(tail.flatMap((it) => (it.turn_id ? [it.turn_id] : [])));
  const lastTurn = [...state.turns.keys()].pop();
  for (const k of [...state.turns.keys()]) if (!keep.has(k) && k !== lastTurn) state.turns.delete(k);

  const result: CompactionResult = { status: "compacted", capsule, compaction, tokens_before, tokens_after, reclaimed, fallback };
  if (error !== undefined) result.error = error;
  return result;
}
