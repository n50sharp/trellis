// v1.1.1 D2 M7 save check (research/v1.1-memory-skills/05-v1.1.1-design.md D2, decisions 1-2; CHANGELOG R185 plan M7).
// After a new memory item is saved, the background agent decides add / update / delete / no change, never in the turn:
// - rules first: an exact duplicate (same agent, normalised text, an older open item) -> no change, the new copy is closed,
//   0 model calls; nothing similar (no older open item that recall finds shares enough words: SAVE_CHECK_FLOOR) -> keep,
//   0 model calls;
// - else ONE curation-lane call with the new item and the top 5 similar open items; the answer is JSON
//   {action: add|update|delete|none|conflict, target, subject?, kind?, why (<= 200 chars)}, validated (anything else: no
//   change and a warning);
// - update -> the target is superseded (closed, the reason names the new item); delete -> the same, only when the new text
//   plainly retracts the old ("no longer", "forget"), otherwise it is flagged as a conflict; none -> the new copy is closed;
//   conflict -> memory.flag_conflict: both items stay open and the owner picks one in chat (memory_manage keep);
// - subject + kind go into D1's fields (memory.set_fact); every decision is one change line.
// The background job (save_check, queued by memory/src/projection.ts queueSaveCheck) and the review job's own remember tool
// (jobs.ts reviewTools) call the same function, saveCheck.
// Sources:
// - Mnemosyne (MIT) core/llm_conflict_detector.py validate_conflict_pair -> parseDecision (strip a ``` fence, strict JSON,
//   typed fields; a bad answer is "no conflict", here no change and a warning).
// - Mem0 (Apache-2.0) the update-memory prompt (ADD / UPDATE / DELETE / NONE against the retrieved memories, ids as targets)
//   -> decisionPrompt, in plain words, plus CONFLICT from the VAOS librarian rule "flag both sides, never delete a side".
// - Kheira background/jobs/skill_health.ts laneAsk / makeSkillHealthJob (one curation-lane call, usage per job, a stub ask in
//   tests); failure_notes.ts isMissingMethod (an older aux-node without the method: skipped, not failed).
// R189: helpers have no token or money cap.

import type { Message } from "@earendil-works/pi-ai";
import { normaliseText } from "../../../memory/src/text.ts";
import { itemRef } from "../../../mission/src/memory/refs.ts";
import { makeLaneChat } from "../lane.ts";
import { assistantText } from "../review.ts";
import type { JobCtx, JobEnv, JobResult, JobRunner } from "./jobs.ts";
import { isMissingMethod } from "./jobs/failure_notes.ts";

export const SAVE_CHECK_JOB = "save_check";
export const SAVE_CHECK_FACTS_METHOD = "memory.save_check_facts";
export const FLAG_CONFLICT_METHOD = "memory.flag_conflict";
export const SET_FACT_METHOD = "memory.set_fact";
/** At most this many similar items go to the model. */
export const SAVE_CHECK_TOP = 5;
/**
 * "Nothing similar" floor: the share of the shorter text's words that the stored item has too. The recall score mixes in
 * recency and importance (memory/src/recall.ts), so it cannot say "unrelated"; D4's recall floor is not there yet.
 */
export const SAVE_CHECK_FLOOR = 0.2;
export const SAVE_CHECK_ACTIONS = ["add", "update", "delete", "none", "conflict"] as const;
export type SaveCheckAction = (typeof SAVE_CHECK_ACTIONS)[number];
/** A plain retraction of an earlier statement (design D2 decision 2: only then may a save "delete"). */
export const RETRACTION_RE = /\b(no longer|forget|not any ?more|stopped)\b/i;
/** D1 fact key (memory/src/projection.ts FACT_KEY_RE). */
const FACT_KEY_RE = /^[a-z0-9][a-z0-9 _.:-]{0,63}$/;

/** One item as aux-node's memory.save_check_facts gives it. */
export interface SaveCheckItem {
  item_id: string;
  text: string;
  open: boolean;
  sensitivity?: string;
  subject?: string;
  kind?: string;
}

export interface SaveCheckFacts {
  item?: SaveCheckItem;
  duplicate_of?: SaveCheckItem;
  similar?: Array<SaveCheckItem & { score?: number }>;
}

export interface SaveCheckDecision {
  action: SaveCheckAction;
  target?: string;
  subject?: string;
  kind?: string;
  why: string;
}

/** The model call: one system + prompt, the answer's text. */
export type SaveCheckAsk = (req: { system: string; prompt: string; signal: AbortSignal }) => Promise<string>;

