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
}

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
    "You may call the mission.plan tool to re-read the mission and the online minions.",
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
  ];
  return lines.join("\n");
}

export function repairPrompt(error: string, previous: string): string {
  return [
    `Your plan was refused: ${error}`,
    "Answer again with the corrected JSON plan only, in the same format:",
    '{"steps":[{"instruction":"...","assignee":"minion:<id>|capability:<c>","app_origin":"<allowed app>","criterion_refs":[1]}]}',
    "",
    "Your previous answer was:",
    previous.slice(0, 4000),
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
    if (typeof s.assignee !== "string" || !/^(minion|capability):.+$/.test(s.assignee)) {
      return { ok: false, error: `step ${n}: assignee must be minion:<id> or capability:<c>` };
    }
    if (s.assignee.startsWith("minion:") && !ctx.minions.some((m) => `minion:${m.node_id}` === s.assignee)) {
      return { ok: false, error: `step ${n}: ${s.assignee} is not an online minion with the work scope: no minion with the work scope can do this step` };
    }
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

/** The plan failure in plain words for the owner (no codes). */
export function plainPlanFailure(reason: string): string {
  const app = /step (\d+): app_origin (\S+) is not one of the mission's apps/.exec(reason);
  if (app) {
    return `I could not plan this mission: step ${app[1]} uses ${app[2]} which is not in the mission's apps. Add it under Systems / Applications, or ask me to add it.`;
  }
  if (reason.startsWith("cap_reached")) {
    return "I could not plan this mission: I used up my turn limit while planning. Try again, or make the objective smaller.";
  }
  const why = reason.replace(/^plan_invalid:\s*/, "").replace(/^step (\d+): /, "step $1: ");
  return `I could not plan this mission: ${why}. Check the objective and apps, then save to try again.`;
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
    await deps.missions.say?.(mission_id, said);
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
    const r = await turn(deps, { mission_id, prompt, attempt });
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
