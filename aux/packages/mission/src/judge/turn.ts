// The overlord goal judgement turn. A mission with no
// success goals, or whose every goal is judged met, ends done by itself (actor overlord); see finishByItself.
// Specification references:
// - specs/009-missions/spec.md scenario 7 (goal judgement and report), design decisions 3 (mission_goal_judgement is
//   a new ledger kind appended like any event), 6 (the chat shows it as a judgement message) and 10 (`done` requires
//   the goal judgement; a cap hit is visible, never a silent retry)
// - specs/009-missions/tasks.md
//
// When a mission is `judging`, one overlord agent turn gets the success criteria, the findings (text plus
// evidence refs) and the work the runner confirmed in this run (work_proof.ts) and answers with JSON rows
// {criterion, verdict met|unmet|unknown, evidence_refs[], reason}. A met row counts only when evidence_refs names a
// finding id, an evidence ref recorded for this mission, or a fully checked line of that work
// (docs/v1.4.7/README.md, nc1 and nc6). An invalid reply, or a met row without that, gets one repair turn; a row still
// without it then becomes unknown. A valid reply is appended as `mission_goal_judgement`; the mission stays
// `judging` when a goal is unmet or unclear, until the owner confirms or overrides (confirm.ts). When there are no
// goals (no model turn at all) or every row is met, the mission ends done at once with no Confirm. The caps apply:
// a cap hit (or a reply still invalid after the repair) leaves the mission `judging` with an alert, nothing is auto-decided.

import type { LedgerAppendEventInput } from "@trellis/aux-sdk";

import type { NotificationsPort } from "../chat/alerts.ts";
import type { RunTurnFn, TurnReply } from "../plan/turn.ts";
import type { AppendFn } from "../store/api.ts";
import { ulid } from "../store/api.ts";
import { capProof, type WorkProof } from "./work_proof.ts";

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
  /** The steps and cards the runner confirmed in the mission's current run. */
  proof?: (mission_id: string) => WorkProof[];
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

export function judgingPrompt(m: { mission_id: string; objective: string; success_criteria: string[] }, findings: JudgeFinding[], work: { listed: WorkProof[]; left_out: number }): string {
  return [
    "You are the overlord judge. Judge each success criterion of this mission against the findings and the confirmed work listed below only.",
    "",
    `Mission: ${m.mission_id}`,
    `Objective: ${m.objective}`,
    "Success criteria:",
    ...m.success_criteria.map((c, i) => `  ${i + 1}. ${c}`),
    "Findings (id, text, evidence refs):",
    ...(findings.length
      ? findings.map((f) => `  ${f.finding_id}${f.task_id ? ` [${f.task_id}]` : ""}: ${f.text} refs=[${f.evidence_refs.join(", ")}]`)
      : ["  (none)"]),
    ...(work.listed.length
      ? [
          "Confirmed by the runner in this run of the mission (id: what it shows):",
          ...work.listed.map((w) => `  ${w.id}${w.checked ? "" : " [not fully checked]"}: ${w.text}`),
          ...(work.left_out ? [`  (${work.left_out} more lines were left out)`] : []),
          "A line marked [not fully checked] may not be the only proof of a met goal.",
        ]
      : []),
    "",
    "Answer with JSON only, one row per criterion:",
    '{"rows":[{"criterion":1,"verdict":"met|unmet|unknown","evidence_refs":["<finding id or evidence ref>"],"reason":"..."}]}',
    "Use unknown when nothing listed shows it either way.",
    "A met row must put in evidence_refs at least one finding id, evidence ref or confirmed line id listed above. Cite only those.",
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

const NO_PROOF = "Not counted as met: no recorded proof was named for this goal.";
const WEAK_PROOF = "Not counted as met: the only proof named was not fully checked.";

/** Met rows that name nothing in `recorded`: no finding id, evidence ref or fully checked line. */
function unproven(rows: readonly JudgementRow[], recorded: ReadonlySet<string>): JudgementRow[] {
  return rows.filter((r) => r.verdict === "met" && !r.evidence_refs.some((x) => recorded.has(x)));
}

/** What the correction turn is told: which goals lack proof and what may be cited. */
function proofError(rows: readonly JudgementRow[], recorded: ReadonlySet<string>): string {
  const goals = `${rows.map((r) => `goal ${r.criterion}`).join(", ")}: marked met without recorded proof`;
  return recorded.size
    ? `${goals}. A met row must cite at least one of: ${[...recorded].join(", ")}. A line not fully checked does not count alone. If none shows it, answer unknown.`
    : `${goals}. Nothing fully checked is recorded for this mission, so answer unknown or unmet.`;
}

/** The cap that stopped a turn, or null (a thrown E_CAP_REACHED or a budget-stop reply). */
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
 * Ends a judging mission done with no owner Confirm: appends mission_goal_confirmed by `overlord`, then moves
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
    // Nothing to check, so no model turn and no Confirm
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
  const findings = deps.findings(mission_id);
  const work = capProof(deps.proof?.(mission_id) ?? []);
  // What proves a goal by itself, and what is listed but never enough alone
  const recorded = new Set([...findings.flatMap((f) => [f.finding_id, ...f.evidence_refs]), ...work.listed.filter((w) => w.checked).map((w) => w.id)]);
  const weak = new Set(work.listed.filter((w) => !w.checked).map((w) => w.id));
  let prompt = judgingPrompt({ mission_id, objective: m.objective ?? m.text ?? "", success_criteria: criteria }, findings, work);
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
    const lacking = parsed.ok ? unproven(parsed.rows, recorded) : [];
    // A valid reply is taken when every met row has proof, or on the last attempt with those rows turned unknown.
    if (parsed.ok && (lacking.length === 0 || attempt === 2)) {
      const rows = parsed.rows.map((r): JudgementRow => (lacking.includes(r) ? { ...r, verdict: "unknown", evidence_refs: [], reason: r.evidence_refs.some((x) => weak.has(x)) ? WEAK_PROOF : NO_PROOF } : r));
      const judgement_id = deps.newId?.() ?? `j-${ulid(now().getTime())}`;
      const payload = {
        mission_id,
        judgement_id,
        criteria: rows,
        text: judgementText(rows),
        actions: allGoalsMet(rows) ? [] : ["confirm", "override"],
        by: "overlord",
        at: now().toISOString(),
      };
      const { event_id } = await appendOne(deps, "mission_goal_judgement", payload);
      if (allGoalsMet(rows)) {
        await finishByItself(deps, mission_id, judgement_id, rows);
        return { state: "done", judgement_id, event_id, rows };
      }
      return { state: "judged", judgement_id, event_id, rows };
    }
    error = parsed.ok ? proofError(lacking, recorded) : parsed.error;
    prompt = [`Your judgement was refused: ${error}`, "Answer again with the corrected JSON only, in the same format.", "", prompt].join("\n");
  }
  return alert(deps, mission_id, `judgement_invalid: ${error}`, now().toISOString());
}
