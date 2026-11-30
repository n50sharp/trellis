// T104 step 2: the overlord planning turn (specs/009-missions/spec.md design decisions 4 and 10, scenario 1;
// plan.md D2 and D3). One overlord agent turn gets a fixed planning prompt (objective, criteria, constraints, the
// allowed apps, the online minions) and answers with a JSON plan:
//   {"steps":[{"instruction","assignee":"minion:<id>|capability:<c>","app_origin","criterion_refs":[]}]}
// An invalid reply (bad JSON, no steps, an app_origin outside the mission's apps) gets exactly one repair turn.
// Then the plan has failed (D28): the mission STAYS draft (draft -> blocked is not a legal move), and the reason is
// said in plain words in the mission's chat and kept on the mission (plan_error) so the mission view shows it.
// The E20 per-task caps apply to the turn: a cap hit (E_CAP_REACHED / budget stop) is a failure too, never a silent retry.
// A mission with no apps whose text holds an http(s) address gets that address as its app before planning (D28).
// A valid plan is recorded as `mission_planned` (revision + 1) and the mission moves draft -> planned.

import { PLAIN_REPLY } from "../chat/plain_reply.ts";
import { asCleanupStep, isCleanupStep } from "./cleanup.ts";
import { appFor, missionPlan, originOf, type MinionInfo, type PlanContext, type PlanToolDeps } from "./parse.ts";

export interface PlanStep {
  step_no: number;
  instruction: string;
  assignee: string;
  app_origin: string;
  app_id?: string;
  criterion_refs: number[];
}

export interface TurnRequest {
  mission_id: string;
  prompt: string;
  /** 1 for the planning turn, 2 for the repair turn. */
  attempt: number;
  /** D32: the agent profile that runs the turn. Planning always asks for PLANNER_PROFILE (no terminal, files or code tools). */
  profile?: string;
}

/** D32: the planning turn runs on this profile: it answers from the prompt and never calls tools. */
export const PLANNER_PROFILE = "overlord-plan";

/** The final answer of one agent turn (agent-runtime), the parts read here. */
export interface TurnReply {
  text: string;
  stop_reason?: string;
  /** Set when an E20 cap stopped the turn (e.g. "tool_calls cap (20) reached"). */
  cap?: string;
}

/** Starts one overlord agent turn (E06/E15 model, E04 tools incl. mission.plan) and resolves with its answer. */
export type RunTurnFn = (req: TurnRequest) => Promise<TurnReply>;

export interface PlanTurnDeps extends PlanToolDeps {
  runTurn: RunTurnFn;
  /** Agent id of the overlord planning turn, recorded as planned_by. */
  planned_by?: string;
  /** T148: a plan step no minion can do (the gap handler's onPlanGap). */
  /** D32: posts a line into the mission's chat history (shared by all screens); falls back to missions.say. */
  say?: (mission_id: string, text: string) => Promise<unknown>;
  onPlanGap?: (mission_id: string, gap: { step?: number; need: string }) => unknown;
}

export type PlanOutcome =
  | { state: "planned"; revision: number; steps: PlanStep[] }
  /** The plan failed; the mission is still draft. `reason` is the technical cause, `said` the plain line the owner got. */
  | { state: "draft"; reason: string; said: string };

export function planningPrompt(ctx: PlanContext): string {
  const m = ctx.mission;
  const lines = [
    "You are the overlord planner. Plan this mission into steps, each one task for one minion.",
    "Everything you need is in this message. Do not call any tool.",
    "",
    `Mission: ${m.mission_id}`,
    `Objective: ${m.objective}`,
    "Success criteria (refer to them by number in criterion_refs):",
    ...m.success_criteria.map((c, i) => `  ${i + 1}. ${c}`),
    `Scope: ${m.scope ?? "(none given)"}`,
    `Constraints: ${m.constraints.length ? m.constraints.join("; ") : "(none)"}`,
    ...(m.sub_objectives?.length
      ? ["Sub objectives (each needs at least one step, in this order):", ...m.sub_objectives.map((s, i) => `  ${i + 1}. ${s}`)]
      : []),
    ...(m.roles?.length ? ["Roles (who is involved, for context):", ...m.roles.map((r) => `  ${r.name}: ${r.does}`)] : []),
    `Time window: ${m.time_window ? JSON.stringify(m.time_window) : "(none)"}`,
    `Allowed apps (app_origin must be one of these): ${ctx.allowed_apps.join(", ") || "(none)"}`,
    "Online minions:",
    ...(ctx.minions.length
      ? ctx.minions.map(
          (n) =>
            `  minion:${n.node_id}${n.name ? ` name=${n.name}` : ""} capabilities=[${n.capabilities.join(", ")}] pane_apps=[${n.pane_apps.join(", ")}]`,
        )
      : ["  (none online; assign by capability:<c>)"]),
    "",
    "Answer with JSON only, no prose:",
    '{"steps":[{"instruction":"...","assignee":"minion:<id>|capability:<c>","app_origin":"<allowed app>","criterion_refs":[1]}]}',
    "At least one step. A step no minion can do yet is still planned, assigned by the capability it needs.",
    "If the objective or sub-objectives name an online machine (by name), assign those steps to that machine (minion:<id>).",
    'If the owner wrote a clean-up step (for example "clean up" or "close the apps"), plan it as the LAST step with "cleanup":true. It closes the apps this mission opened on every machine. Never add a clean-up step the owner did not write.',
    // R69/R68: a gap's `need` is read by the owner, so it follows the same plain-reply rule as every other owner reply.
    `A gap's "need" is read by the owner. ${PLAIN_REPLY}`,
  ];
  return lines.join("\n");
}

