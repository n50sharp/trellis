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
import { commandHint, commandOf, type StepCommand } from "./command_step.ts";
import { appFor, missionPlan, originOf, type AppAbilities, type AppRecord, type MinionInfo, type PlanContext, type PlanToolDeps } from "./parse.ts";

/**
 * R112a: how a step is likely done: a working skill with its blanks filled from typed values, the app's direct way
 * ("direct"), or the agent working on the page ("agent"). A hint only: the runner may fall back down the same list.
 */
export type WayHint = "direct" | "agent" | { skill: string; inputs: Record<string, string> };
// D109c: a command is stored as {skill:"command:<name>", inputs}; "command:<name>" alone and {command, inputs} are read too.

export interface PlanStep {
  step_no: number;
  instruction: string;
  assignee: string;
  app_origin: string;
  app_id?: string;
  criterion_refs: number[];
  /** R112a: the step's goal in plain words (defaults to the instruction). */
  goal?: string;
  /** R112a: what the page must show when the step is done, read from page structure (defaults to the instruction). */
  done_when?: string;
  /** R112a: "once" does the step and checks done_when; "watch" repeats a check every every_s seconds for for_min minutes. */
  kind?: "once" | "watch";
  /** R112a, watch only: seconds between checks (default 30). */
  every_s?: number;
  /** R112a, watch only: how many minutes the watch runs. */
  for_min?: number;
  /** R112a: a working skill (with its inputs) if one fits, else "direct" or "agent". */
  way_hint?: WayHint;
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

/** The answer shape; the first four fields are the old plan, the rest is R112a (all optional on read). */
const PLAN_SHAPE =
  '{"steps":[{"instruction":"...","goal":"<plain words>","done_when":"<what the page must show>","kind":"once|watch","every_s":30,"for_min":10,' +
  '"way_hint":"direct|agent|{\\"skill\\":\\"<working skill>\\",\\"inputs\\":{\\"<blank>\\":\\"<value>\\"}}",' +
  '"assignee":"minion:<id>|capability:<c>","app_origin":"<allowed app>","criterion_refs":[1]}]}';

const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim().slice(0, 160);

/** D109c: how the planner uses the app's own commands; said only when an app has one. */
function commandLines(ctx: PlanContext): string[] {
  if (!(ctx.app_abilities ?? []).some((a) => a.skills.some((k) => k.command))) return [];
  return [
    'A command is the app answering by itself, with no clicking and no looking at pictures. For every step a command fits (finding, looking up, reading or following something) use it before any skill or the page: way_hint {"skill":"command:<name>","inputs":{"<input>":"<value>"}}, with <name> exactly as listed.',
    'Inputs: "@<field>" takes that field from the answer of the earlier command step (for example "@id"). "pick" chooses one record of a list answer by its answer fields, for example "on_ground=false; vertical_rate_mps>0; lowest altitude_m".',
    `For a place give BOTH its name ("<input>.place") and your best latitude, longitude and radius_km ("<input>.lat", "<input>.lon", "<input>.radius_km"; 30 km for an airport): the numbers are used only if the app cannot use the name. These numbers go in inputs only, never in instruction or done_when.`,
    "To follow or track something for a time: first a step that finds it with a command, then a watch step whose way_hint is a command that only reads about that one thing; it is read again every every_s seconds and each answer is one check.",
  ];
}

/** R112a: each app's working skills (name, inputs, goal) and feature list on its machine, or a line saying none are known. */
function abilityLines(ctx: PlanContext): string[] {
  const list = ctx.app_abilities ?? [];
  if (list.length === 0) return ["Apps' abilities: (no skills or features known for the apps; plan from the objective and the page)"];
  const out = ["Apps' abilities, per app on its machine (use a working skill when one fits; never invent a skill name):"];
  for (const a of list) {
    out.push(`  app ${a.app}${a.node_id ? ` on machine ${a.node_id}` : ""}:`);
    out.push(
      ...(a.skills.length
        ? a.skills.map((k) =>
            k.command
              ? `    command "${k.name}" (${k.command.reads_only ? "only reads" : "changes something, asks the owner first"}) inputs=[${k.command.inputs.join(", ")}]${k.command.answers ? ` answers=[${k.command.answers.join(", ")}]` : ""}: ${oneLine(k.goal)}`
              : `    working skill "${k.name}" inputs=[${k.inputs.join(", ")}] goal: ${k.goal}`,
          )
        : ["    (no working skills yet)"]),
    );
    out.push(`    features: ${a.features.length ? a.features.join("; ") : "(not listed)"}`);
  }
  return out;
}

/** R113m: the machines the owner picked, said to the planner (empty when none were picked). */
function pinLines(ctx: PlanContext): string[] {
  const picked = pinnedMinions(ctx);
  if (picked.length === 0) return [];
  const names = picked.map((n) => `minion:${n.node_id} (${n.name ?? n.node_id})`).join(", ");
  return [
    `The owner picked ${picked.length === 1 ? "this machine" : "these machines"} for the whole mission: ${names}. Give EVERY step to ${picked.length === 1 ? "it" : "one of them"} (assignee minion:<id>), even though the objective does not name ${picked.length === 1 ? "it" : "them"}. Do not use any other machine.`,
  ];
}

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
    ...pinLines(ctx),
    ...abilityLines(ctx),
    ...commandLines(ctx),
    ...(ctx.run && ctx.run > 1
      ? ["This mission ran before and is being run again. Prefer the working skills listed above: they were learned from the last run, so use one for every step it fits and keep the agent on the page for the steps no skill covers."]
      : []),
    "",
    "Work backwards from the result the objective wants: say what must be true on the page before the last step can happen, then what must be true before that, and so on back to the start. Write the steps in time order.",
    "Put the objective's place, target, duration and wanted result into the steps themselves (for example: go to the place, find the target, follow it for the duration, report the result).",
    "Every step has: goal (what it achieves, plain words) and done_when (what the page must show when the step is done, something you can read from the page's structure such as a name, a switch saying ON, a selected item or a text, never how it looks).",
    // D109a: an invented exact number (a coordinate) can never be confirmed on a page, so a step that was done pauses the mission
    "done_when names what the page SHOWS when done (a place name, a panel title, a switch ON). Never put coordinates, ids or values you made up or invented into instruction, goal or done_when: name the place or the thing instead. Use numbers only when the owner gave them.",
    'kind is "once" for a step that is done and then checked, or "watch" for a step that repeats a check: a watch has every_s (seconds between checks, 30 unless the owner said otherwise) and for_min (how many minutes it runs, from the objective).',
    'way_hint says how the step is likely done: a command listed above ("command:<name>"), else a working skill listed above with its inputs filled from the objective ({"skill":"<name>","inputs":{"<blank>":"<value>"}}), else "agent" (the agent works it out on the page). Never name an app that is not listed under Allowed apps, and never name a skill that is not listed above.',
    "",
    "Answer with JSON only, no prose:",
    PLAN_SHAPE,
    "A desktop app (an app in the list above that is a desktop app, not a web address) goes only to a machine whose capabilities include desktop; a web app step may use the tab the owner attached on that machine, which the machine decides when it runs.",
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
    PLAN_SHAPE,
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

const WATCH_EVERY_S = 30;

/** A non-empty text field, undefined when absent, null when present but not text. */
function textField(v: unknown): string | undefined | null {
  if (v === undefined || v === null) return undefined;
  return typeof v === "string" && v.trim() !== "" ? v : null;
}

/**
 * R112a: the goal, done_when, kind, every_s, for_min and way_hint of one step. An old step without them reads as kind "once"
 * with goal and done_when taken from the instruction. Returns the fields, or the refusal text for the repair turn.
 */
function parseStepExtras(s: Record<string, unknown>, n: number, ctx: PlanContext, app_origin: string): Partial<PlanStep> | string {
  const goal = textField(s.goal);
  if (goal === null) return `step ${n}: goal must be text`;
  const done = textField(s.done_when);
  if (done === null) return `step ${n}: done_when must be text`;
  const instruction = s.instruction as string;
  const out: Partial<PlanStep> = { goal: goal ?? instruction, done_when: done ?? instruction };
  if (s.kind !== undefined && s.kind !== "once" && s.kind !== "watch") return `step ${n}: kind must be once or watch`;
  out.kind = s.kind === "watch" ? "watch" : "once";
  if (out.kind === "watch") {
    const every = s.every_s ?? WATCH_EVERY_S;
    if (typeof every !== "number" || !Number.isInteger(every) || every <= 0) return `step ${n}: every_s must be a positive whole number`;
    if (s.for_min === undefined || s.for_min === null) return `step ${n}: a watch step needs for_min (how many minutes to watch)`;
    if (typeof s.for_min !== "number" || !Number.isFinite(s.for_min) || s.for_min <= 0) return `step ${n}: for_min must be a positive number`;
    out.every_s = every;
    out.for_min = s.for_min;
  }
  const hint = s.way_hint;
  const known = (ctx.app_abilities ?? []).filter((a) => a.app === app_origin || appFor([app_origin], a.app) !== undefined);
  const command = commandStep(hint, known.flatMap((a) => a.skills), known.length > 0, out.kind === "watch");
  if (typeof command === "string") return `step ${n}: ${command}`;
  if (command) out.way_hint = commandHint(command);
  else if (hint !== undefined && hint !== null) {
    if (hint === "direct" || hint === "agent") out.way_hint = hint;
    else if (hint && typeof hint === "object" && typeof (hint as { skill?: unknown }).skill === "string" && (hint as { skill: string }).skill.trim() !== "") {
      const h = hint as { skill: string; inputs?: unknown };
      const inputs = h.inputs ?? {};
      if (typeof inputs !== "object" || Array.isArray(inputs) || !Object.values(inputs as object).every((x) => typeof x === "string")) {
        return `step ${n}: way_hint inputs must be text values`;
      }
      // Check the skill name against the app's listed working skills, when any are listed for it (nothing to check against otherwise).
      if (known.length > 0 && !known.some((a) => a.skills.some((k) => k.name === h.skill))) {
        return `step ${n}: way_hint skill "${h.skill}" is not a working skill of this app`;
      }
      out.way_hint = { skill: h.skill, inputs: { ...(inputs as Record<string, string>) } };
    } else return `step ${n}: way_hint must be direct, agent or a skill with its inputs`;
  }
  return out;
}

/**
 * D109c: the command a step's hint means, with the listed skill name: written as a command, or as a skill or tool name that is one.
 * undefined: not a command. A string: why the plan is refused.
 */
function commandStep(hint: unknown, skills: AppAbilities["skills"], listed: boolean, watch: boolean): StepCommand | undefined | string {
  const asked = commandOf(hint);
  const h = hint && typeof hint === "object" ? (hint as { skill?: unknown; inputs?: unknown }) : undefined;
  const plain = !asked && typeof h?.skill === "string" ? h.skill : undefined;
  const name = asked?.name ?? plain;
  if (name === undefined) return undefined;
  const found = skills.find((k) => k.command && k.name === name) ?? skills.find((k) => k.command?.tool === name);
  // nothing listed for the app: there is nothing to check a command against, so it is taken as written
  if (!found) return asked ? (listed ? `way_hint command "${name}" is not a command of this app` : asked) : undefined;
  if (watch && !found.command!.reads_only) return `a watch only repeats a command that reads, and "${found.name}" changes something`;
  return { name: found.name, inputs: asked?.inputs ?? commandOf({ command: found.name, inputs: h?.inputs })!.inputs };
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
    const noDesktop = desktopRefusal(app, s.assignee, ctx);
    if (noDesktop) return { ok: false, error: `step ${n}: ${noDesktop}` };
    const refs = Array.isArray(s.criterion_refs) ? s.criterion_refs : [];
    if (!refs.every((r) => Number.isInteger(r))) return { ok: false, error: `step ${n}: criterion_refs must be integers` };
    const step: PlanStep = { step_no: n, instruction: s.instruction, assignee: s.assignee, app_origin: s.app_origin, criterion_refs: refs as number[] };
    const extra = parseStepExtras(s, n, ctx, s.app_origin);
    if (typeof extra === "string") return { ok: false, error: extra };
    Object.assign(step, extra);
    if (typeof app === "object") step.app_id = app.app_id;
    steps.push(step);
  }
  return { ok: true, steps };
}