export interface SaveCheckIO {
  /** The background agent's bus; every call names `agent`. */
  request<R>(method: string, params: Record<string, unknown>): Promise<R>;
  /** The one model call (lazy: rules that need no model never build it). */
  ask: SaveCheckAsk;
  signal: AbortSignal;
  warn?: (line: string) => void;
}

export interface SaveCheckOutcome {
  /** What was decided; skipped = nothing to check (the item is gone, closed, or aux-node cannot answer). */
  action: SaveCheckAction | "skipped";
  by: "rules" | "model" | "none";
  /** Change lines (plain words, at most 200 characters each). */
  lines: string[];
  model_calls: number;
  warning?: string;
}

const STOP = new Set(
  "a an the is are was were be been am i me my we our you your he she it its they them their this that these those of to in on at for from by with and or but not as so do does did has have had s now".split(" "),
);

function words(text: string): Set<string> {
  return new Set(normaliseText(text).split(" ").filter((w) => w.length > 1 && !STOP.has(w)));
}

/** Share of the shorter text's content words that the other text has too (0..1). */
export function wordOverlap(a: string, b: string): number {
  const x = words(a);
  const y = words(b);
  if (x.size === 0 || y.size === 0) return 0;
  let shared = 0;
  for (const w of x) if (y.has(w)) shared++;
  return shared / Math.min(x.size, y.size);
}

function quote(text: string, max = 60): string {
  const t = text.replace(/\s+/g, " ").trim();
  return `"${t.length > max ? `${t.slice(0, max - 1)}…` : t}"`;
}

const line = (s: string): string => s.slice(0, 200);

export const DECISION_SYSTEM = "You keep an agent's long-term memory tidy. Answer with one JSON object only, no other text.";

/** The decision prompt (Mem0's update-memory prompt, shortened to plain words, plus conflict). */
export function decisionPrompt(item: SaveCheckItem, similar: readonly SaveCheckItem[]): string {
  return [
    "A new memory was just saved. Compare it with the stored memories below and pick ONE action:",
    "- add: the new memory is new information; keep both.",
    "- update: the new memory is a newer or fuller version of one stored memory about the same thing; the stored one is replaced (target = its id).",
    '- delete: the new memory plainly takes back one stored memory (for example "no longer", "forget that"); the stored one stops being used (target = its id).',
    "- none: the new memory says nothing that one stored memory does not already say (target = that id).",
    "- conflict: the new memory contradicts one stored memory and it is not clear which one is right; both are kept and the owner decides (target = its id).",
    "If the new memory is one value of a fact that has one value at a time (for example the owner's timezone), add subject and kind as a few lowercase words (owner, timezone).",
    "",
    "Stored memories:",
    ...similar.map((s) => `[${s.item_id}] ${s.text.replace(/\s+/g, " ").slice(0, 500)}`),
    "",
    `New memory: ${item.text.replace(/\s+/g, " ").slice(0, 1000)}`,
    "",
    'Answer only with JSON: {"action": "add|update|delete|none|conflict", "target": "<id of a stored memory, or empty>", "subject": "", "kind": "", "why": "<at most 200 characters>"}',
  ].join("\n");
}

/**
 * Mnemosyne validate_conflict_pair's check, for the decision: strip a ``` fence, parse strict JSON, every field typed; the
 * target must be one of the stored memories shown (an "item:" prefix is accepted). null = not a usable answer.
 */
export function parseDecision(raw: string, targets: ReadonlySet<string>): SaveCheckDecision | null {
  let text = typeof raw === "string" ? raw.trim() : "";
  if (text.startsWith("```")) {
    const m = /```(?:json)?\s*([\s\S]*?)\s*```/.exec(text);
    if (m) text = m[1]!;
  }
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.action !== "string" || !(SAVE_CHECK_ACTIONS as readonly string[]).includes(o.action)) return null;
  if (typeof o.why !== "string") return null;
  const action = o.action as SaveCheckAction;
  let target: string | undefined;
  if (o.target !== undefined && o.target !== null && o.target !== "") {
    if (typeof o.target !== "string") return null;
    const t = o.target.trim().replace(/^item:/, "");
    if (!targets.has(t)) return null;
    target = t;
  }
  if ((action === "update" || action === "delete" || action === "conflict") && target === undefined) return null;
  const out: SaveCheckDecision = { action, why: o.why.replace(/\s+/g, " ").trim().slice(0, 200) };
  if (target !== undefined) out.target = target;
  const key = (x: unknown): string | null => (typeof x === "string" && FACT_KEY_RE.test(x.trim().toLowerCase().replace(/\s+/g, " ")) ? x.trim().toLowerCase().replace(/\s+/g, " ") : null);
  const subject = key(o.subject);
  const kind = key(o.kind);
  if (subject !== null && kind !== null) {
    out.subject = subject;
    out.kind = kind;
  }
  return out;
}

