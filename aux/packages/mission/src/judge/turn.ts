// T112 step 1: the overlord goal judgement turn (E36-S06). v0.11.1 (D45/D48, Cheng 30 Nov): a mission with no
// success goals, or whose every goal is judged met, ends done by itself (actor overlord); see finishByItself.
// Specification references:
// - specs/009-missions/spec.md scenario 7 (goal judgement and report), design decisions 3 (mission_goal_judgement is
//   a new ledger kind appended like any event), 6 (the chat shows it as a judgement message) and 10 (`done` requires
//   the goal judgement; a cap hit is visible, never a silent retry)
// - specs/009-missions/tasks.md T112
//
// When a mission is `judging`, one overlord agent turn gets the success criteria and the findings (text plus
// evidence refs) and answers with JSON rows {criterion, verdict met|unmet|unknown, evidence_refs[], reason}. An
// invalid reply gets one repair turn. A valid reply is appended as `mission_goal_judgement`; the mission stays
// `judging` when a goal is unmet or unclear, until the owner confirms or overrides (confirm.ts). When there are no
// goals (no model turn at all) or every row is met, the mission ends done at once with no Confirm. The E20 caps apply:
// a cap hit (or a reply still invalid after the repair) leaves the mission `judging` with an alert, nothing is auto-decided.

import type { LedgerAppendEventInput } from "@trellis/aux-sdk";

import type { NotificationsPort } from "../chat/alerts.ts";
import type { RunTurnFn, TurnReply } from "../plan/turn.ts";
import type { AppendFn } from "../store/api.ts";
import { ulid } from "../store/api.ts";

export type Verdict = "met" | "unmet" | "unknown";
export const VERDICTS: readonly Verdict[] = ["met", "unmet", "unknown"];

/** One judged success criterion (1-based `criterion` number into the mission's success_criteria). */
export interface JudgementRow {
  criterion: number;
  text: string;
  verdict: Verdict;
  evidence_refs: string[];
  reason: string;
}

/** A finding as the judge reads it (FindingsConsumer.findings() fits). */
export interface JudgeFinding {
  finding_id: string;
  task_id?: string;
  text: string;
  evidence_refs: string[];
}

/** The mission store surface used here (store/api.ts `Missions` fits). */
export interface JudgeMissionsPort {
  get(p: { mission_id: string }): { mission: { mission_id: string; state: string; objective: string | null; text?: string; success_criteria: string[] } };
  transition(p: { mission_id: string; to: "judging" | "done" | "failed"; reason?: string; by?: string }): Promise<unknown>;
}

export interface JudgeTurnDeps {
  missions: JudgeMissionsPort;
  findings: (mission_id: string) => JudgeFinding[];
  runTurn: RunTurnFn;
  append: AppendFn;
  /** The existing notifications table (chat alerts); a cap hit or an unusable reply raises a row here. */
  notifications?: NotificationsPort;
  /** Called with each appended judgement (the confirm book applies it). */
  onEvent?: (ev: { kind: string; event_id: string; seq: number; payload: Record<string, unknown> }) => void;
  now?: () => Date;
  newId?: () => string;
}

export type JudgeOutcome =
  | { state: "judged"; judgement_id: string; event_id: string; rows: JudgementRow[] }
  /** No goals or every goal met: the mission ended done by itself. */
  | { state: "done"; judgement_id: string; event_id: string; rows: JudgementRow[] }
  | { state: "judging"; alert: string };

export function judgingPrompt(m: { mission_id: string; objective: string; success_criteria: string[] }, findings: JudgeFinding[]): string {
  return [
    "You are the overlord judge. Judge each success criterion of this mission against the findings only.",
    "",
    `Mission: ${m.mission_id}`,
    `Objective: ${m.objective}`,
    "Success criteria:",
    ...m.success_criteria.map((c, i) => `  ${i + 1}. ${c}`),
    "Findings (id, text, evidence refs):",
    ...(findings.length
      ? findings.map((f) => `  ${f.finding_id}${f.task_id ? ` [${f.task_id}]` : ""}: ${f.text} refs=[${f.evidence_refs.join(", ")}]`)
      : ["  (none)"]),
    "",
    "Answer with JSON only, one row per criterion:",
    '{"rows":[{"criterion":1,"verdict":"met|unmet|unknown","evidence_refs":["sha256:..."],"reason":"..."}]}',
    "Use unknown when the findings do not show it either way. Cite only evidence refs listed above.",
  ].join("\n");
}