export function repairPrompt(error: string, previous: string): string {
  return [
    `Your plan was refused: ${error}`,
    "Answer again with the corrected plan as ONE JSON object only: no prose before or after it, no code fence, no tool calls. Same format:",
    '{"steps":[{"instruction":"...","assignee":"minion:<id>|capability:<c>","app_origin":"<allowed app>","criterion_refs":[1]}]}',
    "",
    "Your previous answer was:",
    previous.slice(0, 4000),
  ].join("\n");
}

/** The first balanced {...} in `text` from index `from` (string-aware), or null. */
function balancedObject(text: string, from: number): string | null {
  let depth = 0;
  let inStr = false;
  for (let i = from; i < text.length; i++) {
    const c = text[i]!;
    if (inStr) {
      if (c === "\\") i++;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return text.slice(from, i + 1);
  }
  return null;
}

/** D32: a fenced ```json block, leading or trailing prose and stray braces in the prose are all tolerated. */
function extractJson(text: string): unknown {
  const bodies = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)].map((m) => m[1]!);
  bodies.push(text);
  let first: unknown;
  let found = false;
  for (const body of bodies) {
    for (let a = body.indexOf("{"); a >= 0; a = body.indexOf("{", a + 1)) {
      const obj = balancedObject(body, a);
      if (!obj) continue;
      let v: unknown;
      try {
        v = JSON.parse(obj);
      } catch {
        continue;
      }
      if (v && typeof v === "object" && "steps" in (v as object)) return v;
      if (!found) {
        first = v;
        found = true;
      }
    }
  }
  if (found) return first;
  throw new Error("no JSON object in the answer");
}

/** Validates an agent reply against the planning context; steps are numbered 1..n in order. */
export function parsePlanReply(text: string, ctx: PlanContext): { ok: true; steps: PlanStep[] } | { ok: false; error: string } {
  let v: unknown;
  try {
    v = extractJson(text);
  } catch (e) {
    return { ok: false, error: `invalid JSON: ${(e as Error).message}` };
  }
  const raw = (v as { steps?: unknown })?.steps;
  if (!Array.isArray(raw) || raw.length === 0) return { ok: false, error: "steps must be a non-empty list" };
  const steps: PlanStep[] = [];
  for (const [i, s0] of raw.entries()) {
    const s = (s0 ?? {}) as Record<string, unknown>;
    const n = i + 1;
    if (typeof s.instruction !== "string" || s.instruction.trim() === "") return { ok: false, error: `step ${n}: instruction is required` };
    // R68: a step the planner marks cleanup:true reads as a clean-up step (the runner and fan-out recognise it by its text).
    const cleanup = s.cleanup === true || isCleanupStep(s.instruction);
    if (cleanup) s.instruction = asCleanupStep(s.instruction);
    if (typeof s.assignee !== "string" || !/^(minion|capability):.+$/.test(s.assignee)) {
      return { ok: false, error: `step ${n}: assignee must be minion:<id> or capability:<c>` };
    }
    if (s.assignee.startsWith("minion:") && !ctx.minions.some((m) => `minion:${m.node_id}` === s.assignee)) {
      return { ok: false, error: `step ${n}: ${s.assignee} is not an online minion with the work scope: no minion with the work scope can do this step` };
    }
    // A clean-up step opens nothing, so it needs no app of its own: it takes the first one the mission has.
    if (typeof s.app_origin !== "string" && cleanup && ctx.allowed_apps[0]) s.app_origin = ctx.allowed_apps[0];
    if (typeof s.app_origin !== "string") return { ok: false, error: `step ${n}: app_origin is required` };
    const app = appFor(ctx.mission.apps, s.app_origin);
    if (!app) return { ok: false, error: `step ${n}: app_origin ${s.app_origin} is not one of the mission's apps` };
    const refs = Array.isArray(s.criterion_refs) ? s.criterion_refs : [];
    if (!refs.every((r) => Number.isInteger(r))) return { ok: false, error: `step ${n}: criterion_refs must be integers` };
    const step: PlanStep = { step_no: n, instruction: s.instruction, assignee: s.assignee, app_origin: s.app_origin, criterion_refs: refs as number[] };
    if (typeof app === "object") step.app_id = app.app_id;
    steps.push(step);
  }
  return { ok: true, steps };
}

