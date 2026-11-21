// Handover capsules (E08-S05; docs/spec/research/13-memory-context-selfmod.md 2.3 "Handover capsules" and
// trigger T4/T5; docs/spec/05-design.md 3.3 `capsule_created`, 3.4 `capsules`; schema/v1/aux-api.json bus
// `context.handover` result {capsule_id?, skipped?}).
import { generateUuidV7 } from "@trellis/aux-sdk";
import { capsuleMessageText, fallbackSections, fitSections, parseModelSections, summarizeWithTimeout } from "./capsule.ts";
import { FALLBACK_PROMPT_VERSION, HANDOVER_PROMPT, HANDOVER_PROMPT_VERSION } from "./prompts.ts";
import { estimateTokens } from "./tokens.ts";
import type { AppendFn, Capsule, CapsuleLevel, CapsuleSections, RedactFn, SummarizeFn, TokenCounter } from "./types.ts";

export type HandoverLevel = "session" | "day" | "week";

/** A handover capsule is made from capsules one level down. */
export const CHILD_LEVEL: Record<HandoverLevel, CapsuleLevel> = { session: "segment", day: "session", week: "day" };

/** Text budgets per level (research 13, view layout row 3). */
export const LEVEL_TOKENS: Record<CapsuleLevel, number> = { segment: 3_000, session: 1_500, day: 1_000, week: 600 };

export interface HandoverDeps {
  /** Capsules in scope, oldest first: the children for this level plus earlier capsules of this level. */
  capsules: Capsule[];
  summarize: SummarizeFn;
  append: AppendFn;
  redact?: RedactFn;
  session_id?: string | null;
  model?: string;
  timeoutMs?: number;
  newId?: () => string;
  countTokens?: TokenCounter;
}

export type HandoverResult = { capsule_id: string; capsule: Capsule; fallback: boolean } | { skipped: string };

/** Lines that would tell the agent to pick work back up by itself. */
const RESUME_RE = /^\s*(?:[-*]|\d+[.)])?\s*(?:please\s+)?(?:resume|continue|pick up|carry on)\b/i;

function stripResume(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((l) => !RESUME_RE.test(l))
    .join("\n")
    .trim();
}

const NEXT_ACTIONS_LEAD = "If, and only if, the user asks to continue:";

function dedupe(xs: string[]): string[] {
  return [...new Set(xs)];
}

/**
 * Writes a session, day or week capsule from the capsules one level down. Skipped when no child capsule is
 * newer than the last capsule of this level.
 */
export async function handover(level: HandoverLevel, deps: HandoverDeps): Promise<HandoverResult> {
  const redact = deps.redact ?? ((t: string) => t);
  const count = deps.countTokens ?? estimateTokens;
  const childLevel = CHILD_LEVEL[level];
  const children = deps.capsules.filter((c) => c.level === childLevel);
  const done = new Set(deps.capsules.filter((c) => c.level === level).flatMap((c) => c.children));
  if (!children.some((c) => !done.has(c.capsule_id))) {
    return { skipped: `nothing new since the last ${level} capsule` };
  }

  const covers: [string, string] = [children[0].covers[0], children[children.length - 1].covers[1]];
  const constraints = dedupe(children.flatMap((c) => c.sections.constraints.map(redact)));
  const identifiers = dedupe(children.flatMap((c) => c.sections.identifiers.map(redact))).slice(0, 200);
  const prompt = [
    HANDOVER_PROMPT,
    `<capsules level="${childLevel}">\n${children.map((c) => capsuleMessageText({ ...c, text: redact(c.text) })).join("\n")}\n</capsules>`,
  ].join("\n\n");

  const capsule_id = (deps.newId ?? generateUuidV7)();
  let sections: CapsuleSections;
  let model: string;
  let prompt_version: string;
  let fallback = false;
  try {
    const r = await summarizeWithTimeout(deps.summarize, prompt, deps.timeoutMs ?? 60_000);
    const m = parseModelSections(r.text);
    const next = redact(m.next_actions).trim();
    sections = {
      goal: stripResume(redact(m.goal)),
      constraints,
      decisions: stripResume(redact(m.decisions)),
      identifiers,
      open_items: stripResume(redact(m.open_items)),
      next_actions: next ? `${NEXT_ACTIONS_LEAD}\n${next}` : "",
    };
    model = r.model ?? deps.model ?? "unknown";
    prompt_version = HANDOVER_PROMPT_VERSION;
  } catch {
    fallback = true;
    sections = fallbackSections(constraints, identifiers, undefined);
    model = "fallback";
    prompt_version = FALLBACK_PROMPT_VERSION;
  }
  const fit = fitSections(capsule_id, level, sections, LEVEL_TOKENS[level], count);
  const capsule: Capsule = {
    capsule_id,
    level,
    covers,
    children: children.map((c) => c.capsule_id),
    session_id: level === "session" ? (deps.session_id ?? children[children.length - 1].session_id ?? null) : null,
    sections: fit.sections,
    text: fit.text,
    model,
    prompt_version,
    fallback,
  };
  await deps.append([
    {
      kind: "capsule_created",
      session_id: capsule.session_id ?? null,
      payload: {
        capsule_id,
        level,
        covers,
        fields: { ...capsule.sections, children: capsule.children, text: capsule.text },
        model,
        prompt_version,
      },
      sensitivity: "internal",
    },
  ]);
  return { capsule_id, capsule, fallback };
}

export interface StartViewOptions {
  /** Target for the three capsules together (E08-S05: about 3k tokens). */
  targetTokens?: number;
  countTokens?: TokenCounter;
}

/**
 * Capsule stack for a new session: last week capsule, last day capsule, last session capsule (oldest level
 * first), trimmed to about targetTokens by cutting sections of the oldest capsule first. The retrieval slot is
 * the current turn's block (ContextCompiler.build). Pass the result as createState({capsules}).
 */
export function startView(capsules: Capsule[], o: StartViewOptions = {}): Capsule[] {
  const target = o.targetTokens ?? 3_000;
  const count = o.countTokens ?? estimateTokens;
  const last = (l: CapsuleLevel) => {
    for (let i = capsules.length - 1; i >= 0; i--) if (capsules[i].level === l) return capsules[i];
    return undefined;
  };
  let stack = (["week", "day", "session"] as const).map(last).filter((c): c is Capsule => !!c);
  const total = (cs: Capsule[]) => cs.reduce((n, c) => n + count(capsuleMessageText(c)), 0);
  // Trim the oldest capsule's sections first, then the next one.
  for (let i = 0; i < stack.length && total(stack) > target; i++) {
    const c = stack[i];
    const others = total(stack) - count(capsuleMessageText(c));
    const room = Math.max(0, target - others - (count(capsuleMessageText(c)) - count(c.text)));
    const fit = fitSections(c.capsule_id, c.level, c.sections, room, count);
    stack[i] = { ...c, sections: fit.sections, text: fit.text };
  }
  // Still over: drop whole capsules, oldest first, keeping the last session capsule.
  while (stack.length > 1 && total(stack) > target) stack = stack.slice(1);
  return stack;
}
