// B2 (card t_e2ac88e6, v0.10.2): the post-turn review, like Hermes agent/background_review.py. After a non-trivial turn
// ends, ONE background call on the `curation` lane reads a short digest of the turn and may save durable facts
// (remember), owner preferences (notes) and a reusable workflow (skill_manage create/patch, shared skills folder).
// It runs after the owner has the answer, one at a time per agent (a second turn ending while one runs is skipped),
// never blocks the turn result, and a profile `[learning] review = false` turns it off. Writes go through the same
// tools as a normal turn, so each one is ledgered first (memory_write, skill_write, notes); the model calls are
// `usage` events with lane "curation". No allow-list and no approval gate: everything is recorded, nothing asked.
// v1.1.0 C5 (docs/78-v110-design.md 1 M5 "Life cycle hooks"): every tool call of the review runs with the write origin
// `review` (skills/src/provenance.ts, Hermes tools/skill_provenance.py BACKGROUND_REVIEW), so a skill it creates is
// recorded `created_by: review`, one of the two kinds the curator may put away when unused.
import type { AssistantMessage, Message, Tool, ToolCall } from "@earendil-works/pi-ai";
import { withWriteOrigin } from "../../skills/src/provenance.ts";
import type { LaneChatFn } from "./lane.ts";

/** Default: this many tool calls make a turn worth a review. */
export const REVIEW_MIN_TOOL_CALLS = 3;
/** Model rounds of the review loop (each round may call several tools). */
export const REVIEW_MAX_ROUNDS = 6;
/** The only tools the review may call. */
export const REVIEW_TOOL_NAMES = ["remember", "notes", "skill_manage", "skills_list", "skill_view", "recall"] as const;

export interface TurnDigest {
  userText: string;
  assistantText: string;
  /** In call order: tool name, whether it succeeded, a short argument preview. */
  tools: Array<{ name: string; ok: boolean; args: string }>;
  /** Owner steers received while the turn ran. */
  steers: string[];
  stopReason: string;
}