/** R113l: the marker that makes a desktop refusal readable as the owner's one plain line (plainPlanFailure). */
const NO_DESKTOP = "no desktop: ";

/**
 * R113l: a step on a desktop app is checked at plan time (never first at run time): the machine it goes to must support desktop apps
 * (its capabilities say "desktop"; a machine that lists none is unknown and is let through, as lackReason does). The sentence is plain
 * words: the owner reads it as the reason the plan was refused; the planner reads the rest after " | ".
 */
export function desktopRefusal(app: AppRecord | undefined, assignee: string, ctx: PlanContext): string | null {
  if (!app || typeof app !== "object" || app.source !== "desktop") return null;
  const what = app.name ?? app.app_id;
  const supports = (m: MinionInfo): boolean => m.capabilities.length === 0 || m.capabilities.includes("desktop");
  if (assignee.startsWith("minion:")) {
    const m = ctx.minions.find((x) => `minion:${x.node_id}` === assignee);
    if (!m || supports(m)) return null;
    const who = m.name ?? m.node_id;
    const other = ctx.minions.filter(supports).map((x) => x.name ?? x.node_id);
    return `${NO_DESKTOP}${who} cannot run desktop apps, so it cannot open ${what}. | Give this step to a machine with the desktop capability${other.length ? ` (${other.join(", ")})` : ""}.`;
  }
  // a capability: step no machine can do yet stays a planned step: the capability gap asks the owner in Agent Chat (T148), as before
  return null;
}

