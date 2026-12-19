// The overlord planning turn (specs/009-missions/spec.md design decisions 4 and 10, scenario 1;
// plan.md). One overlord agent turn gets a fixed planning prompt (objective, criteria, constraints, the
// allowed apps, the online minions) and answers with a JSON plan:
//   {"steps":[{"instruction","assignee":"minion:<id>|capability:<c>","app_origin","criterion_refs":[]}]}
// An invalid reply (bad JSON, no steps, an app_origin outside the mission's apps) gets exactly one repair turn.
// Then the plan has failed: the mission STAYS draft (draft -> blocked is not a legal move), and the reason is
// said in plain words in the mission's chat and kept on the mission (plan_error) so the mission view shows it.
// The per-task caps apply to the turn: a cap hit (E_CAP_REACHED / budget stop) is a failure too, never a silent retry.
// A mission with no apps whose text holds an http(s) address gets that address as its app before planning.
// A valid plan is recorded as `mission_planned` (revision + 1) and the mission moves draft -> planned.
// v1.3.0 mission cards (docs/v1.3.0/mission-cards-design.md 2.1, 2.2, 8.3; item MC3): a mission whose plan_style is "cards" gets
// the cards prompt (cards_prompt.ts) and its answer is read by parseCardsReply, with the same ONE repair turn; steps is unchanged.

import { PLAIN_REPLY } from "../chat/plain_reply.ts";
import type { MissionCard } from "../card/types.ts";
import type { Mode } from "../trust/modes.ts";
import type { PlanStyle } from "../store/store.ts";
import { CARDS_SHAPE, cardsPromptLines, parseCardsReply, type CardsContext } from "./cards_prompt.ts";
import { jsonObjects } from "../assist/partial_json.ts";
import { asCleanupStep, isCleanupStep } from "./cleanup.ts";
import { applyOwnerChanges, ownerChangeLines } from "./owner_change.ts";
import { ownerStyleHints, ownerStyleLines, ownerStyleSteps } from "./owner_style.ts";
import { appOpenStep, chatOnlyStep } from "../runner/steps.ts";
import { COMMAND_PREFIX, commandHint, commandOf, hintValue, objectText, readsEarlierAnswer, type StepCommand } from "./command_step.ts";
import { appFor, missionPlan, originOf, type AppAbilities, type AppRecord, type AppSkill, type MinionInfo, type PlanContext, type PlanToolDeps } from "./parse.ts";
import { asksFor, clip, lessonText, sameGoal, sameOrigin, trustedWorked, wayHintOf, wayKey, wayOfStep, wayText, type PlanLesson, type PlanWay, type WayLesson } from "../learn/plan_journal_words.ts";

/**
 * How a step is likely done: a working skill with its blanks filled from typed values, the app's direct way
 * ("direct"), or the agent working on the page ("agent"). A hint only: the runner may fall back down the same list.
 */
export type WayHint = "direct" | "agent" | { skill: string; inputs: Record<string, string> };
// A command is stored as {skill:"command:<name>", inputs}; "command:<name>" alone and {command, inputs} are read too.

export interface PlanStep {
  step_no: number;
  instruction: string;
  assignee: string;
  app_origin: string;
  app_id?: string;
  criterion_refs: number[];
  /** The step's goal in plain words (defaults to the instruction). */
  goal?: string;
  /** What the page must show when the step is done, read from page structure (defaults to the instruction). */
  done_when?: string;
  /** "once" does the step and checks done_when; "watch" repeats a check every every_s seconds for for_min minutes. */
  kind?: "once" | "watch";
  /** Watch only: seconds between checks (default 30). */
  every_s?: number;
  /** Watch only: how many minutes the watch runs. */
  for_min?: number;
  /** A working skill (with its inputs) if one fits, else "direct" or "agent". */
  way_hint?: WayHint;
  /** A cards plan only: the mission card this row is (step_no = card_no, instruction = its title). */
  card?: MissionCard;
  /** A cards plan only: the earlier card numbers this card waits for. */
  after?: number[];
}

export interface TurnRequest {
  mission_id: string;
  prompt: string;
  /** 1 for the planning turn, 2 for the repair turn. */
  attempt: number;
  /** The agent profile that runs the turn. Planning always asks for PLANNER_PROFILE (no terminal, files or code tools). */
  profile?: string;
  /** The agent runtime session (default: what follows "assist:" in mission_id). */
  session_id?: string;
  /** The owner's own words, for memory recall (chat.send recall_text). */
  recall_text?: string;
  /** Sees every event of this turn, in order (the chat helper shows its reply while it is written). */
  onEvent?: (ev: { type?: string; data?: Record<string, unknown> }) => void;
  /** Gets the turn's timing once it ends (logged with the chat's "assist timing" line). */
  onTiming?: (timing: TurnTimingReport) => void;
}

/** One turn's timing from the turn runner and the agent runtime. */
export interface TurnTimingReport {
  agent_list_ms?: number;
  first_event_ms?: number;
  session_ms?: number;
  pre_ms?: number;
  recall_ms?: number;
  model_ms?: number[];
  tools_ms?: number;
  ledger_ms?: number;
  agent_total_ms?: number;
}

/** The planning turn runs on this profile: it answers from the prompt and never calls tools. */
export const PLANNER_PROFILE = "overlord-plan";

/** The final answer of one agent turn (agent-runtime), the parts read here. */
export interface TurnReply {
  text: string;
  stop_reason?: string;
  /** Set when a cap stopped the turn (e.g. "tool_calls cap (20) reached"). */
  cap?: string;
}

/** Starts one overlord agent turn (model and tools incl. mission.plan) and resolves with its answer. */
export type RunTurnFn = (req: TurnRequest) => Promise<TurnReply>;

export interface PlanTurnDeps extends PlanToolDeps {
  runTurn: RunTurnFn;
  /** Agent id of the overlord planning turn, recorded as planned_by. */
  planned_by?: string;
  /** A plan step no minion can do (the gap handler's onPlanGap). */
  /** Posts a line into the mission's chat history (shared by all screens); falls back to missions.say. */
  say?: (mission_id: string, text: string) => Promise<unknown>;
  onPlanGap?: (mission_id: string, gap: { step?: number; need: string }) => unknown;
  /** Where a failed plan's reason is logged (default: one JSON line on stderr, the aux log). */
  log?: (entry: Record<string, unknown>) => void;
}

export type PlanOutcome =
  | { state: "planned"; revision: number; steps: PlanStep[] }
  /** The plan failed; the mission is still draft. `reason` is the technical cause, `said` the plain line the owner got. */
  | { state: "draft"; reason: string; said: string };

/**
 * The answer shape; the first four fields are the old plan, the rest is optional on read. way_hint is shown as a JSON
 * object, never inside quotes: shown quoted, the planner wrote every skill as a string and the plan was refused.
 * a SHORT plan: one plain line per step; goal is no longer asked for (an old answer with one is still read), done_when is optional
 * and short, kind/every_s/for_min only matter for a watch.
 */
const PLAN_SHAPE =
  '{"steps":[{"instruction":"<one plain line: what to achieve>","assignee":"minion:<id>|capability:<c>","app_origin":"<allowed app>","criterion_refs":[1],' +
  '"done_when":"<optional: one loose sentence the agent can judge>","kind":"once|watch","every_s":30,"for_min":10,' +
  '"way_hint":{"skill":"<optional: a listed skill that may help>","inputs":{"<blank>":"<value>"}}}]}';

/** How way_hint is written, said right under the answer shape. */
const WAY_HINT_FORM =
  'way_hint is optional. When you give one it is a JSON object {"skill":...,"inputs":{...}} written as an object, never as a quoted string, naming a skill that is listed; leave it out when you are not sure (the agent decides).';

const goalLine = (s: string): string => s.replace(/\s+/g, " ").trim().slice(0, 300);