const CORRECTION_RE = /^\s*(no[,.! ]|nope|wrong|that'?s (not|wrong)|not what i|actually[, ]|i said|don'?t |do not |stop |instead[, ]|you should(n'?t)? )/i;

/** True when the owner's text reads as a correction of the agent. */
export function looksLikeCorrection(text: string): boolean {
  return CORRECTION_RE.test(text);
}

/** A tool failed and the same tool later succeeded (the agent worked something out). */
export function failedThenFixed(tools: TurnDigest["tools"]): boolean {
  return tools.some((t, i) => !t.ok && tools.slice(i + 1).some((u) => u.ok && u.name === t.name));
}

/** Why this turn deserves a review, or null for a trivial one. */
export function reviewReason(d: TurnDigest, minToolCalls = REVIEW_MIN_TOOL_CALLS): string | null {
  if (d.stopReason === "cancelled" || d.stopReason === "error") return null;
  // the review's own kinds of write are not worth reviewing again
  if (d.tools.length >= minToolCalls) return `${d.tools.length} tool calls`;
  if (failedThenFixed(d.tools)) return "a failure that was then fixed";
  if (d.steers.some(looksLikeCorrection) || looksLikeCorrection(d.userText)) return "an owner correction";
  return null;
}

/**
 * D110a: the same gate for an exploring RUN as for a turn (a trivial one is not reviewed). `tried` = items pressed or called, `wasted` = presses that
 * got nothing. The review of a run is mission/src/learn/explore_skill.ts reviewMethod: it patches the app's explore-<app> skill through skill_manage.
 */
export interface ExploreRunDigest {
  tried: number;
  covered: number;
  failed: number;
  wasted: number;
  /** Command timings learned while exploring. */
  timed?: number;
}

export function exploreReviewReason(d: ExploreRunDigest): string | null {
  if (d.tried === 0 && !d.timed) return null;
  if (d.wasted >= 3) return `${d.wasted} presses got nothing`;
  if (d.failed > 0 && d.covered > 0) return "some items worked and some did not";
  return `${d.tried} item${d.tried === 1 ? "" : "s"} tried`;
}

/** v1.1.0 C15 (design 5.4 point 5, at the source): skill failures belong to the skill health watch, not to memory. */
export const SKILL_FAILURES_LINE = "Skill failures are recorded by the skill health watch; do not save them as memories.";

/**
 * Hermes agent/background_review.py _DO_NOT_CAPTURE_BLOCK (MIT), in plain words: what a review never saves. The background
 * review job (background/jobs.ts runReviewJob) adds it after the review prompt.
 */
export const DO_NOT_CAPTURE =
  "Do not save: failures that come from the machine's setup (a missing program, a missing key, a path that moved: the owner can fix those), " +
  "claims that a tool does not work, errors that went away within the turn, one-off tasks, or steps that never worked. " +
  SKILL_FAILURES_LINE;

const SYSTEM = [
  "You review one finished turn of an assistant so it gets better over time. You are not talking to the owner.",
  "Use the tools to save only what is durable and useful later; do nothing when nothing qualifies (just reply 'nothing to save').",
  "- remember: one self-contained durable fact or decision (not chat, not steps of this one task).",
  "- notes (file=user): the owner's preferences, habits and corrections; (file=memory): short lessons for yourself. Keep entries short.",
  "- skill_manage: when the turn found a reusable multi-step workflow, create a skill (action=create, content = full SKILL.md with frontmatter name and description) or patch an existing one with what you learned. Check skills_list first so you patch rather than duplicate.",
  "Never save secrets, passwords or tokens. Be brief: at most a few writes.",
].join("\n");

/** The user message of the review: a bounded digest of the turn. */
export function buildReviewPrompt(d: TurnDigest, reason: string): string {
  const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}...` : s);
  const calls = d.tools.slice(0, 40).map((t) => `- ${t.name} ${t.ok ? "ok" : "FAILED"} ${t.args}`.trimEnd());
  return [
    `Why this turn is reviewed: ${reason}.`,
    "",
    "Owner's request:",
    clip(d.userText, 1500),
    ...(d.steers.length ? ["", "Owner messages during the turn:", ...d.steers.slice(0, 5).map((s) => `- ${clip(s, 300)}`)] : []),
    "",
    `Tool calls (${d.tools.length}):`,
    ...(calls.length ? calls : ["- none"]),
    "",
    "Final answer:",
    clip(d.assistantText, 2000),
  ].join("\n");
}

export interface ReviewTool {
  declaration: Tool;
  run(args: Record<string, unknown>, signal: AbortSignal): Promise<{ text: string; isError: boolean }>;
}

export interface ReviewWrite {
  tool: string;
  ok: boolean;
  detail: string;
}

export interface ReviewResult {
  rounds: number;
  writes: ReviewWrite[];
  error?: string;
}

function isWrite(name: string, args: Record<string, unknown>): boolean {
  if (name === "skill_manage") return args.action === "create" || args.action === "patch" || args.action === "write_file";
  return name === "remember" || name === "notes";
}

/** The review's tool loop: chat, run the tool calls it asks for, repeat until it answers in text or the rounds run out. */
export async function runReview(o: {
  chat: LaneChatFn;
  tools: Map<string, ReviewTool>;
  digest: TurnDigest;
  reason: string;
  signal: AbortSignal;
  maxRounds?: number;
}): Promise<ReviewResult> {
  const messages: Message[] = [{ role: "user", content: [{ type: "text", text: buildReviewPrompt(o.digest, o.reason) }], timestamp: Date.now() }];
  const decls = [...o.tools.values()].map((t) => t.declaration);
  const writes: ReviewWrite[] = [];
  const max = o.maxRounds ?? REVIEW_MAX_ROUNDS;
  let rounds = 0;
  try {
    while (rounds < max) {
      rounds++;
      const { message } = await o.chat({ system: SYSTEM, messages, tools: decls, signal: o.signal });
      messages.push(message);
      const calls = message.content.filter((b): b is ToolCall => b.type === "toolCall");
      if (calls.length === 0) break;
      for (const c of calls) {
        const tool = o.tools.get(c.name);
        const args = (c.arguments ?? {}) as Record<string, unknown>;
        let text: string;
        let isError = false;
        if (!tool) {
          text = `unknown tool ${c.name}`;
          isError = true;
        } else {
          try {
            ({ text, isError } = await withWriteOrigin("review", () => tool.run(args, o.signal)));
          } catch (e) {
            text = e instanceof Error ? e.message : String(e);
            isError = true;
          }
        }
        if (tool && isWrite(c.name, args)) writes.push({ tool: c.name, ok: !isError, detail: text.slice(0, 200) });
        messages.push({ role: "toolResult", toolCallId: c.id, toolName: c.name, content: [{ type: "text", text }], isError, timestamp: Date.now() } as Message);
      }
    }
    return { rounds, writes };
  } catch (e) {
    return { rounds, writes, error: e instanceof Error ? e.message : String(e) };
  }
}

export type ReviewStart = "started" | "trivial" | "busy" | "disabled";

/**
 * One review at a time per agent. `maybeStart` is synchronous and returns at once: the work begins on a later
 * tick, so the caller (the turn result) is never delayed. A second request while one runs is skipped.
 */
export class ReviewScheduler {
  #running: Promise<ReviewResult | undefined> | null = null;
  readonly #o: {
    enabled: () => boolean;
    minToolCalls: () => number;
    run: (d: TurnDigest, reason: string) => Promise<ReviewResult>;
    onDone?: (r: ReviewResult | undefined, reason: string, err?: unknown) => void;
  };

  constructor(o: ReviewScheduler["#o"]) {
    this.#o = o;
  }

  get running(): boolean {
    return this.#running !== null;
  }

  maybeStart(d: TurnDigest): ReviewStart {
    if (!this.#o.enabled()) return "disabled";
    const reason = reviewReason(d, this.#o.minToolCalls());
    if (reason === null) return "trivial";
    if (this.#running) return "busy";
    const p: Promise<ReviewResult | undefined> = new Promise<void>((r) => setImmediate(r))
      .then(() => this.#o.run(d, reason))
      .then(
        (r) => {
          this.#o.onDone?.(r, reason);
          return r;
        },
        (err) => {
          this.#o.onDone?.(undefined, reason, err);
          return undefined;
        },
      )
      .finally(() => {
        if (this.#running === p) this.#running = null;
      });
    this.#running = p;
    return "started";
  }

  /** Resolves when the review that is running (if any) has finished. For tests and shutdown. */
  async idle(): Promise<void> {
    while (this.#running) await this.#running;
  }
}

/** Text of an assistant message (for the digest). */
export function assistantText(msg: AssistantMessage | undefined): string {
  if (!msg) return "";
  return msg.content
    .filter((b): b is { type: "text"; text: string } => b.type === "text")
    .map((b) => b.text)
    .join("");
}