/** True when `want` (a machine name or node id, any letter case) is this minion. */
function isMachine(n: MinionInfo, want: string): boolean {
  const w = want.trim().toLowerCase();
  return w !== "" && (n.node_id.toLowerCase() === w || (n.name ?? "").toLowerCase() === w);
}

/** R113m: the online machines among the ones the owner picked for the mission, in the order the owner picked them. */
export function pinnedMinions(ctx: PlanContext): MinionInfo[] {
  const out: MinionInfo[] = [];
  for (const want of ctx.mission.machines ?? []) {
    const n = ctx.minions.find((m) => isMachine(m, want));
    if (n && !out.includes(n)) out.push(n);
  }
  return out;
}

/** R113m: the machines the owner picked that are not online now (as the owner wrote them). */
export function pinnedOffline(ctx: PlanContext): string[] {
  return (ctx.mission.machines ?? []).filter((want) => want.trim() !== "" && !ctx.minions.some((m) => isMachine(m, want)));
}

/**
 * R113m: the owner picked the machine(s) in the mission's setup (or named them through the API). Every step goes there, whatever the
 * planner chose and whether or not the objective names them: a step on a picked machine stays; any other goes to the first picked
 * machine that can do it. A step none of them can do stays where it was and records a plan gap (the owner is asked in Agent Chat).
 */