/** How the planner uses the app's own commands; said only when an app has one. */
function commandLines(ctx: PlanContext): string[] {
  if (!(ctx.app_abilities ?? []).some((a) => a.skills.some((k) => k.command))) return [];
  return [
    'A command is the app answering by itself, with no clicking and no looking at pictures. A step that finds, looks up, reads or follows something may name a command as its optional way_hint ({"skill":"command:<name>","inputs":{"<input>":"<value>"}}, <name> exactly as listed); the agent decides whether to use it.',
    'Inputs: "@<field>" takes that field from the answer of the earlier command step (for example "@id"). "pick" chooses one record of a list answer by its answer fields, for example "on_ground=false; vertical_rate_mps>0; lowest altitude_m"; give a pick only for what the owner asked for ("any" means any one: no pick; "leaving", "departing" or "taking off" IS asked for: "on_ground=false; speed_mps>0").',
    `For a place give BOTH its name ("<input>.place") and your best latitude, longitude and radius_km ("<input>.lat", "<input>.lon", "<input>.radius_km"; 30 km for an airport): the numbers are used only if the app cannot use the name. These numbers go in inputs only, never in instruction or done_when.`,
    // A data command never is the way to select or show; it reads about the thing already chosen on the screen
    "To follow or track something for a time: it is chosen and selected on the app's screen first (the owner sees it), then a watch step; that watch's way_hint may be a command that only reads about that one thing (its track); it is read again every every_s seconds and each answer is one check.",
    "The machine posts every command's answer in the chat by itself, and when the owner watches the app a command's answer that links to a view of the app is opened there. So a command step never also says \"post the result in the chat\".",
  ];
}

/** How a skill works, in the planner's words. */
function wayWords(k: AppSkill): string {
  if (k.command) return k.command.reads_only ? "app command, only reads" : "app command, changes something, asks the owner first";
  if (k.way === "address") return "moves the app's view by its address";
  if (k.way === "clicks") return "clicks on the app's page";
  return "learned skill";
}

/**
 * How a skill declares one input, as far as the planner's card says: an object with fields (the command's dotted inputs, else an example
 * that is a JSON object), a number (its example is one), or nothing (text: anything fits).
 */
type InputShape = { kind: "object"; fields: string[] } | { kind: "number" };
function inputShape(k: AppSkill, name: string): InputShape | undefined {
  const dotted = (k.command?.inputs ?? []).filter((n) => n.startsWith(`${name}.`)).map((n) => n.slice(name.length + 1));
  if (dotted.length > 0) return { kind: "object", fields: dotted };
  const ex = k.examples?.[name]?.trim() ?? "";
  if (ex.startsWith("{")) {
    // an example cut at 60 characters no longer parses: its keys are still readable
    const fields = [...ex.matchAll(/"([^"]+)"\s*:/g)].map((m) => m[1]!);
    return fields.length > 0 ? { kind: "object", fields } : undefined;
  }
  // a number only where the app's tool took a number as the learned argument (command.numbers): a digits-only example says nothing, it is
  // what the owner typed or what the exploring sent ("321" for the flight SQ321 is text)
  return k.command?.numbers?.includes(name) && !IDENTITY_INPUT.test(name) ? { kind: "number" } : undefined;
}

/** The input names a skill declares (a command's dotted inputs as their first part). */
function declaredInputs(k: AppSkill): string[] {
  return [...new Set([...k.inputs, ...(k.command?.inputs ?? []).map((n) => n.split(".")[0]!)])];
}

/** A skill's inputs with their example values; an object input with its fields, a number input as a number. */
function inputWords(k: AppSkill): string {
  if (!k.command) return k.inputs.map((n) => (k.examples?.[n] ? `${n} (e.g. "${k.examples[n]}")` : n)).join(", ");
  const tops = [...new Set(k.command.inputs.map((n) => n.split(".")[0]!))];
  return tops
    .map((n) => {
      const shape = inputShape(k, n);
      if (shape?.kind === "object") {
        const all = shape.fields.map((f) => `${n}.${f}`).join(", ");
        return `${n} as {${shape.fields.join(", ")}} (give ${all}, or ${n} as one JSON object, never a plain name)`;
      }
      const ex = k.examples?.[n];
      return ex ? `${n} (${shape?.kind === "number" ? "a number, " : ""}e.g. "${ex}")` : n;
    })
    .join(", ");
}

/**
 * Why an input the step gives cannot fit what the skill declares, in the planner's words; undefined when all fit. An object input
 * must be given as a JSON object (written as text, also escaped twice) or by its dotted fields ("area.lat"), never as a plain name; a number
 * input as a number or an "@field" of an earlier answer. A blank is left to the missing-inputs check.
 */
function inputMisfit(n: number, k: AppSkill, inputs: Record<string, string>): string | undefined {
  for (const name of declaredInputs(k)) {
    const value = inputs[name];
    if (value === undefined || BLANK_VALUE.test(value) || value.startsWith("@")) continue;
    const shape = inputShape(k, name);
    if (!shape) continue;
    if (shape.kind === "object") {
      const isObject = objectText(value) !== undefined;
      if (!isObject) return `step ${n} gives ${name} "${value.slice(0, 40)}" but the skill "${k.name}" needs ${name} as {${shape.fields.join(", ")}}`;
    } else if (value.trim() === "" || !Number.isFinite(Number(value))) {
      return `step ${n} gives ${name} "${value.slice(0, 40)}" but the skill "${k.name}" needs ${name} as a number`;
    }
  }
  return undefined;
}

/** How the planner picks skills (said only when an app has skills listed); the plan is also checked in code (planQuality). */
function skillRuleLines(ctx: PlanContext): string[] {
  if (!(ctx.app_abilities ?? []).some((a) => a.skills.length > 0)) return [];
  return [
    "Use skills if available: the machine's agent sees the app's skill list when it works a step, and decides itself which skill to use and how.",
    "  - A step is a guideline of what to achieve, not an order of how: do NOT choose the way, the app command or its inputs for the agent.",
    '  - way_hint is optional: give it only when one listed skill clearly is the way (its exact listed name, inputs from the objective); never invent a skill name. Otherwise leave it out.',
  ];
}

/**
 * The plan is a
 * SHORT list of plain action steps. Always said, with or without skills.
 */
function planStyleLines(): string[] {
  return [
    "Plan style: write a SHORT plan the agents carry out, usually 3 to 6 steps, one plain line each, in the owner's own way of saying it.",
    '  - Example: "Open <app> and wait for the loading to complete" / "Zoom to <place>" / "Type <words> and submit" / "Select any <thing> and track it for <duration>".',
    "  - Merge small actions that belong together into ONE step: open the app and wait for it to load; type something and submit it; zoom or put a place in view. Never split typing and submitting into two steps.",
    '  - Say a tracking or following step as a watch ("kind":"watch") and say how long in the step words and in for_min (from the objective, every_s 30 unless the owner said otherwise).',
    "  - Each step is a general guideline of what to achieve in plain words, never a prescription of how: no clicks, no exact page words, no machine or skill notes inside the instruction.",
    "  - done_when is optional: at most one loose sentence the agent can judge for itself (\"the map shows the Changi area\", \"live flights are visible\"), never exact words the page must print.",
  ];
}