/** The candidates the model sees: older open items above the floor, best overlap first, at most SAVE_CHECK_TOP. */
export function similarAbove(item: SaveCheckItem, similar: readonly (SaveCheckItem & { score?: number })[]): SaveCheckItem[] {
  return similar
    .filter((s) => s.item_id !== item.item_id && s.open && s.sensitivity !== "secret")
    .map((s, i) => ({ s, i, o: wordOverlap(item.text, s.text) }))
    .filter((x) => x.o >= SAVE_CHECK_FLOOR)
    .sort((a, b) => b.o - a.o || a.i - b.i)
    .slice(0, SAVE_CHECK_TOP)
    .map((x) => x.s);
}

/**
 * The save check of one new item of `agent` (design D2). Returns what it decided and the change lines; throws only when a
 * write fails (the job is tried again later). A model answer that is not usable changes nothing.
 */
export async function saveCheck(io: SaveCheckIO, agent: string, itemId: string): Promise<SaveCheckOutcome> {
  const skipped = (why: string): SaveCheckOutcome => ({ action: "skipped", by: "none", lines: [], model_calls: 0, warning: why });
  let facts: SaveCheckFacts;
  try {
    facts = (await io.request<SaveCheckFacts>(SAVE_CHECK_FACTS_METHOD, { agent, item_id: itemId })) ?? {};
  } catch (e) {
    if (isMissingMethod(e)) return skipped("aux-node on this machine has no save check yet (memory.save_check_facts)");
    throw e;
  }
  const item = facts.item;
  if (!item) return skipped(`item ${itemId} is not there any more`);
  if (!item.open) return skipped(`${itemRef(itemId)} is not in use any more`);
  const forget = (id: string, reason: string) => io.request(`memory.forget`, { agent, item_id: id, reason: reason.slice(0, 300) });

  // rule 1: exact duplicate of an older open item -> no change (the new copy is closed), no model
  const dup = facts.duplicate_of;
  if (dup && dup.item_id !== item.item_id) {
    await forget(item.item_id, `same as ${itemRef(dup.item_id)} (save check)`);
    return { action: "none", by: "rules", model_calls: 0, lines: [line(`no change: ${quote(item.text)} is already remembered as ${itemRef(dup.item_id)}`)] };
  }
  // rule 2: nothing similar -> keep, no model
  const cands = similarAbove(item, facts.similar ?? []);
  if (cands.length === 0) return { action: "add", by: "rules", model_calls: 0, lines: [line(`kept new memory ${quote(item.text)}: nothing similar is stored`)] };
  // K2: a secret item never goes to a model
  if (item.sensitivity === "secret") return { action: "add", by: "rules", model_calls: 0, lines: [line(`kept new memory ${itemRef(item.item_id)}: it is secret, so it is not compared by a model`)] };

  // one curation-lane call
  const raw = await io.ask({ system: DECISION_SYSTEM, prompt: decisionPrompt(item, cands), signal: io.signal });
  const byId = new Map(cands.map((c) => [c.item_id, c]));
  const d = parseDecision(raw, new Set(byId.keys()));
  if (!d) {
    const warning = `save check of ${itemRef(item.item_id)}: the model gave no usable answer, nothing changed`;
    io.warn?.(warning);
    return { action: "none", by: "model", model_calls: 1, warning, lines: [line(`no change for ${quote(item.text)}: the check gave no usable answer`)] };
  }
  const target = d.target !== undefined ? byId.get(d.target) : undefined;
  const why = d.why ? `: ${d.why}` : "";
  const out = (action: SaveCheckAction, l: string): SaveCheckOutcome => ({ action, by: "model", model_calls: 1, lines: [line(l)] });
  const setFact = async (subject: string | undefined, kind: string | undefined): Promise<void> => {
    if (subject === undefined || kind === undefined) return;
    try {
      await io.request(SET_FACT_METHOD, { agent, item_id: item.item_id, subject, kind });
    } catch (e) {
      if (!isMissingMethod(e)) throw e;
    }
  };

  let action = d.action;
  // decision 2: "delete" only on a plain retraction; anything else that disagrees is flagged on both sides
  if (action === "delete" && !RETRACTION_RE.test(item.text)) action = "conflict";
  switch (action) {
    case "add":
      await setFact(d.subject, d.kind);
      return out("add", `added new memory ${quote(item.text)}${why}`);
    case "none":
      if (!target) return out("none", `no change: ${quote(item.text)} kept${why}`);
      await forget(item.item_id, `same as ${itemRef(target.item_id)} (save check)${why}`);
      return out("none", `no change: ${quote(item.text)} is already remembered as ${itemRef(target.item_id)}${why}`);
    case "update":
      await forget(target!.item_id, `superseded by ${itemRef(item.item_id)} (save check)${why}`);
      // the new value is a value of the old one's fact unless the model named another
      await setFact(d.subject ?? target!.subject, d.kind ?? target!.kind);
      return out("update", `updated: ${quote(item.text, 50)} replaces ${itemRef(target!.item_id)} ${quote(target!.text, 50)}`);
    case "delete":
      await forget(target!.item_id, `taken back by ${itemRef(item.item_id)} (save check)${why}`);
      return out("delete", `no longer used: ${itemRef(target!.item_id)} ${quote(target!.text, 50)}, taken back by ${quote(item.text, 50)}`);
    case "conflict": {
      try {
        await io.request(FLAG_CONFLICT_METHOD, { agent, a: target!.item_id, b: item.item_id, why: d.why || "the two disagree" });
      } catch (e) {
        if (isMissingMethod(e)) return { ...skipped("aux-node on this machine cannot flag conflicts yet (memory.flag_conflict)"), model_calls: 1 };
        throw e;
      }
      return out("conflict", `conflict flagged: ${itemRef(target!.item_id)} ${quote(target!.text, 40)} vs ${itemRef(item.item_id)} ${quote(item.text, 40)}; both kept, say "keep <ref>" to settle it`);
    }
  }
}