/** R48: online minions whose plain name appears in the objective or sub-objectives. */
export function namedOnlineMinions(ctx: PlanContext): MinionInfo[] {
  const texts = [ctx.mission.objective, ...(ctx.mission.sub_objectives ?? [])].filter(Boolean);
  if (texts.length === 0) return [];
  return ctx.minions.filter((m) => {
    if (!m.name) return false;
    const escaped = m.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(?<![a-zA-Z0-9_-])${escaped}(?![a-zA-Z0-9_-])`, "i");
    return texts.some((t) => re.test(t));
  });
}

function lackReason(target: MinionInfo, step: PlanStep, ctx: PlanContext): string | null {
  const who = target.name ?? target.node_id;
  if (step.assignee.startsWith("capability:")) {
    const cap = step.assignee.slice("capability:".length);
    const hasCap = target.capabilities.includes(cap) || (cap === "web" && target.capabilities.includes("pane"));
    if (!hasCap) return `${who} lacks capability ${cap}`;
  }
  const app = appFor(ctx.mission.apps, step.app_origin);
  if (app && typeof app === "object" && app.source === "desktop") {
    if (target.capabilities.length > 0 && !target.capabilities.includes("desktop")) {
      return `${who} lacks app ${app.app_id} (no desktop capability)`;
    }
  }
  return null;
}

/**
 * R48: when the objective or sub-objectives name exactly one online machine, move steps assigned elsewhere
 * onto that machine unless it lacks the required capability or app (in which case record a plan gap).
 */
export function applyNamedMachine(
  steps: PlanStep[],
  ctx: PlanContext,
): { steps: PlanStep[]; gaps: Array<{ step?: number; need: string }> } {
  const named = namedOnlineMinions(ctx);
  if (named.length !== 1) return { steps, gaps: [] };
  const target = named[0]!;
  const targetAssignee = `minion:${target.node_id}`;
  const gaps: Array<{ step?: number; need: string }> = [];
  const out = steps.map((step) => {
    if (step.assignee === targetAssignee) return step;
    const reason = lackReason(target, step, ctx);
    if (reason) {
      gaps.push({ step: step.step_no, need: reason });
      return step;
    }
    return { ...step, assignee: targetAssignee };
  });
  return { steps: out, gaps };
}

/** The planner's optional `gaps: [{step, need}]`. */
export function planGaps(text: string): Array<{ step?: number; need: string }> {
  try {
    const g = (extractJson(text) as { gaps?: unknown })?.gaps;
    if (!Array.isArray(g)) return [];
    return g.flatMap((x: { step?: unknown; need?: unknown }) =>
      typeof x?.need === "string" && x.need.trim() !== "" ? [{ ...(Number.isInteger(x.step) ? { step: x.step as number } : {}), need: x.need }] : [],
    );
  } catch {
    return [];
  }
}

/** The E20 cap that stopped a turn, or null (a thrown E_CAP_REACHED or a budget-stop reply). */
function capHit(r: { reply?: TurnReply; error?: unknown }): string | null {
  if (r.error) {
    const e = r.error as { code?: string; message?: string };
    return e.code === "E_CAP_REACHED" ? (e.message ?? "E_CAP_REACHED") : null;
  }
  if (r.reply?.cap) return r.reply.cap;
  if (r.reply?.stop_reason === "budget_stop") return "budget stop";
  return null;
}

async function turn(deps: PlanTurnDeps, req: TurnRequest): Promise<{ reply?: TurnReply; error?: unknown }> {
  try {
    return { reply: await deps.runTurn(req) };
  } catch (error) {
    if ((error as { code?: string })?.code === "E_CAP_REACHED") return { error };
    throw error;
  }
}

/** The plan failure for the owner: the outcome first in one short plain line, no ids or codes (R69: the same rule as PLAIN_REPLY in chat/plain_reply.ts, which the planning prompt hands the planner for its owner-facing text). */
export function plainPlanFailure(reason: string): string {
  const app = /step (\d+): app_origin (\S+) is not one of the mission's apps/.exec(reason);
  if (app) {
    return `I could not plan this mission: step ${app[1]} uses ${app[2]} which is not in the mission's apps.`;
  }
  if (reason.startsWith("cap_reached")) {
    return "I could not plan this mission: I used up my turn limit.";
  }
  if (reason.startsWith("planner_unavailable")) {
    return "I could not plan this mission: the planner is not ready, so restart Trellis.";
  }
  if (/is not an online minion/.test(reason)) {
    return "I could not plan this mission: a step needs a machine that is not online.";
  }
  if (/app_origin is required/.test(reason)) {
    return "I could not plan this mission: a step does not say which app to use.";
  }
  if (/steps must be a non-empty list/.test(reason)) {
    return "I could not plan this mission: the plan had no steps.";
  }
  // The planner's answer was not JSON: the detail ("no JSON object in the answer") is plain words, so it stays.
  const bad = /^plan_invalid:\s*(invalid JSON: [^\n]{1,60})$/.exec(reason);
  if (bad) return `I could not plan this mission: ${bad[1]}.`;
  // Anything else (a step with no instruction, a bad assignee, bad criterion refs...) would show ids or field names: say it plainly.
  return "I could not plan this mission: one of the steps was not usable.";
}

/** http(s) origins named in the text, in order, each once. */
export function addressesIn(...texts: Array<string | null | undefined>): string[] {
  const out: string[] = [];
  for (const t of texts) {
    for (const m of (t ?? "").matchAll(/https?:\/\/[^\s"'<>`]+/gi)) {
      const o = originOf(m[0].replace(/[.,;:!?)\]}]+$/, ""));
      if (o && !out.includes(o)) out.push(o);
    }
  }
  return out;
}