/** The mission asks to see the work in the app the owner attached (or to be shown the steps). Words only from the mission. */
const WATCHED = /\battach(?:ed)?\b|\bshow (?:me |us )?(?:every|each|all)?\s*(?:the )?steps?\b|\bon (?:my|our|the owner'?s?) screen\b|\bwatch (?:it|me|along)\b|\bsee (?:it|what)\b/i;

/** True when the owner watches the app while the mission runs (ctx.watched, or the mission's words say so). */
export function watchedMission(ctx: PlanContext): boolean {
  if (ctx.watched !== undefined) return ctx.watched;
  const m = ctx.mission;
  return [m.objective, ...(m.sub_objectives ?? []), ...m.constraints, ...(m.roles ?? []).map((r) => r.does)].some((t) => WATCHED.test(t ?? ""));
}

/** The owner watches the app: the plan also shows the work there (place in view, the layer that shows the things on, the target selected). */
function watchedLines(ctx: PlanContext): string[] {
  if (!watchedMission(ctx)) return [];
  return [
    "The owner watches the app on their own screen while this runs (it is attached in their browser, or they asked to see the steps). Commands answer without changing what the app shows, so the plan ALSO changes what the app shows, inside its short steps: the objective's place in view in the app; the app's layer or view that shows the things the objective is about; once the target is chosen, it selected or followed on the app's screen. The agent chooses how (a listed skill that does it, else the page itself).",
  ];
}

/** Each app's working skills (name, inputs, goal) and feature list on its machine, or a line saying none are known. */
function abilityLines(ctx: PlanContext): string[] {
  const list = ctx.app_abilities ?? [];
  if (list.length === 0) return ["Apps' abilities: (no skills or features known for the apps; plan from the objective and the page)"];
  const out = ["Apps' abilities, per app on its machine: only skills whose test run passed on that machine (each: what it does, how it works, its inputs with an example, what a command answers; never invent a skill name):"];
  for (const a of list) {
    const who = a.node_id ? ctx.minions.find((m) => m.node_id === a.node_id)?.name : undefined;
    out.push(`  app ${a.app}${a.node_id ? ` on machine ${a.node_id}${who ? ` (${who})` : ""}` : ""}:`);
    // The whole goal (to 300 characters), never cut to a fragment: it is how the planner tells two skills apart
    out.push(
      ...(a.skills.length
        ? a.skills.map((k) =>
            k.command
              ? `    command "${k.name}" [${wayWords(k)}] inputs=[${inputWords(k)}]${k.command.answers ? ` answers=[${k.command.answers.join(", ")}]` : ""}: ${goalLine(k.goal)}`
              : `    skill "${k.name}" [${wayWords(k)}] inputs=[${inputWords(k)}]: ${goalLine(k.goal)}`,
          )
        : ["    (no skills yet)"]),
    );
    out.push(`    features: ${a.features.length ? a.features.join("; ") : "(not listed)"}`);
  }
  return out;
}

/** At most this many lessons per app go into the planning prompt (the journal ranks them, best first). */
const LESSONS_SHOWN = 12;

/**
 * The planner's own
 * lessons from earlier missions of these apps (learn/plan_journal.ts): ways that worked and failed for a goal, the words an app does not
 * show and how it shows a step done instead, a first-run screen to clear first. Empty when nothing was learned yet.
 */
function lessonLines(ctx: PlanContext): string[] {
  const all = (ctx.planner_lessons ?? []).filter((a) => a.lessons.length > 0);
  if (all.length === 0) return [];
  const name = (a: (typeof all)[number]): string => `  app ${a.app_name ? `${a.app_name} (${a.app})` : a.app}:`;
  const out: string[] = [];
  // What the owner said about an app (their plan changes and Agent Chat instructions, kept as lessons) comes first and wins
  const told = all.filter((a) => a.lessons.some((l) => l.kind === "owner"));
  if (told.length > 0) {
    out.push("What the owner told you about these apps in earlier plans and chats (their own words; follow them, they win over every learned lesson below):");
    for (const a of told) out.push(name(a), ...a.lessons.filter((l) => l.kind === "owner").slice(0, LESSONS_SHOWN).map((l) => `    - ${lessonText(l)}`));
  }
  const list = all.map((a) => ({ ...a, lessons: a.lessons.filter((l) => l.kind !== "owner") })).filter((a) => a.lessons.length > 0);
  if (list.length === 0) return out;
  out.push("What earlier missions taught you about these apps (your own planner lessons from how their steps went; guidance only):");
  for (const a of list) {
    out.push(name(a));
    // A way is given as a way_hint to copy only when its worked count is trusted (a place step a skill confirmed before the strict check is not)
    out.push(...a.lessons.slice(0, LESSONS_SHOWN).map((l) => `    - ${lessonText(l)}${l.kind === "way" && trustedWorked(l) > 0 ? ` [way_hint ${wayHintOf(l.way)}]` : ""}`));
  }
  out.push(
    "  For a step with the same goal, a way that worked may be given as way_hint (its inputs set to this mission's values); do not give a way that failed. Never word a done_when with words a lesson says the app does not show.",
  );
  return out;
}

/** The planner's lessons about the app a step uses. */
function lessonsOf(ctx: PlanContext, app: string): PlanLesson[] {
  return (ctx.planner_lessons ?? []).filter((a) => sameOrigin(a.app, app)).flatMap((a) => a.lessons);
}

/** The machines the owner picked, said to the planner (empty when none were picked). */
function pinLines(ctx: PlanContext): string[] {
  const picked = pinnedMinions(ctx);
  if (picked.length === 0) return [];
  const names = picked.map((n) => `minion:${n.node_id} (${n.name ?? n.node_id})`).join(", ");
  return [
    `The owner picked ${picked.length === 1 ? "this machine" : "these machines"} for the whole mission: ${names}. Give EVERY step to ${picked.length === 1 ? "it" : "one of them"} (assignee minion:<id>), even though the objective does not name ${picked.length === 1 ? "it" : "them"}. Do not use any other machine.`,
  ];
}

/** The other names a machine answers to (its short name, its host name), so the planner links "effibit01" to trellis-m-effibit01. */
function alsoCalled(n: MinionInfo): string {
  const own = new Set([n.node_id.toLowerCase(), (n.name ?? "").toLowerCase()]);
  const other = machineNames(n).filter((x) => !own.has(x));
  return other.length ? ` also called ${other.join(", ")}` : "";
}

/** The mission, its apps, the online machines and the apps' abilities: the same block in the steps and the cards prompt. */
function missionBlockLines(ctx: PlanContext, answerOnly = false): string[] {
  const m = ctx.mission;
  return [
    // The owner's changes come first: above the objective, the skills, the lessons and any earlier plan
    // the owner's Agent Chat words for this mission are said in the same top block
    ...ownerChangeLines(ctx.owner_changes, ctx.owner_notes),
    ...(ctx.owner_changes?.length || ctx.owner_notes?.length ? [""] : []),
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
            // A mission with no app never sees the apps open on a machine: that address was the only one in the prompt of M-A4-r1 (k62f)
            `  minion:${n.node_id}${n.name ? ` name=${n.name}` : ""} capabilities=[${n.capabilities.join(", ")}]${answerOnly ? "" : ` pane_apps=[${n.pane_apps.join(", ")}]`}${alsoCalled(n)}`,
        )
      : ["  (none online; assign by capability:<c>)"]),
    ...pinLines(ctx),
    ...(answerOnly ? [] : abilityLines(ctx)),
  ];
}

/** How an answer step is confirmed: the runner reads a step like this as chat-only (runner/steps.ts chatOnlyStep), by the agent's own reply. */
const ANSWER_DONE = "the answer is posted in the chat";
const ANSWER_SHAPE = `{"steps":[{"instruction":"<the objective as the owner wrote it>","assignee":"minion:<id>|capability:<c>","done_when":"${ANSWER_DONE}","kind":"once"}]}`;

/** The planning prompt of a mission that names no app (k62f): no app, no machine's open tabs, ONE step that answers in the chat. */
export function answerPlanningPrompt(ctx: PlanContext): string {
  return [
    "You are the overlord planner. This mission names no app: the owner wants it answered in words, in the chat.",
    "Everything you need is in this message. Do not call any tool.",
    "",
    ...missionBlockLines(ctx, true),
    "",
    "Plan exactly ONE step, and that step answers the objective in the chat. Write its instruction as the objective, in the owner's own words.",
    "Do not open, name or use any app, web address or page, and give no app_origin.",
    "",
    "Answer with JSON only, no prose:",
    ANSWER_SHAPE,
    "If the objective names an online machine (by name), assign the step to that machine (minion:<id>).",
  ].join("\n");
}