function extractJson(text: string): unknown {
  const fence = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const body = fence ? fence[1]! : text;
  const a = body.indexOf("{");
  const b = body.lastIndexOf("}");
  if (a < 0 || b < a) throw new Error("no JSON object in the answer");
  return JSON.parse(body.slice(a, b + 1));
}

/** Validates a judge reply: exactly one row per criterion, a known verdict, string evidence refs. */
export function parseJudgementReply(text: string, criteria: string[]): { ok: true; rows: JudgementRow[] } | { ok: false; error: string } {
  let v: unknown;
  try {
    v = extractJson(text);
  } catch (e) {
    return { ok: false, error: `invalid JSON: ${(e as Error).message}` };
  }
  const raw = (v as { rows?: unknown })?.rows;
  if (!Array.isArray(raw)) return { ok: false, error: "rows must be a list" };
  const byNo = new Map<number, JudgementRow>();
  for (const r0 of raw) {
    const r = (r0 ?? {}) as Record<string, unknown>;
    const n = r.criterion;
    if (!Number.isInteger(n) || (n as number) < 1 || (n as number) > criteria.length) return { ok: false, error: `criterion ${String(n)} is not 1..${criteria.length}` };
    if (byNo.has(n as number)) return { ok: false, error: `criterion ${String(n)} judged twice` };
    if (!VERDICTS.includes(r.verdict as Verdict)) return { ok: false, error: `criterion ${String(n)}: verdict must be met, unmet or unknown` };
    const refs = Array.isArray(r.evidence_refs) ? r.evidence_refs.filter((x): x is string => typeof x === "string") : [];
    byNo.set(n as number, {
      criterion: n as number,
      text: criteria[(n as number) - 1]!,
      verdict: r.verdict as Verdict,
      evidence_refs: refs,
      reason: typeof r.reason === "string" ? r.reason : "",
    });
  }
  const missing = criteria.map((_, i) => i + 1).filter((n) => !byNo.has(n));
  if (missing.length) return { ok: false, error: `criteria not judged: ${missing.join(", ")}` };
  return { ok: true, rows: [...byNo.values()].sort((a, b) => a.criterion - b.criterion) };
}

/** The E20 cap that stopped a turn, or null (a thrown E_CAP_REACHED or a budget-stop reply). */
function capHit(r: { reply?: TurnReply; error?: unknown }): string | null {
  if (r.error) return (r.error as { message?: string }).message ?? "E_CAP_REACHED";
  if (r.reply?.cap) return r.reply.cap;
  if (r.reply?.stop_reason === "budget_stop") return "budget stop";
  return null;
}

/** One-line chat text for a judgement. */
export function judgementText(rows: JudgementRow[]): string {
  const met = rows.filter((r) => r.verdict === "met").length;
  return `goal judgement: ${met}/${rows.length} criteria met. ` + rows.map((r) => `${r.criterion}. ${r.verdict}: ${r.text}`).join("; ");
}

async function appendOne(deps: Pick<JudgeTurnDeps, "append" | "onEvent">, kind: string, payload: Record<string, unknown>): Promise<{ event_id: string; seq: number }> {
  const ev: LedgerAppendEventInput = { kind: kind as LedgerAppendEventInput["kind"], payload, sensitivity: "internal" };
  const [r] = await deps.append([ev]);
  if (!r) throw new Error(`ledger.append returned no receipt for ${kind}`);
  deps.onEvent?.({ kind, event_id: r.event_id, seq: r.seq, payload });
  return { event_id: r.event_id, seq: r.seq };
}

/** True when there is nothing to wait for: no rows, or every row met. */
export function allGoalsMet(rows: readonly { verdict: string }[]): boolean {
  return rows.every((r) => r.verdict === "met");
}

/**
 * Ends a judging mission done with no owner Confirm (D45/D48): appends mission_goal_confirmed by `overlord`, then moves
 * judging -> done. Internal path only: GoalJudge.confirm/override still need a human actor.
 */