export function applyPinnedMachines(
  steps: PlanStep[],
  ctx: PlanContext,
): { steps: PlanStep[]; gaps: Array<{ step?: number; need: string }> } {
  const picked = pinnedMinions(ctx);
  if (picked.length === 0) return { steps, gaps: [] };
  const gaps: Array<{ step?: number; need: string }> = [];
  const out = steps.map((step) => {
    if (picked.some((n) => step.assignee === `minion:${n.node_id}`)) {
      // on a picked machine already: it must still be able to do the step
      const own = picked.find((n) => step.assignee === `minion:${n.node_id}`)!;
      if (!lackReason(own, step, ctx)) return step;
    }
    let reason: string | null = null;
    for (const target of picked) {
      reason = lackReason(target, step, ctx);
      if (!reason) return { ...step, assignee: `minion:${target.node_id}` };
    }
    gaps.push({ step: step.step_no, need: reason ?? "no machine you picked can do this step" });
    return step;
  });
  return { steps: out, gaps };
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
  // R113m: the machines the owner picked win over a name in the text
  if (pinnedMinions(ctx).length > 0) return applyPinnedMachines(steps, ctx);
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
    return "I could not plan this mission: the planner is not ready, so restart Kheira.";
  }
  const nd = new RegExp(`step (\\d+): ${NO_DESKTOP}([^|]+?)\\s*(?:\\||$)`).exec(reason);
  if (nd) return `I could not plan this mission: step ${nd[1]}: ${nd[2]}`;
  const off = /^pinned_offline: (.+)$/.exec(reason);
  if (off) {
    const names = off[1]!.split(", ");
    return `I could not plan this mission: ${names.join(" and ")} ${names.length === 1 ? "is" : "are"} not online, and you picked ${names.length === 1 ? "it" : "them"} for this mission.`;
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
  // R113m: a machine the owner picked that is not there: say so now, never plan the mission onto another machine
  if ((ctx.mission.machines?.length ?? 0) > 0 && pinnedMinions(ctx).length === 0) {
    return fail(deps, mission_id, `pinned_offline: ${pinnedOffline(ctx).join(", ")}`);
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