export function planningPrompt(ctx: PlanContext): string {
  const lines = [
    "You are the overlord planner. Plan this mission into steps, each one task for one minion.",
    "Everything you need is in this message. Do not call any tool.",
    "",
    ...missionBlockLines(ctx),
    ...planStyleLines(),
    ...ownerStyleLines(),
    ...commandLines(ctx),
    ...skillRuleLines(ctx),
    ...lessonLines(ctx),
    ...watchedLines(ctx),
    ...(ctx.run && ctx.run > 1
      ? ["This mission ran before and is being run again. The working skills listed above were learned from the last run; the agent will use them where they fit. Keep the steps short guidelines as before."]
      : []),
    "",
    "Work backwards from the result the objective wants (what must be true before the last step, then before that) and write the steps in time order.",
    "Put the objective's place, target, duration and wanted result into the steps themselves (for example: go to the place, find the target, follow it for the duration, report the result).",
    "done_when, when you give it, is one loose sentence about what the owner would see when the step is done; the agent judges it itself. Never exact page words.",
    // An invented exact number (a coordinate) can never be confirmed on a page, so a step that was done pauses the mission
    "done_when names what the page SHOWS when done (a place name, a panel title, a switch ON). Never put coordinates, ids or values you made up or invented into instruction, goal or done_when: name the place or the thing instead. Use numbers only when the owner gave them.",
    'kind is "once" for a step that is done and then checked, or "watch" for a step that repeats a check: a watch has every_s (seconds between checks, 30 unless the owner said otherwise) and for_min (how many minutes it runs, from the objective).',
    'way_hint (optional) is a hint of how the step may be done: a command listed above ("command:<name>") or a working skill listed above with its inputs filled from the objective ({"skill":"<name>","inputs":{"<blank>":"<value>"}}); the agent may use another way. Never name an app that is not listed under Allowed apps, and never name a skill that is not listed above.',
    "",
    "Answer with JSON only, no prose:",
    PLAN_SHAPE,
    WAY_HINT_FORM,
    "A desktop app (an app in the list above that is a desktop app, not a web address) goes only to a machine whose capabilities include desktop; a web app step may use the tab the owner attached on that machine, which the machine decides when it runs.",
    "At least one step. A step no minion can do yet is still planned, assigned by the capability it needs.",
    "If the objective or sub-objectives name an online machine (by name), assign those steps to that machine (minion:<id>).",
    'If the owner wrote a clean-up step (for example "clean up" or "close the apps"), plan it as the LAST step with "cleanup":true. It closes the apps this mission opened on every machine. Never add a clean-up step the owner did not write.',
    // A gap's `need` is read by the owner, so it follows the same plain-reply rule as every other owner reply.
    `A gap's "need" is read by the owner. ${PLAIN_REPLY}`,
  ];
  return lines.join("\n");
}

/** The planning prompt of a cards mission: the same mission block, then the card rules and shape (cards_prompt.ts). */
export function cardsPlanningPrompt(ctx: PlanContext): string {
  return [
    "You are the overlord planner. Plan this mission into mission cards, each one task for one machine.",
    "Everything you need is in this message. Do not call any tool.",
    "",
    ...missionBlockLines(ctx),
    ...lessonLines(ctx),
    ...cardsPromptLines(ctx),
    `A gap's "need" is read by the owner. ${PLAIN_REPLY}`,
  ].join("\n");
}

/** The one repair turn of a cards plan: the plain error, the cards shape again, the previous answer. */
function cardsRepairPrompt(error: string, previous: string, ctx: PlanContext): string {
  return [
    `Your plan was refused: ${error}`,
    "Answer again with the corrected cards as ONE JSON object only: no prose before or after it, no code fence, no tool calls. Same format:",
    CARDS_SHAPE,
    "Fix only what was refused. Keep every card on the machine it had, with its apps, gates and after.",
    ...pinLines(ctx),
    ...ownerChangeLines(ctx.owner_changes, ctx.owner_notes),
    "",
    "Your previous answer was:",
    previous.slice(0, 4000),
  ].join("\n");
}

export function repairPrompt(error: string, previous: string, ctx?: PlanContext): string {
  return [
    `Your plan was refused: ${error}`,
    "Answer again with the corrected plan as ONE JSON object only: no prose before or after it, no code fence, no tool calls. Same format:",
    PLAN_SHAPE,
    WAY_HINT_FORM,
    // A repair once answered every step with "direct": the skills and machines are kept, only what was refused changes
    "Fix only what was refused. Keep every step's skill or command and its inputs, and keep every step on the machine it had.",
    ...(ctx ? pinLines(ctx) : []),
    // A repair never brings back what the owner changed away from
    ...(ctx ? ownerChangeLines(ctx.owner_changes, ctx.owner_notes) : []),
    // A repair only fixes the error; it never adds detail, a way or exact words back
    "Do not add detail: steps stay short plain guidelines.",
    "",
    "Your previous answer was:",
    previous.slice(0, 4000),
  ].join("\n");
}

