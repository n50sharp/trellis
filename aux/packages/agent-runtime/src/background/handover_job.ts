// v1.1.0 C18 (docs/78-v110-design.md 6.1 "Day/week handover", 6.2 "Reuse"): the day / week handover capsule, moved
// out of loop.ts handleHandover so the background agent makes it for each agent (03:00 job -> one `handover` job per
// agent). The agent's own `context.handover` bus method (loop.ts) calls the same function, so both make the same capsule.
// Source: Kheira agent-runtime/src/loop.ts handleHandover body and capsuleFromEvent (unchanged logic), @trellis/context
// handover().
import type { LedgerEvent } from "@trellis/aux-sdk";
import { handover, type AppendFn, type Capsule, type HandoverLevel, type SummarizeFn } from "@trellis/context";
import { redactSecrets } from "../redact.ts";

/** A `capsule_created` ledger event as a Capsule (null for any other event or a broken one). */
export function capsuleFromEvent(ev: LedgerEvent): Capsule | null {
  if (ev.kind !== "capsule_created") return null;
  const p = (ev.payload && typeof ev.payload === "object" ? ev.payload : {}) as Record<string, unknown>;
  const fields = (p.fields && typeof p.fields === "object" ? p.fields : {}) as Record<string, unknown>;
  const level = p.level;
  if (level !== "segment" && level !== "session" && level !== "day" && level !== "week") return null;
  const coversRaw = Array.isArray(p.covers) ? p.covers : [];
  const covers: [string, string] = [String(coversRaw[0] ?? ""), String(coversRaw[1] ?? "")];
  const model = typeof p.model === "string" ? p.model : "unknown";
  return {
    capsule_id: String(p.capsule_id ?? ""),
    level,
    covers,
    children: Array.isArray(fields.children) ? fields.children.map(String) : [],
    session_id: ev.session_id ?? null,
    sections: {
      goal: typeof fields.goal === "string" ? fields.goal : "",
      constraints: Array.isArray(fields.constraints) ? fields.constraints.map(String) : [],
      decisions: typeof fields.decisions === "string" ? fields.decisions : "",
      identifiers: Array.isArray(fields.identifiers) ? fields.identifiers.map(String) : [],
      open_items: typeof fields.open_items === "string" ? fields.open_items : "",
      next_actions: typeof fields.next_actions === "string" ? fields.next_actions : "",
      ...(typeof fields.last_user_message === "string" ? { last_user_message: fields.last_user_message } : {}),
    },
    text: typeof fields.text === "string" ? fields.text : "",
    model,
    prompt_version: typeof p.prompt_version === "string" ? p.prompt_version : "unknown",
    fallback: model === "fallback",
  };
}

/** The agent's capsules with their time (seq order kept), from its `capsule_created` events. */
export function capsulesOf(events: readonly LedgerEvent[]): Array<{ seq: number; tsMs: number; capsule: Capsule }> {
  const out: Array<{ seq: number; tsMs: number; capsule: Capsule }> = [];
  for (const ev of events) {
    const cap = capsuleFromEvent(ev);
    if (!cap) continue;
    const tsMs = Date.parse(ev.ts);
    out.push({ seq: ev.seq, tsMs: Number.isFinite(tsMs) ? tsMs : 0, capsule: cap });
  }
  return out;
}

export interface HandoverJobDeps {
  /** All of the agent's capsules (capsulesOf), oldest first. */
  capsules: ReadonlyArray<{ tsMs: number; capsule: Capsule }>;
  /** Only capsules up to this time (ms) count; undefined = all. */
  untilMs?: number;
  /** The compaction lane call (lane.ts makeLaneSummarize). */
  summarize: SummarizeFn;
  /** Appends the new capsule as the agent's (loop.ts: core; background: aux-node capsule.append). */
  append: AppendFn;
  /** The compaction lane's model id. */
  model: string;
  /** Tests: fixed capsule ids. */
  newId?: () => string;
}

/**
 * One handover: a day handover first makes the session capsules that are missing (sessions with new segments), then the
 * capsule of the level. Returns the new capsule id, or why nothing was made.
 */
export async function runHandoverJob(level: HandoverLevel, d: HandoverJobDeps): Promise<{ capsule_id?: string; skipped?: string }> {
  const capsules = d.capsules.filter((x) => d.untilMs === undefined || x.tsMs === 0 || x.tsMs <= d.untilMs).map((x) => x.capsule);
  const common = { summarize: d.summarize, append: d.append, redact: redactSecrets, model: d.model, ...(d.newId ? { newId: d.newId } : {}) };

  if (level === "day") {
    const coveredBySession = new Set(capsules.filter((c) => c.level === "session").flatMap((c) => c.children));
    const sessionsWithNewSegments = new Set(
      capsules.filter((c) => c.level === "segment" && c.session_id && !coveredBySession.has(c.capsule_id)).map((c) => c.session_id!),
    );
    for (const sid of sessionsWithNewSegments) {
      const scoped = capsules.filter((c) => c.session_id === sid && (c.level === "segment" || c.level === "session"));
      const sr = await handover("session", { ...common, capsules: scoped, session_id: sid });
      if ("capsule" in sr) capsules.push(sr.capsule);
    }
  }

  const res = await handover(level, { ...common, capsules });
  if ("capsule_id" in res) return { capsule_id: res.capsule_id };
  return { skipped: res.skipped };
}