/** The curation-lane call (skill_health.ts laneAsk: usage lands with lane curation and the job id). */
export function laneAsk(env: JobEnv, ctx: JobCtx): SaveCheckAsk {
  const chat = makeLaneChat({ lane: "curation", config: env.profile.lanes.curation, catalog: env.catalog, coreEndpoint: env.coreEndpoint, onUsage: (u) => ctx.usage(u) });
  return async ({ system, prompt, signal }) => {
    const messages: Message[] = [{ role: "user", content: [{ type: "text", text: prompt }], timestamp: Date.now() } as Message];
    const { message } = await chat({ system, messages, tools: [], signal });
    return assistantText(message);
  };
}

/** The save check's IO for a job: the background agent's bus (touching the watchdog) and a lazy model call. */
export function saveCheckIO(env: JobEnv, ctx: JobCtx, ask?: (env: JobEnv, ctx: JobCtx) => SaveCheckAsk, warn?: (l: string) => void): SaveCheckIO {
  let a: SaveCheckAsk | undefined;
  return {
    request: async <R>(method: string, params: Record<string, unknown>) => {
      const r = await env.bus.request<R>(method, params);
      ctx.touch();
      return r;
    },
    ask: (req) => (a ??= (ask ?? laneAsk)(env, ctx))(req),
    signal: ctx.signal,
    ...(warn ? { warn } : {}),
  };
}

export interface SaveCheckJobOptions {
  /** The model call (tests: a stub). Default: one curation-lane call (laneAsk). */
  ask?: (env: JobEnv, ctx: JobCtx) => SaveCheckAsk;
  /** Each check's outcome (tests, MEMEVAL). */
  onOutcome?: (o: SaveCheckOutcome, job: JobCtx["job"]) => void;
}

/** The save_check job kind: ref = the item id, for_agent = the agent whose item it is. */
export function makeSaveCheckJob(o: SaveCheckJobOptions = {}): JobRunner {
  return async (env, ctx): Promise<JobResult> => {
    const agent = ctx.job.for_agent;
    const itemId = ctx.job.ref.trim();
    if (!agent || agent === "background" || !itemId) return { status: "skipped", changes: [], error: "no agent or item to check" };
    if (ctx.signal.aborted) return { status: "failed", changes: [], error: "stopped" };
    const warnings: string[] = [];
    const r = await saveCheck(saveCheckIO(env, ctx, o.ask, (l) => void warnings.push(l)), agent, itemId);
    o.onOutcome?.(r, ctx.job);
    if (r.action === "skipped") return { status: "skipped", changes: [], ...(r.warning ? { error: r.warning } : {}) };
    return { status: "done", changes: r.lines, ...(r.warning ? { error: r.warning } : {}) };
  };
}

export const runSaveCheckJob: JobRunner = makeSaveCheckJob();

/** Registered in jobs.ts JOB_RUNNERS. */
export const SAVE_CHECK_RUNNERS = Object.freeze({ [SAVE_CHECK_JOB]: runSaveCheckJob });