/** The plan object (the first one holding `key`, else the first object). A fenced ```json block, leading or trailing prose and stray braces in the prose are all tolerated. */
export function planJson(text: string, key: "steps" | "cards" = "steps"): unknown {
  const bodies = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)].map((m) => m[1]!);
  bodies.push(text);
  let first: unknown;
  let found = false;
  for (const body of bodies) {
    for (const v of jsonObjects(body)) {
      if (v && typeof v === "object" && key in (v as object)) return v;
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
 * The goal, done_when, kind, every_s, for_min and way_hint of one step. An old step without them reads as kind "once"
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
  // A skill written as a JSON string is the skill it holds
  const hint = hintValue(s.way_hint);
  const known = (ctx.app_abilities ?? []).filter((a) => a.app === app_origin || appFor([app_origin], a.app) !== undefined);
  const command = commandStep(hint, known.flatMap((a) => a.skills), known.length > 0, out.kind === "watch");
  if (typeof command === "string") return `step ${n}: ${command}`;
  // A command name the app does not have: the hint is dropped, the agent works the step out (never a refusal)
  if (command === UNKNOWN_HINT) return out;
  if (command) {
    out.way_hint = commandHint(command);
    const skill = known.flatMap((a) => a.skills).find((k) => k.name === command.name);
    // Inputs that do not fit the skill: the hint is dropped, the agent works the step out (never a refusal)
    if (skill && inputMisfit(n, skill, command.inputs)) delete out.way_hint;
  } else if (hint !== undefined && hint !== null) {
    if (hint === "direct" || hint === "agent") out.way_hint = hint;
    else if (hint && typeof hint === "object" && typeof (hint as { skill?: unknown }).skill === "string" && (hint as { skill: string }).skill.trim() !== "") {
      const h = hint as { skill: string; inputs?: unknown };
      // A skill name the app has not learned: no hint, the agent picks from the app's working skills at run time (never a refusal).
      // Checked against the app's listed working skills, when any are listed for it (nothing to check against otherwise).
      if (known.length > 0 && !known.some((a) => a.skills.some((k) => k.name === h.skill))) return out;
      // an object input written as a JSON object is kept as its JSON text (as commandOf does)
      const given = h.inputs ?? {};
      const inputs = typeof given === "object" && !Array.isArray(given) ? Object.fromEntries(Object.entries(given).map(([k, x]) => [k, x && typeof x === "object" && !Array.isArray(x) ? JSON.stringify(x) : x])) : given;
      if (typeof inputs !== "object" || Array.isArray(inputs) || !Object.values(inputs as object).every((x) => typeof x === "string")) {
        return `step ${n}: way_hint inputs must be text values`;
      }
      const skill = known.flatMap((a) => a.skills).find((k) => k.name === h.skill);
      // Inputs that do not fit the skill: no hint, the agent works the step out (never a refusal)
      if (!(skill && inputMisfit(n, skill, inputs as Record<string, string>))) out.way_hint = { skill: h.skill, inputs: { ...(inputs as Record<string, string>) } };
    } else return `step ${n}: way_hint must be direct, agent or a skill with its inputs`;
  }
  return out;
}

/** commandStep's answer for a command name the app does not list: the step keeps no hint. */
const UNKNOWN_HINT = Symbol("unknown hint");

/**
 * The command a step's hint means, with the listed skill name: written as a command, or as a skill or tool name that is one.
 * undefined: not a command. UNKNOWN_HINT: a command the app lacks (hint dropped). A string: why the plan is refused.
 */
function commandStep(hint: unknown, skills: AppAbilities["skills"], listed: boolean, watch: boolean): StepCommand | typeof UNKNOWN_HINT | undefined | string {
  const asked = commandOf(hint);
  const h = hint && typeof hint === "object" ? (hint as { skill?: unknown; inputs?: unknown }) : undefined;
  const plain = !asked && typeof h?.skill === "string" ? h.skill : undefined;
  const name = asked?.name ?? plain;
  if (name === undefined) return undefined;
  const found = skills.find((k) => k.command && k.name === name) ?? skills.find((k) => k.command?.tool === name);
  // nothing listed for the app: there is nothing to check a command against, so it is taken as written
  if (!found) return asked ? (listed ? UNKNOWN_HINT : asked) : undefined;
  if (watch && !found.command!.reads_only) return `a watch only repeats a command that reads, and "${found.name}" changes something`;
  return { name: found.name, inputs: asked?.inputs ?? commandOf({ command: found.name, inputs: h?.inputs })!.inputs };
}

const FIT_STOP = new Set("the a an and or of to in on at is it its this that with for from by as into onto via app apps step steps".split(" "));
/** Content words of a text, a plural s and a possessive dropped ("Flights'" -> "flight"). */
function fitWords(t: string): string[] {
  return t
    .toLowerCase()
    .replace(/[\u2018\u2019']s\b/g, "")
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !FIT_STOP.has(w))
    .map((w) => (w.length > 4 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w));
}

/** A listed skill fits a step when most of the words of its name are in the step's words (a one-word name: that word). */
export function skillFits(step: { instruction: string; goal?: string }, skill: { name: string }): boolean {
  return fitScore(step, skill) > 0;
}

/** How well a skill's name fits a step: the share of its name's words the step has (0 when it does not fit). */
function fitScore(step: { instruction: string; goal?: string }, skill: { name: string }): number {
  const name = [...new Set(fitWords(skill.name))];
  if (name.length === 0) return 0;
  const have = new Set(fitWords(`${step.instruction} ${step.goal ?? ""}`));
  const hits = name.filter((w) => have.has(w)).length;
  return hits >= Math.max(1, Math.ceil(name.length * 0.6)) && (name.length === 1 || hits >= 2) ? hits / name.length + hits / 100 : 0;
}

/** The skills listed for a step's app on the machine it is assigned to (any machine's for a capability step). */
function skillsFor(step: PlanStep, ctx: PlanContext): AppSkill[] {
  const node = step.assignee.startsWith("minion:") ? step.assignee.slice("minion:".length) : undefined;
  return (ctx.app_abilities ?? [])
    .filter((a) => (a.app === step.app_origin || appFor([step.app_origin], a.app) !== undefined) && (!node || !a.node_id || a.node_id === node))
    .flatMap((a) => a.skills);
}

/** Verbs that start one action of a step ("open", "turn on", "pick"...): two of them joined by and/then are two actions. */
const ACTION = "open|turn|switch|enable|disable|select|click|press|search|find|look up|read|run|ask|pick|choose|follow|track|show|put|move|zoom|fly|post|tell|say|report|write|type|enter|go";
const SECOND_ACTION = new RegExp(`(?:[.;]\\s+|,\\s*(?:and\\s+|then\\s+)?|\\b(?:and|then)\\s+)(?:also\\s+)?(${ACTION})\\b`, "gi");
const FIRST_ACTION = new RegExp(`^\\s*(?:(?:on|in|from|for|with) [^,]{0,80},\\s*)?(?:please\\s+)?(${ACTION})\\b`, "i");
/** An argument that names one thing by its id: the runner takes it from an earlier answer (command_step.ts), so the plan may leave it out. */
const IDENTITY_INPUT = /^(id|icao24|hex|mmsi|callsign|registration|tail|tail_number|norad.*)$|_id$/i;
const BLANK_VALUE = /^\s*$|^<.*>$|^\{[^:"]*\}$|\bfrom step\b/i;

/** The actions a step's words ask for, in order ("run", "pick"): more than one is a combined step. */
export function stepActions(instruction: string): string[] {
  const f = FIRST_ACTION.exec(instruction);
  const firstAt = f ? f.index + f[0].length : -1;
  // the first verb after a leading "On X, ..." is not a second action
  const rest = [...instruction.matchAll(SECOND_ACTION)].filter((m) => m.index + m[0].length !== firstAt).map((m) => m[1]!.toLowerCase());
  return [...(f ? [f[1]!.toLowerCase()] : []), ...rest];
}

/**
 * The planner's self-check no longer sends a plan back for anything the
 * agent can work out: not for missing detail, inputs, a way (skill or command) or a done-when, nor for several actions in one step, a
 * skill that fits but is not named, the objective's names or its duration. (The planner's self-check once checked all of these in code; they were removed on
 * purpose.) What is still refused is a real error, and that happens when the answer is read (parsePlanReply / parseStepExtras): no steps,
 * a step with no machine or an app that is not the mission's, and a named skill that does not exist. A skill hint whose inputs do not fit is
 * dropped there (the agent decides), not refused. The planner's lessons and the app's skills still reach the planner as guidance in
 * the prompt. Returns undefined: nothing to fix, so no repair turn can add detail back.
 */
export function planQuality(_steps: PlanStep[], _ctx: PlanContext): string | undefined {
  return undefined;
}

/** Validates an agent reply against the planning context; steps are numbered 1..n in order. */
export function parsePlanReply(text: string, ctx: PlanContext): { ok: true; steps: PlanStep[] } | { ok: false; error: string } {
  let v: unknown;
  try {
    v = planJson(text);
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
    // A step the planner marks cleanup:true reads as a clean-up step (the runner and fan-out recognise it by its text).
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
  // The owner's kind of plan: no part made from a skill name, no wrong skill, no data command as the way to show or select
  const shaped = ownerStyleSteps(steps, ctx);
  dropOrphanCommands(shaped, ctx);
  return { ok: true, steps: shaped };
}

/**
 * A command hint that reads an earlier answer ("@id", an identity input) is dropped when no earlier step still runs
 * a command (the step that fed it lost its hint as a misfit): nothing would ever fill it, every check would say "needs icao24 and no earlier
 * answer gave it". The agent then does that step from the page. In order, so a step whose feeder was itself dropped goes too.
 */
function dropOrphanCommands(steps: PlanStep[], ctx: PlanContext): void {
  const skills = (ctx.app_abilities ?? []).flatMap((a) => a.skills);
  let fed = false;
  for (const step of steps) {
    const h = step.way_hint;
    if (!h || typeof h !== "object" || !h.skill.startsWith(COMMAND_PREFIX)) continue;
    const name = h.skill.slice(COMMAND_PREFIX.length);
    const taken = skills.find((k) => k.command && k.name === name)?.command?.inputs;
    if (!fed && readsEarlierAnswer(h.inputs ?? {}, taken)) delete step.way_hint;
    else fed = true;
  }
}

/**
 * After a refused first answer the repair turn once answered every step with "direct" (8 of 8 skills lost, Ryzen 7 Dec 01:07).
 * A repaired step with no skill ("direct", "agent" or none) keeps the skill or command the first answer gave the same step, when that
 * skill passes the same checks as any plan step. The same step is the one with the same words; else (a repair that
 * reorders or rewords steps got the skills swapped by position) the first-answer skill whose name fits this step's words best
 * (fitScore), each first-answer skill given to one step only. A step no skill fits keeps what the repair said.
 */
export function keepFirstSkills(steps: PlanStep[], firstText: string, ctx: PlanContext): PlanStep[] {
  let raw: unknown[];
  try {
    const v = (planJson(firstText) as { steps?: unknown })?.steps;
    raw = Array.isArray(v) ? v : [];
  } catch {
    return steps;
  }
  if (raw.length === 0) return steps;
  const norm = (t: unknown): string => (typeof t === "string" ? t.replace(/\s+/g, " ").trim().toLowerCase() : "");
  const rows = raw.map((r) => (r && typeof r === "object" ? (r as Record<string, unknown>) : {}));
  // every skill the first answer gave, with the words of its step; each one goes back to one step at most
  const offers = rows
    .map((r) => ({ words: norm(r.instruction), hint: hintValue(r.way_hint) }))
    .filter((o): o is { words: string; hint: Record<string, unknown> } => !!o.hint && typeof o.hint === "object" && typeof (o.hint as { skill?: unknown }).skill === "string");
  const used = new Set<number>();
  const needs = (step: PlanStep): boolean => !(step.way_hint && typeof step.way_hint === "object") && !isCleanupStep(step.instruction);
  const restore = (step: PlanStep, k: number): PlanStep | undefined => {
    const fields: Record<string, unknown> = { ...step, way_hint: offers[k]!.hint };
    const extra = parseStepExtras(fields, step.step_no, ctx, step.app_origin);
    if (typeof extra === "string" || !extra.way_hint || typeof extra.way_hint !== "object") return undefined;
    used.add(k);
    return { ...step, way_hint: extra.way_hint };
  };
  // first the steps the repair kept word for word
  const out: Array<PlanStep | undefined> = steps.map((step) => {
    if (!needs(step)) return step;
    const k = offers.findIndex((o, j) => !used.has(j) && o.words !== "" && o.words === norm(step.instruction));
    return k >= 0 ? restore(step, k) : undefined;
  });
  // then a reworded step gets the first-answer skill that fits its words, or none
  const kept = steps.map((step, i) => {
    if (out[i]) return out[i]!;
    let best = -1;
    let score = 0;
    offers.forEach((o, j) => {
      if (used.has(j)) return;
      const s = fitScore(step, { name: String(o.hint.skill).replace(/^command:/i, "") });
      if (s > score) {
        score = s;
        best = j;
      }
    });
    return (best >= 0 ? restore(step, best) : undefined) ?? step;
  });
  // A skill given back here passes the same hint checks as a read plan (a type-without-submit skill never returns to a place step)
  const checked = ownerStyleHints(kept, ctx);
  dropOrphanCommands(checked, ctx);
  return checked;
}

/** The marker that makes a desktop refusal readable as the owner's one plain line (plainPlanFailure). */
const NO_DESKTOP = "no desktop: ";

/**
 * A step on a desktop app is checked at plan time (never first at run time): the machine it goes to must support desktop apps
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
  // A capability: step no machine can do yet stays a planned step: the capability gap asks the owner in Agent Chat, as before
  return null;
}

/** The Kheira tailnet prefixes of a machine's registry name ("trellis-m-effibit01" is the owner's "effibit01"). */
const NODE_PREFIX = /^trellis-(?:m|overlord)-/i;

/**
 * Every name a machine answers to, lower case: its node id, its name and other names (registry, host, Windows host name), and
 * each of those without the trellis-m- / trellis-overlord- prefix. A short name under 3 letters is left out (it would match anything).
 */
export function machineNames(n: MinionInfo): string[] {
  const out = new Set<string>([n.node_id.toLowerCase()]);
  for (const raw of [n.name, ...(n.aliases ?? [])]) {
    const full = (raw ?? "").trim().toLowerCase();
    if (!full) continue;
    out.add(full);
    const short = full.replace(NODE_PREFIX, "");
    if (short.length >= 3) out.add(short);
  }
  return [...out];
}

/** True when `want` (a machine's name, short name, host name or node id, any letter case) is this minion. */
function isMachine(n: MinionInfo, want: string): boolean {
  const w = want.trim().toLowerCase();
  if (w === "") return false;
  const names = machineNames(n);
  return names.includes(w) || names.includes(w.replace(NODE_PREFIX, ""));
}

/** The online machines among the ones the owner picked for the mission, in the order the owner picked them. */
export function pinnedMinions(ctx: PlanContext): MinionInfo[] {
  const out: MinionInfo[] = [];
  for (const want of ctx.mission.machines ?? []) {
    const n = ctx.minions.find((m) => isMachine(m, want));
    if (n && !out.includes(n)) out.push(n);
  }
  return out;
}

/** The machines the owner picked that are not online now (as the owner wrote them). */
export function pinnedOffline(ctx: PlanContext): string[] {
  return (ctx.mission.machines ?? []).filter((want) => want.trim() !== "" && !ctx.minions.some((m) => isMachine(m, want)));
}

/**
 * The owner picked the machine(s) in the mission's setup (or named them through the API). Every step goes there, whatever the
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

/**
 * Online minions whose plain name appears in the objective or sub-objectives. Any name the machine answers to counts, its
 * short name too ("Run it on effibit01" names trellis-m-effibit01); never its node id, which the owner does not write.
 * a short name that is a plain word ("web", trellis-m-web without its prefix) counts
 * only as "on <name>" / "machine <name>" ("on the machine web"); a short name with a digit or a hyphen (effibit01) and every name the
 * machine is registered under (trellis-m-web, a host name such as NGOM-RYZEN5800X) count anywhere, so "Open the web app" pins nothing.
 */
function namedMinionsIn(minions: MinionInfo[], texts: string[]): MinionInfo[] {
  if (texts.length === 0) return [];
  return minions.filter((m) => {
    // The names the machine is registered under (registry, host, aliases) count anywhere; only a short name made by
    // leaving out the trellis-m- prefix needs "on" / "machine" in front of it when it is a plain word
    const full = new Set([m.name, ...(m.aliases ?? [])].map((x) => (x ?? "").trim().toLowerCase()).filter(Boolean));
    return machineNames(m)
      .filter((nm) => nm !== m.node_id.toLowerCase())
      .some((nm) => {
        const escaped = nm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const lead = full.has(nm) || /[0-9-]/.test(nm) ? "" : "(?<![a-zA-Z0-9_-])(?:on\\s+(?:the\\s+)?(?:machine\\s+)?|machine\\s+)";
        const re = new RegExp(`${lead}(?<![a-zA-Z0-9_-])${escaped}(?![a-zA-Z0-9_-])`, "i");
        return texts.some((t) => re.test(t));
      });
  });
}

export function namedOnlineMinions(ctx: PlanContext): MinionInfo[] {
  const texts = [ctx.mission.objective, ...(ctx.mission.sub_objectives ?? [])].filter(Boolean);
  return namedMinionsIn(ctx.minions, texts);
}

function namedOfflineMinions(ctx: PlanContext, status: unknown): string[] {
  const texts = [ctx.mission.objective, ...(ctx.mission.sub_objectives ?? [])].filter(Boolean);
  if (texts.length === 0) return [];
  const onlineIds = new Set(ctx.minions.map((m) => m.node_id));
  const s = (status && typeof status === "object" ? status : {}) as { nodes?: unknown; health?: unknown };
  const rawNodes = Array.isArray(s.nodes) ? (s.nodes as Record<string, unknown>[]) : [];
  const health = new Map<string, Record<string, unknown>>();
  for (const h of Array.isArray(s.health) ? (s.health as Record<string, unknown>[]) : []) {
    if (typeof h?.node_id === "string") health.set(h.node_id, h);
  }
  const offline: MinionInfo[] = [];
  for (const n of rawNodes) {
    if (typeof n?.node_id !== "string" || onlineIds.has(n.node_id)) continue;
    const info = (health.get(n.node_id)?.info ?? {}) as Record<string, unknown>;
    const caps = Array.isArray(n.capabilities) ? n.capabilities : Array.isArray(info.capabilities) ? info.capabilities : [];
    const hostCap = caps.find((c): c is string => typeof c === "string" && c.startsWith("host:"))?.slice("host:".length);
    const candidates = [n.name, n.host, info.name, info.host, hostCap].filter(
      (x): x is string => typeof x === "string" && x.trim() !== "",
    );
    const name = candidates[0];
    const aliases = [...new Set(candidates.filter((x) => x !== name))];
    offline.push({
      node_id: n.node_id,
      ...(name ? { name } : {}),
      ...(aliases.length ? { aliases } : {}),
      capabilities: [],
    });
  }
  return namedMinionsIn(offline, texts).map((n) => n.name ?? n.node_id);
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
 * When the objective or sub-objectives name exactly one online machine, move steps assigned elsewhere
 * onto that machine unless it lacks the required capability or app (in which case record a plan gap).
 */
export function applyNamedMachine(
  steps: PlanStep[],
  ctx: PlanContext,
): { steps: PlanStep[]; gaps: Array<{ step?: number; need: string }> } {
  // The machines the owner picked win over a name in the text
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
    const g = (planJson(text) as { gaps?: unknown })?.gaps;
    if (!Array.isArray(g)) return [];
    return g.flatMap((x: { step?: unknown; need?: unknown }) =>
      typeof x?.need === "string" && x.need.trim() !== "" ? [{ ...(Number.isInteger(x.step) ? { step: x.step as number } : {}), need: x.need }] : [],
    );
  } catch {
    return [];
  }
}

/** The cap that stopped a turn, or null (a thrown E_CAP_REACHED or a budget-stop reply). */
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

/** What was wrong with one step, in the owner's words (no field names); the step number is said before it. */
function stepProblem(detail: string): string {
  const name = (s: string): string => `"${s.replace(/\.\s+/g, " ").trim().slice(0, 40)}"`;
  const skill = /^way_hint skill "(.+?)" is not a working skill/.exec(detail);
  if (skill) return `names the skill ${name(skill[1]!)}, which this app has not learned`;
  const cmd = /^way_hint command "(.+?)" is not a command/.exec(detail);
  if (cmd) return `names the app command ${name(cmd[1]!)}, which this app does not have`;
  const changes = /^a watch only repeats a command that reads, and "(.+?)" changes/.exec(detail);
  if (changes) return `watches with ${name(changes[1]!)}, which changes something in the app`;
  if (/^way_hint inputs must be text/.test(detail)) return "gives its skill's inputs in a form I cannot read";
  if (/^way_hint must be/.test(detail)) return "names its skill in a form I cannot read";
  if (/^instruction is required/.test(detail)) return "says nothing to do";
  if (/^assignee must be/.test(detail)) return "does not say which machine does it";
  if (/^criterion_refs/.test(detail)) return "points at the success criteria in a way I cannot read";
  if (/^goal must be text/.test(detail)) return "gives its goal in a form I cannot read";
  if (/^done_when must be text/.test(detail)) return "gives its done check in a form I cannot read";
  if (/^kind must be/.test(detail)) return "is neither a one-time step nor a watch";
  if (/needs for_min/.test(detail)) return "is a watch that does not say how long to watch";
  if (/^(every_s|for_min) must be/.test(detail)) return "gives a watch time I cannot use";
  return "was not usable";
}

/** A refused cards plan in the owner's words (no field names), or null when the reason is not about cards. */
function cardPlanFailure(reason: string): string | null {
  if (/cards must be a list of 1 to \d+ cards/.test(reason)) return "I could not plan this mission: the plan had no cards, or too many (at most 3).";
  const c = /(?:^|: )card (\d+): (.+)$/.exec(reason);
  if (!c) return null;
  const n = c[1]!;
  const detail = c[2]!;
  const nd = new RegExp(`^${NO_DESKTOP}([^|]+?)\\s*(?:\\||$)`).exec(detail);
  if (nd) return `I could not plan this mission: card ${n}: ${nd[1]}`;
  if (/^Watches are not supported/.test(detail)) return `I could not plan this mission: card ${n} asks to watch something, and cards cannot watch yet.`;
  if (/is not an online minion/.test(detail)) return `I could not plan this mission: card ${n} needs a machine that is not online.`;
  if (/is not one of the mission's apps/.test(detail)) return `I could not plan this mission: card ${n} uses an app that is not in the mission's apps.`;
  return `I could not plan this mission: card ${n} was not usable.`;
}

/** The plan failure for the owner: the outcome first in one short plain line, no ids or codes (the same rule as PLAIN_REPLY in chat/plain_reply.ts, which the planning prompt hands the planner for its owner-facing text). */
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
  // A cards plan (cards_prompt.ts): its reasons start "card <n>:" and never read as a step's
  const card = cardPlanFailure(reason);
  if (card) return card;
  const nd = new RegExp(`step (\\d+): ${NO_DESKTOP}([^|]+?)\\s*(?:\\||$)`).exec(reason);
  if (nd) return `I could not plan this mission: step ${nd[1]}: ${nd[2]}`;
  const off = /^pinned_offline: (.+)$/.exec(reason);
  if (off) {
    const names = off[1]!.split(", ");
    return `I could not plan this mission: ${names.join(" and ")} ${names.length === 1 ? "is" : "are"} not online, and you picked ${names.length === 1 ? "it" : "them"} for this mission.`;
  }
  const namedOff = /^named_offline: (.+)$/.exec(reason);
  if (namedOff) {
    const names = namedOff[1]!.split(", ");
    return `I could not plan this mission: ${names.join(" and ")} ${names.length === 1 ? "is" : "are"} offline; nothing was planned onto another machine.`;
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
  // Name the step and what was wrong with it, in plain words (the owner only ever saw "one of the steps was not usable")
  // an input that does not fit what the skill declares is said whole (it names the step, the input and the fields wanted)
  const fit = /(step \d+ gives .+ but the skill ".+" needs .+)$/.exec(reason);
  if (fit) return `I could not plan this mission: ${fit[1]}.`;
  const step = /step (\d+): (.+)$/.exec(reason);
  if (step) return `I could not plan this mission: step ${step[1]} ${stepProblem(step[2]!)}.`;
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

/** One structured JSON line on stderr (the aux log), as aux-node's writeLogLine writes it. */
function logLine(entry: Record<string, unknown>): void {
  try {
    process.stderr.write(`${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`);
  } catch {
    /* a log line never breaks planning */
  }
}

/**
 * The plan failed. The mission stays draft; the reason goes on the mission and into its chat. The technical reason is kept
 * too (the mission_updated event's plan_reason, and one aux log line), so a refused plan can be read back later; the owner reads `said`.
 */
async function fail(deps: PlanTurnDeps, mission_id: string, reason: string): Promise<PlanOutcome> {
  const said = plainPlanFailure(reason);
  (deps.log ?? logLine)({ level: "warn", msg: "mission plan failed", mission_id, reason: reason.slice(0, 2000), said });
  const problems: unknown[] = [];
  try {
    await deps.missions.record("mission_updated", { mission_id, plan_error: said, plan_reason: reason.slice(0, 2000), by: "overlord" });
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
    // The owner put the app address only in the text; make it the mission's app instead of failing every step.
    const addr = addressesIn(deps.missions.get({ mission_id }).mission.text, ctx.mission.objective);
    if (addr.length) {
      await deps.missions.record("mission_updated", { mission_id, apps: addr, by: "overlord" });
      ctx = await missionPlan(deps, { mission_id });
    }
  }
  // A machine the owner picked that is not there: say so now, never plan the mission onto another machine
  if ((ctx.mission.machines?.length ?? 0) > 0 && pinnedMinions(ctx).length === 0) {
    return fail(deps, mission_id, `pinned_offline: ${pinnedOffline(ctx).join(", ")}`);
  }
  // A machine named in the text that the fleet knows is offline (and no online machine is named): say so now
  if (pinnedMinions(ctx).length === 0 && namedOnlineMinions(ctx).length === 0) {
    const offlineNamed = namedOfflineMinions(ctx, await deps.fleetStatus());
    if (offlineNamed.length > 0) {
      return fail(deps, mission_id, `named_offline: ${offlineNamed.join(", ")}`);
    }
  }
  // The owner's changes and Agent Chat instructions are kept as owner lessons of the mission's apps (they lead the next plans too)
  if (ctx.owner_changes?.length || ctx.owner_notes?.length) {
    try {
      await deps.rememberOwner?.(ctx.allowed_apps, { changes: ctx.owner_changes ?? [], notes: ctx.owner_notes ?? [] });
    } catch {
      /* a journal that cannot be written must not stop planning */
    }
  }
  // The per-mission switch (design 8.3): plan_style "cards" plans mission cards; anything else is today's steps plan
  const rec = deps.missions.get({ mission_id }).mission as { plan_style?: PlanStyle; name?: string; mode?: Mode | null };
  if (rec.plan_style === "cards") {
    return planCards(deps, mission_id, { ...ctx, ...(rec.mode ? { mode: rec.mode } : {}), ...(rec.name ? { mission_name: rec.name } : {}) });
  }
  // A mission that names no app (a plain question): every app step would be refused, so it is one answer step (k62f)
  if (ctx.allowed_apps.length === 0) return planAnswer(deps, mission_id, ctx);
  let prompt = planningPrompt(ctx);
  let error = "";
  // A valid first plan with something to fix (not detail: a skill that fits left unused, an empty input, a part of the objective left out, a planner lesson) gets the one repair turn; it is still used when that repair answer is unusable
  let first: { steps: PlanStep[]; text: string } | undefined;
  // The first answer when it was refused: a repaired step that lost its skill gets it back from there
  let refused: string | undefined;
  for (let attempt = 1; attempt <= 2; attempt++) {
    let r: { reply?: TurnReply; error?: unknown };
    try {
      r = await turn(deps, { mission_id, prompt, attempt, profile: PLANNER_PROFILE });
    } catch (e) {
      // A planning turn that throws (planner not ready, agent gone) is told to the owner in the chat, never silent.
      return fail(deps, mission_id, `planner_unavailable: ${(e as Error)?.message ?? String(e)}`);
    }
    const cap = capHit(r);
    if (cap) return fail(deps, mission_id, `cap_reached: ${cap}`);
    const text = r.reply?.text ?? "";
    let parsed = parsePlanReply(text, ctx);
    if (parsed.ok && attempt === 1) {
      const thin = planQuality(parsed.steps, ctx);
      if (thin) {
        first = { steps: parsed.steps, text };
        error = `plan_detail: ${thin}`;
        prompt = repairPrompt(`it needs a fix before it is shown: ${thin}`, text, ctx);
        continue;
      }
    }
    let planText = text;
    if (!parsed.ok && first) {
      parsed = { ok: true, steps: first.steps };
      planText = first.text;
    }
    if (parsed.ok) {
      // The step the owner changed takes their words and only a skill they named, whatever a lesson, a rerun or the repair's kept skills added
      const steps = applyOwnerChanges(refused && planText === text ? keepFirstSkills(parsed.steps, refused, ctx) : parsed.steps, ctx.owner_changes);
      // The machines the owner picked win after a repair turn too
      const adjusted = applyNamedMachine(steps, ctx);
      const revision = ctx.mission.plan_revision + 1;
      await deps.missions.record("mission_planned", {
        mission_id,
        revision,
        steps: adjusted.steps,
        planned_by: deps.planned_by ?? "overlord",
        by: "overlord",
      });
      await deps.missions.transition({ mission_id, to: "planned", reason: "plan ready", by: "overlord" });
      for (const g of [...planGaps(planText), ...adjusted.gaps]) {
        try {
          await deps.onPlanGap?.(mission_id, g);
        } catch {
          /* the plan itself still saves */
        }
      }
      return { state: "planned", revision, steps: adjusted.steps };
    }
    error = parsed.error;
    if (attempt === 1) refused = text;
    prompt = repairPrompt(error, text, ctx);
  }
  return fail(deps, mission_id, `plan_invalid: ${error}`);
}

/** The machine a planner answer names for its one step, when that answer is exactly one step with no app and a machine that is online. */
function answerAssignee(text: string, ctx: PlanContext): string | undefined {
  try {
    const raw = (planJson(text) as { steps?: unknown })?.steps;
    if (!Array.isArray(raw) || raw.length !== 1) return undefined;
    const s = (raw[0] ?? {}) as Record<string, unknown>;
    if (typeof s.app_origin === "string" && s.app_origin.trim() !== "") return undefined;
    const a = s.assignee;
    if (typeof a !== "string") return undefined;
    return a.startsWith("minion:") ? (ctx.minions.some((m) => `minion:${m.node_id}` === a) ? a : undefined) : /^capability:.+$/.test(a) ? a : undefined;
  } catch {
    return undefined;
  }
}

/** The retry prompt of a no-app mission whose planner answer was not JSON: the same one-step answer shape, no app anywhere (k62f). */
function answerRepairPrompt(error: string, previous: string, ctx: PlanContext): string {
  return [
    `Your plan was refused: ${error}`,
    "Answer again as ONE JSON object only: no prose before or after it, no code fence, no tool calls. Plan exactly ONE step that answers the objective in the chat, with no app. Same format:",
    ANSWER_SHAPE,
    ...pinLines(ctx),
    "",
    "Your previous answer was:",
    previous.slice(0, 4000),
  ].join("\n");
}

/**
 * The plan of a mission that names no app (k62f, a plain question): ONE chat-only answer step whose words are the objective as
 * written. The planner is asked (no app, no open tabs in its prompt) and gives the machine. A PARSED answer that is anything else
 * (an app step, several steps) is replanned in code as that one step, so the owner always gets an answer, never a draft. An answer
 * that is not JSON is not a plan: it gets ONE stricter retry and then fails as `invalid JSON: ...` like every other mission (D32).
 */
async function planAnswer(deps: PlanTurnDeps, mission_id: string, ctx: PlanContext): Promise<PlanOutcome> {
  const objective = ctx.mission.objective.trim();
  if (objective === "") return fail(deps, mission_id, "plan_invalid: step 1: instruction is required");
  let prompt = answerPlanningPrompt(ctx);
  let reply = "";
  let error = "";
  for (let attempt = 1; attempt <= 2; attempt++) {
    let r: { reply?: TurnReply; error?: unknown };
    try {
      r = await turn(deps, { mission_id, prompt, attempt, profile: PLANNER_PROFILE });
    } catch (e) {
      return fail(deps, mission_id, `planner_unavailable: ${(e as Error)?.message ?? String(e)}`);
    }
    const cap = capHit(r);
    if (cap) return fail(deps, mission_id, `cap_reached: ${cap}`);
    reply = r.reply?.text ?? "";
    try {
      planJson(reply);
      error = "";
      break;
    } catch (e) {
      error = `invalid JSON: ${(e as Error).message}`;
      prompt = answerRepairPrompt(error, reply, ctx);
    }
  }
  if (error) return fail(deps, mission_id, `plan_invalid: ${error}`);
  const fallback = pinnedMinions(ctx)[0] ?? namedOnlineMinions(ctx)[0] ?? ctx.minions[0];
  const assignee = answerAssignee(reply, ctx) ?? (fallback ? `minion:${fallback.node_id}` : undefined);
  if (!assignee) return fail(deps, mission_id, "plan_invalid: step 1: no minion is online to answer it, so minion:none is not an online minion");
  const step: PlanStep = {
    step_no: 1,
    instruction: objective,
    assignee,
    app_origin: "",
    criterion_refs: ctx.mission.success_criteria.map((_, i) => i + 1),
    goal: objective,
    done_when: ANSWER_DONE,
    kind: "once",
  };
  const adjusted = applyNamedMachine(applyOwnerChanges([step], ctx.owner_changes), ctx);
  const revision = ctx.mission.plan_revision + 1;
  await deps.missions.record("mission_planned", { mission_id, revision, steps: adjusted.steps, planned_by: deps.planned_by ?? "overlord", by: "overlord" });
  await deps.missions.transition({ mission_id, to: "planned", reason: "plan ready", by: "overlord" });
  for (const g of adjusted.gaps) {
    try {
      await deps.onPlanGap?.(mission_id, g);
    } catch {
      /* the plan itself still saves */
    }
  }
  return { state: "planned", revision, steps: adjusted.steps };
}

/**
 * The cards plan (plan_style "cards"): the cards prompt, parseCardsReply, and the same ONE repair turn carrying the plain error.
 * The owner's picked or named machine still wins (applyNamedMachine). A valid plan is recorded as mission_planned like a steps plan:
 * one row per card, the card and its `after` in the row (store.ts keeps them in spec_json).
 */
async function planCards(deps: PlanTurnDeps, mission_id: string, ctx: CardsContext): Promise<PlanOutcome> {
  let prompt = cardsPlanningPrompt(ctx);
  let error = "";
  for (let attempt = 1; attempt <= 2; attempt++) {
    let r: { reply?: TurnReply; error?: unknown };
    try {
      r = await turn(deps, { mission_id, prompt, attempt, profile: PLANNER_PROFILE });
    } catch (e) {
      return fail(deps, mission_id, `planner_unavailable: ${(e as Error)?.message ?? String(e)}`);
    }
    const cap = capHit(r);
    if (cap) return fail(deps, mission_id, `cap_reached: ${cap}`);
    const text = r.reply?.text ?? "";
    const parsed = parseCardsReply(text, ctx);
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
    prompt = cardsRepairPrompt(error, text, ctx);
  }
  return fail(deps, mission_id, `plan_invalid: ${error}`);
}