export async function finishByItself(
  deps: Pick<JudgeTurnDeps, "missions" | "append" | "onEvent" | "now">,
  mission_id: string,
  judgement_id: string,
  rows: readonly { verdict: string }[],
): Promise<void> {
  const note = rows.length === 0 ? "no success goals" : "all goals met";
  const at = (deps.now ?? (() => new Date()))().toISOString();
  await appendOne(deps, "mission_goal_confirmed", { mission_id, judgement_id, note, outcome: "done", by: "overlord", at });
  await deps.missions.transition({ mission_id, to: "done", reason: `goal check: ${note}, finished by itself`, by: "overlord" });
}

async function alert(deps: JudgeTurnDeps, mission_id: string, reason: string, at: string): Promise<JudgeOutcome> {
  const text = `goal judgement stopped: ${reason}; the mission stays judging until the owner acts`;
  const { event_id } = await appendOne(deps, "mission_msg", { mission_id, msg_id: `g-${ulid()}`, from: "overlord", text, at });
  await deps.notifications?.put({ id: `${mission_id}/judge`, event_id, mission_id, severity: "warn", channel: "chat", state: "open", sent_at: at, reason });
  return { state: "judging", alert: reason };
}

/** Runs the judgement turn (plus at most one repair turn) for a running or judging mission. */
export async function judgeMission(deps: JudgeTurnDeps, mission_id: string): Promise<JudgeOutcome> {
  const now = deps.now ?? (() => new Date());
  let { mission: m } = deps.missions.get({ mission_id });
  if (m.state === "running") {
    await deps.missions.transition({ mission_id, to: "judging", reason: "tasks drained", by: "overlord" });
    m = deps.missions.get({ mission_id }).mission;
  }
  if (m.state !== "judging") throw new Error(`mission ${mission_id} is ${m.state}, not judging`);
  const criteria = m.success_criteria ?? [];
  if (criteria.length === 0) {
    // D45: nothing to check, so no model turn and no Confirm
    const judgement_id = deps.newId?.() ?? `j-${ulid(now().getTime())}`;
    const payload = {
      mission_id,
      judgement_id,
      criteria: [],
      text: "goal judgement: no success goals, nothing to check. The mission finishes by itself.",
      actions: [],
      by: "overlord",
      at: now().toISOString(),
    };
    const { event_id } = await appendOne(deps, "mission_goal_judgement", payload);
    await finishByItself(deps, mission_id, judgement_id, []);
    return { state: "done", judgement_id, event_id, rows: [] };
  }
  let prompt = judgingPrompt({ mission_id, objective: m.objective ?? m.text ?? "", success_criteria: criteria }, deps.findings(mission_id));
  let error = "";
  for (let attempt = 1; attempt <= 2; attempt++) {
    let r: { reply?: TurnReply; error?: unknown };
    try {
      r = { reply: await deps.runTurn({ mission_id, prompt, attempt }) };
    } catch (e) {
      if ((e as { code?: string })?.code !== "E_CAP_REACHED") throw e;
      r = { error: e };
    }
    const cap = capHit(r);
    if (cap) return alert(deps, mission_id, `cap_reached: ${cap}`, now().toISOString());
    const text = r.reply?.text ?? "";
    const parsed = parseJudgementReply(text, criteria);
    if (parsed.ok) {
      const judgement_id = deps.newId?.() ?? `j-${ulid(now().getTime())}`;
      const payload = {
        mission_id,
        judgement_id,
        criteria: parsed.rows,
        text: judgementText(parsed.rows),
        actions: allGoalsMet(parsed.rows) ? [] : ["confirm", "override"],
        by: "overlord",
        at: now().toISOString(),
      };
      const { event_id } = await appendOne(deps, "mission_goal_judgement", payload);
      if (allGoalsMet(parsed.rows)) {
        await finishByItself(deps, mission_id, judgement_id, parsed.rows);
        return { state: "done", judgement_id, event_id, rows: parsed.rows };
      }
      return { state: "judged", judgement_id, event_id, rows: parsed.rows };
    }
    error = parsed.error;
    prompt = [`Your judgement was refused: ${error}`, "Answer again with the corrected JSON only, in the same format.", "", prompt].join("\n");
  }
  return alert(deps, mission_id, `judgement_invalid: ${error}`, now().toISOString());
}