/** D28: the plan failed. The mission stays draft; the reason goes on the mission and into its chat. */
async function fail(deps: PlanTurnDeps, mission_id: string, reason: string): Promise<PlanOutcome> {
  const said = plainPlanFailure(reason);
  const problems: unknown[] = [];
  try {
    await deps.missions.record("mission_updated", { mission_id, plan_error: said, by: "overlord" });
  } catch (e) {
    problems.push(e);
  }
  try {
    await (deps.say ?? deps.missions.say?.bind(deps.missions))?.(mission_id, said);
  } catch (e) {
    problems.push(e);
  }
  if (problems.length) throw problems[0];
  return { state: "draft", reason, said };
}

/** Runs the planning turn (plus at most one repair turn) for a draft mission. */
export async function planMission(deps: PlanTurnDeps, mission_id: string): Promise<PlanOutcome> {
  let ctx = await missionPlan(deps, { mission_id });
  if (ctx.mission.state !== "draft") throw new Error(`mission ${mission_id} is ${ctx.mission.state}, not draft`);
  if (ctx.allowed_apps.length === 0) {
    // D28: the owner put the app address only in the text; make it the mission's app instead of failing every step.
    const addr = addressesIn(deps.missions.get({ mission_id }).mission.text, ctx.mission.objective);
    if (addr.length) {
      await deps.missions.record("mission_updated", { mission_id, apps: addr, by: "overlord" });
      ctx = await missionPlan(deps, { mission_id });
    }
  }
  let prompt = planningPrompt(ctx);
  let error = "";
  for (let attempt = 1; attempt <= 2; attempt++) {
    let r: { reply?: TurnReply; error?: unknown };
    try {
      r = await turn(deps, { mission_id, prompt, attempt, profile: PLANNER_PROFILE });
    } catch (e) {
      // D32: a planning turn that throws (planner not ready, agent gone) is told to the owner in the chat, never silent.
      return fail(deps, mission_id, `planner_unavailable: ${(e as Error)?.message ?? String(e)}`);
    }
    const cap = capHit(r);
    if (cap) return fail(deps, mission_id, `cap_reached: ${cap}`);
    const text = r.reply?.text ?? "";
    const parsed = parsePlanReply(text, ctx);
    if (parsed.ok) {
      const adjusted = applyNamedMachine(parsed.steps, ctx);
      const revision = ctx.mission.plan_revision + 1;
      await deps.missions.record("mission_planned", {
        mission_id,
        revision,
        steps: adjusted.steps,
        planned_by: deps.planned_by ?? "overlord",
        by: "overlord",
      });
      await deps.missions.transition({ mission_id, to: "planned", reason: "plan ready", by: "overlord" });
      for (const g of [...planGaps(text), ...adjusted.gaps]) {
        try {
          await deps.onPlanGap?.(mission_id, g);
        } catch {
          /* the plan itself still saves */
        }
      }
      return { state: "planned", revision, steps: adjusted.steps };
    }
    error = parsed.error;
    prompt = repairPrompt(error, text);
  }
  return fail(deps, mission_id, `plan_invalid: ${error}`);
}
