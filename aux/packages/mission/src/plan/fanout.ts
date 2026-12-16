// Edit the plan and fan it out (specs/009-missions/spec.md design decisions 1 and 4, scenarios 1
// and 2; plan.md). `mission_planned` holds the plan; while the mission is `planned` the owner may replace its
// steps (mission.plan_edit, a new mission_planned revision, same checks as the planner's reply). mission.start
// creates one task per MACHINE (idempotency key `<mission_id>/<first step_no>`, body carries mission_id,
// app_origin and instruction, plus the ordered `steps` when a machine has several), records the step -> task links as a final plan revision and moves the mission to `running`.
// No approval step beyond pressing start. Starting again returns the same task ids (the key dedupes).
// a clean-up step the owner wrote is created last and for every machine (body.cleanup = true).
// A cards plan (docs/v1.3.0/mission-cards-design.md 8.2, 8.3, ADR-v130-02; item MC5) is one task per CARD instead: parents are the
// card's `after` cards plus the previous card on the same machine, so the A9 queue holds a card in todo until they are done. A
// machine that would get a card but runs a Kheira older than CARDS_AUX_VERSION turns the whole mission into the steps fan-out.

// @ts-expect-error plain browser module, no type declarations
import { versionOlder } from "../../static/ext-update.mjs";
import { isCleanupStep } from "./cleanup.ts";
import type { MissionCard } from "../card/types.ts";
import { appFor, missionPlan, onlineMinions, type AppRecord, type MissionStepRow, type PlanToolDeps } from "./parse.ts";
import { clockWords, formatPlanDetail } from "./plan_words.ts";
import { parsePlanReply, type PlanStep } from "./turn.ts";
import { missionNameField } from "./work.ts";
import type { LearnedShows } from "../runner/steps.ts";

/** The task queue create call (`FleetTasks.create` from @trellis/fleet/queue fits). */
export interface TasksPort {
  create(p: {
    idempotency_key: string;
    title: string;
    body?: string;
    assignee: string;
    mission_id?: string;
    app?: Record<string, unknown>;
    /** The tasks this one waits for: it stays `todo` until every one is `done`. */
    parents?: string[];
  }): Promise<{ task: { task_id: string }; created: boolean }>;
}

/** What fan-out reads from trust/modes.ts: the assignee's effective mode and resolved allow entries. */
export interface ModesPort {
  effective(mission_id: string, minion?: string): string;
  allow(mission_id: string, minion?: string): unknown[];
}

export interface FanoutDeps extends PlanToolDeps {
  tasks: TasksPort;
  modes?: ModesPort;
  /** How the app showed a step like this done before (the overlord's planner journal); sent as steps_meta done_shows. */
  learnedShows?(app: string, step: { instruction: string; goal?: string; done_when?: string }): LearnedShows[];
}

export interface PlanEditParams {
  mission_id: string;
  steps: Omit<PlanStep, "step_no" | "app_id">[];
  by?: string;
}

export interface StartParams {
  mission_id: string;
  by?: string;
  /** true when started by approving the plan in Agent Chat (covers look-and-click steps). */
  plan_approved?: boolean;
}

export interface StartedStep {
  step_no: number;
  task_id: string;
  created: boolean;
}

/** The idempotency key of a mission step's task (`step_no`), or of a mission card's (`c<card_no>`). */
export function stepKey(mission_id: string, step_no: number | `c${number}`, run = 1): string {
  // A rerun is a new run with its own tasks, so its keys differ from the first run's (run 1 keeps the old key)
  return run > 1 ? `${mission_id}/r${run}/${step_no}` : `${mission_id}/${step_no}`;
}

/** mission.plan_edit: replace the steps of a planned mission (a new mission_planned revision). */
export async function planEdit(deps: FanoutDeps, params: PlanEditParams): Promise<{ revision: number; steps: PlanStep[] }> {
  const ctx = await missionPlan(deps, { mission_id: params.mission_id });
  if (ctx.mission.state !== "planned") throw new Error(`mission ${params.mission_id} is ${ctx.mission.state}; only a planned mission can be edited`);
  const parsed = parsePlanReply(JSON.stringify({ steps: params.steps }), ctx);
  if (!parsed.ok) throw new Error(parsed.error);
  const revision = ctx.mission.plan_revision + 1;
  await deps.missions.record("mission_planned", {
    mission_id: params.mission_id,
    revision,
    steps: parsed.steps,
    by: params.by ?? "overlord",
  });
  return { revision, steps: parsed.steps };
}

function appRecord(app: AppRecord | undefined, app_origin: string): Record<string, unknown> {
  if (app && typeof app === "object") return { ...app };
  return { app_id: app_origin, source: "web", origin: app_origin };
}

/** What the one task of a machine says when it carries several steps (the steps themselves ride in body.steps, in order). */
export const ORDERED_STEPS_INSTRUCTION = "Do these steps in this order, one after the other. Do not skip or reorder them.";

/** The machines a clean-up also goes to: the machines the plan's work names (every online machine when a capability step is in it), minus those that already hold it. */
async function cleanupMachines(deps: FanoutDeps, groups: Map<string, MissionStepRow[]>, cleaned: Set<string>): Promise<string[]> {
  const out = new Set([...groups.keys()].filter((a) => a.startsWith("minion:")));
  if ([...groups.keys()].some((a) => a.startsWith("capability:"))) {
    try {
      for (const m of onlineMinions(await deps.fleetStatus())) out.add(`minion:${m.node_id}`);
    } catch {
      /* the machines the plan names still get it */
    }
  }
  for (const a of cleaned) out.delete(a);
  return [...out];
}

/**
 * Once the plan starts, the mission chat keeps the whole plan as a normal message (the same short lines as the
 * approval card: one plain line per step), marked with the time it was approved, so it stays after the approval card in Agent Chat closes.
 * Machines are named as fleet.status names them. A chat that cannot be written never stops the start.
 */
async function sayPlan(deps: FanoutDeps, mission: { mission_id: string; name?: string | null; objective: string | null; text?: string }, rows: MissionStepRow[], approved: boolean): Promise<void> {
  if (!deps.missions.say) return;
  const machines: Record<string, string> = {};
  try {
    for (const m of onlineMinions(await deps.fleetStatus())) if (m.name) machines[m.node_id] = m.name;
  } catch {
    /* the node ids are said instead */
  }
  const at = clockWords(new Date());
  const isCards = rows.length > 0 && rows.every((r) => Boolean((r as Partial<CardRow>).card));
  const what = isCards ? `Running ${rows.length} card${rows.length === 1 ? "" : "s"}:` : "Running these steps:";
  const head = approved ? `Plan approved${at ? ` at ${at}` : ""}. ${what}` : `Plan started${at ? ` at ${at}` : ""}. ${what}`;
  const title = (mission.name || mission.objective || mission.text || "").trim();
  try {
    await deps.missions.say(mission.mission_id, `${head}\n\n${formatPlanDetail({ mission_id: mission.mission_id, ...(title ? { title } : {}), steps: rows, machines })}`);
  } catch {
    /* the mission runs without the line */
  }
}

/** The first Kheira whose minion runs `body.card` (runner/card_loop.ts); an older one would read only the card's title. */
const CARDS_AUX_VERSION = "1.3.0";

/**
 * Why these cards cannot go out as cards, as the owner's chat line, or null when they can. A `minion:` card can go to that machine
 * only; a `capability:` card to any online one. The version is the machine's heartbeat (fleet.status health[].info.aux_version).
 * This machine sends itself no heartbeat and runs this very code, so it always can.
 */
async function cardsRefusal(deps: FanoutDeps, rows: MissionStepRow[]): Promise<string | null> {
  let status: unknown;
  try {
    status = await deps.fleetStatus();
  } catch {
    return "I could not check which Kheira the machines run, so this mission runs as steps";
  }
  const s = (status ?? {}) as { node_id?: unknown; nodes?: unknown; health?: unknown };
  const nodes = (Array.isArray(s.nodes) ? s.nodes : []) as Array<{ node_id?: unknown; role?: unknown; name?: unknown }>;
  const health = (Array.isArray(s.health) ? s.health : []) as Array<{ node_id?: unknown; info?: { aux_version?: unknown } }>;
  const online = onlineMinions(status);
  const ids = new Set<string>();
  for (const r of rows) {
    if (r.assignee.startsWith("minion:")) ids.add(r.assignee.slice("minion:".length));
    else for (const m of online) ids.add(m.node_id);
  }
  for (const id of ids) {
    const node = nodes.find((n) => n.node_id === id);
    if (id === s.node_id || node?.role === "overlord") continue;
    const said = health.find((h) => h.node_id === id)?.info?.aux_version;
    const version = typeof said === "string" ? said.trim().replace(/^v/i, "") : "";
    const name = online.find((m) => m.node_id === id)?.name ?? (typeof node?.name === "string" && node.name ? node.name : id);
    if (!/^\d+\./.test(version)) return `${name} did not say which Kheira it runs, so this mission runs as steps`;
    if (versionOlder(version, CARDS_AUX_VERSION)) return `${name} runs Kheira ${version}, so this mission runs as steps`;
  }
  return null;
}

/** A card row as a step row for the steps fan-out: the step is the card's objective (its blanks filled in), not only its short title. */
function cardAsStep({ card, after: _after, ...row }: CardRow): MissionStepRow {
  if (isCleanupStep(row.instruction)) return row;
  return { ...row, instruction: card.objective.replace(/\{([^{}]+)\}/g, (blank, key: string) => String(card.information.inputs[key.trim()] ?? blank)) };
}

type CardRow = MissionStepRow & { card: MissionCard; after?: number[] };

/**
 * mission.start: ONE task per machine for a steps plan, ONE task per card for a cards plan. For steps, A machine runs its tasks in arrival order and
 * a model may reorder them, so the owner's steps for one machine are one task: body.steps holds them in step order and a clean-up
 * step goes last (body.cleanup_last: the machine closes what this mission opened when the steps end). The step -> task links all
 * point at that task. A machine that only gets a clean-up gets a task of its own, created after the work tasks.
 */
export async function missionStart(deps: FanoutDeps, params: StartParams): Promise<{ state: string; steps: StartedStep[] }> {
  const mission_id = params.mission_id;
  const run = deps.runOf?.(mission_id) ?? 1;
  const { mission, tasks: rows } = deps.missions.get({ mission_id });
  if (mission.state !== "planned" && mission.state !== "running") {
    throw new Error(`mission ${mission_id} is ${mission.state}; only a planned mission can start`);
  }
  if (rows.length === 0) throw new Error(`mission ${mission_id} has no planned steps`);
  let ordered = [...rows].sort((a, b) => a.step_no - b.step_no);
  // Rows keep their `card` only when they were started as cards, so a second start takes the same path as the first.
  let cardRows = (mission as { plan_style?: unknown }).plan_style === "cards" && ordered.every((r) => (r as Partial<CardRow>).card) ? (ordered as CardRow[]) : null;
  if (cardRows && mission.state === "planned") {
    const refused = await cardsRefusal(deps, cardRows.filter((r) => !isCleanupStep(r.instruction)));
    if (refused) {
      ordered = cardRows.map(cardAsStep);
      cardRows = null;
      try {
        await deps.missions.say?.(mission_id, refused);
      } catch {
        /* the mission runs without the line */
      }
    }
  }
  // The machine's steps in the owner's order, with every clean-up step after the rest.
  const groups = new Map<string, MissionStepRow[]>();
  for (const row of ordered) groups.set(row.assignee, [...(groups.get(row.assignee) ?? []), row]);
  for (const [assignee, list] of groups) groups.set(assignee, [...list.filter((r) => !isCleanupStep(r.instruction)), ...list.filter((r) => isCleanupStep(r.instruction))]);

    const trustOf = (assignee: string): Record<string, unknown> => {
    const minion = assignee.startsWith("minion:") ? assignee.slice("minion:".length) : undefined;
    return {
      ...(deps.modes ? { mode: deps.modes.effective(mission_id, minion), sop_allow: deps.modes.allow(mission_id, minion) } : {}),
      ...(params.plan_approved === true ? { plan_approved: true } : {}),
    };
  };
  const stepMetaOf = (r: MissionStepRow): Record<string, unknown> => ({
    step_no: r.step_no,
    instruction: r.instruction,
    ...(r.goal !== undefined ? { goal: r.goal } : {}),
    ...(r.done_when !== undefined ? { done_when: r.done_when } : {}),
    ...(r.kind !== undefined ? { kind: r.kind } : {}),
    ...(r.every_s !== undefined ? { every_s: r.every_s } : {}),
    ...(r.for_min !== undefined ? { for_min: r.for_min } : {}),
    ...(r.way_hint !== undefined ? { way_hint: r.way_hint } : {}),
    ...showsOf(r),
  });
  // A learned state for the step (none when the journal is not there or cannot be read: the step check works as before)
  const showsOf = (r: MissionStepRow): { done_shows?: LearnedShows[] } => {
    if (!deps.learnedShows || isCleanupStep(r.instruction)) return {};
    try {
      const shows = deps.learnedShows(r.app_origin ?? r.app_id ?? "", { instruction: r.instruction, ...(r.goal !== undefined ? { goal: r.goal } : {}), ...(r.done_when !== undefined ? { done_when: r.done_when } : {}) });
      return shows.length > 0 ? { done_shows: shows } : {};
    } catch {
      return {};
    }
  };
  const missionName = missionNameField(mission as never, mission_id);
  const create = async (title: string, body: Record<string, unknown>, assignee: string, key: string, app_origin: string, parents: string[] = []) =>
    deps.tasks.create({ idempotency_key: key, title, body: JSON.stringify({ ...missionName, ...body }), assignee, mission_id, app: appRecord(appFor(mission.apps, app_origin), app_origin), ...(parents.length > 0 ? { parents } : {}) });

  const taskOf = new Map<number, { task_id: string; created: boolean }>();
  const cleaned = new Set<string>();
  const lastCardOn = new Map<string, string>();
  for (const row of cardRows ?? []) {
    if (isCleanupStep(row.instruction)) continue;
    const trust = trustOf(row.assignee);
    const card: MissionCard = { ...row.card, ...(typeof trust.mode === "string" ? { mode: trust.mode as MissionCard["mode"] } : {}), plan_approved: trust.plan_approved === true };
    const app_origin = row.app_origin ?? row.app_id ?? "";
    // the minion checks the card against the task's app and body.apps (card_loop.ts cardFor): the other apps of the card ride here
    const apps = card.apps.length > 1 ? { apps: card.apps.map((a) => appRecord(appFor(mission.apps, a.origin ?? a.app_id), a.origin ?? a.app_id)) } : {};
    const waitsFor = [...(row.after ?? []).map((n) => taskOf.get(n)?.task_id), lastCardOn.get(row.assignee)];
    const res = await create(row.instruction, { mission_id, app_origin, instruction: row.instruction, card, ...apps, ...trust }, row.assignee, stepKey(mission_id, `c${row.step_no}`, run), app_origin, [...new Set(waitsFor.filter((id): id is string => !!id))]);
    taskOf.set(row.step_no, { task_id: res.task.task_id, created: res.created });
    lastCardOn.set(row.assignee, res.task.task_id);
  }
  // What a clean-up on a machine waits for: its last card, and the last card of every capability, which may have landed there.
  const cleanupAfter = (assignee: string): string[] => [...lastCardOn].filter(([on]) => on === assignee || on.startsWith("capability:") || assignee.startsWith("capability:")).map(([, id]) => id);
  if (cardRows) {
    for (const row of cardRows.filter((r) => isCleanupStep(r.instruction))) {
      cleaned.add(row.assignee);
      const app_origin = row.app_origin ?? row.app_id ?? "";
      const res = await create(row.instruction, { mission_id, app_origin, instruction: row.instruction, cleanup: true, ...trustOf(row.assignee) }, row.assignee, stepKey(mission_id, `c${row.step_no}`, run), app_origin, cleanupAfter(row.assignee));
      taskOf.set(row.step_no, { task_id: res.task.task_id, created: res.created });
    }
  }
  for (const [assignee, list] of cardRows ? [] : groups) {
    const first = list[0]!;
    const lead = list.find((r) => !isCleanupStep(r.instruction)) ?? first;
    const app_origin = lead.app_origin ?? lead.app_id ?? "";
    const hasCleanup = list.some((r) => isCleanupStep(r.instruction));
    const hasWork = list.some((r) => !isCleanupStep(r.instruction));
    if (hasCleanup) cleaned.add(assignee);
    const key = stepKey(mission_id, Math.min(...list.map((r) => r.step_no)), run);
    const hasMeta = list.some(
      (r) =>
        r.goal !== undefined ||
        r.done_when !== undefined ||
        r.kind !== undefined ||
        r.every_s !== undefined ||
        r.for_min !== undefined ||
        r.way_hint !== undefined,
    );
    const metaField = hasMeta ? { steps_meta: list.map(stepMetaOf) } : {};
    let res;
    if (list.length === 1) {
      res = await create(
        `${mission_id} step ${first.step_no}: ${first.instruction.slice(0, 80)}`,
        { mission_id, app_origin, instruction: first.instruction, ...metaField, ...(isCleanupStep(first.instruction) ? { cleanup: true } : {}), ...trustOf(assignee) },
        assignee,
        key,
        app_origin,
      );
    } else {
      const steps = list.map((r) => r.instruction);
      res = await create(
        `${mission_id} steps ${list.map((r) => r.step_no).sort((a, b) => a - b).join(", ")}: ${first.instruction.slice(0, 60)}`,
        { mission_id, app_origin, instruction: ORDERED_STEPS_INSTRUCTION, steps, ...metaField, ...(hasCleanup && hasWork ? { cleanup_last: true } : {}), ...(hasCleanup && !hasWork ? { cleanup: true } : {}), ...trustOf(assignee) },
        assignee,
        key,
        app_origin,
      );
    }
    for (const r of list) taskOf.set(r.step_no, { task_id: res.task.task_id, created: res.created });
  }
  // A clean-up step the owner wrote also goes to the other machines of the plan (a capability: step may land anywhere, so then
  // every online machine); each closes only the apps THIS mission opened there. Created after every work task: queues are in order.
  const cleanupRow = ordered.find((r) => isCleanupStep(r.instruction));
  if (cleanupRow) {
    for (const assignee of await cleanupMachines(deps, groups, cleaned)) {
      const title = cardRows ? cleanupRow.instruction : `${mission_id} step ${cleanupRow.step_no}: ${cleanupRow.instruction.slice(0, 80)}`;
      const key = `${stepKey(mission_id, cardRows ? `c${cleanupRow.step_no}` : cleanupRow.step_no, run)}/${assignee}`;
      await create(title, { mission_id, app_origin: cleanupRow.app_origin ?? cleanupRow.app_id ?? "", instruction: cleanupRow.instruction, cleanup: true, ...trustOf(assignee) }, assignee, key, cleanupRow.app_origin ?? cleanupRow.app_id ?? "", cardRows ? cleanupAfter(assignee) : []);
    }
  }
  const started: StartedStep[] = ordered.map((r) => ({ step_no: r.step_no, task_id: taskOf.get(r.step_no)!.task_id, created: taskOf.get(r.step_no)!.created }));
  if (mission.state === "planned") {
    const ids = new Map(started.map((s) => [s.step_no, s.task_id]));
    await deps.missions.record("mission_planned", {
      mission_id,
      revision: mission.plan_revision + 1,
      steps: (cardRows ?? ordered).map((r: MissionStepRow & Partial<CardRow>) => ({
        step_no: r.step_no,
        instruction: r.instruction,
        assignee: r.assignee,
        ...(r.app_origin ? { app_origin: r.app_origin } : {}),
        ...(r.app_id ? { app_id: r.app_id } : {}),
        ...(r.goal !== undefined ? { goal: r.goal } : {}),
        ...(r.done_when !== undefined ? { done_when: r.done_when } : {}),
        ...(r.kind !== undefined ? { kind: r.kind } : {}),
        ...(r.every_s !== undefined ? { every_s: r.every_s } : {}),
        ...(r.for_min !== undefined ? { for_min: r.for_min } : {}),
        ...(r.way_hint !== undefined ? { way_hint: r.way_hint } : {}),
        ...(r.card !== undefined ? { card: r.card } : {}),
        ...(r.after !== undefined ? { after: r.after } : {}),
        criterion_refs: r.criterion_refs ?? [],
        task_id: ids.get(r.step_no),
      })),
      by: params.by ?? "overlord",
    });
    await deps.missions.transition({ mission_id, to: "running", reason: "started", by: params.by ?? "overlord" });
    await sayPlan(deps, mission, ordered, params.plan_approved === true);
  }
  return { state: "running", steps: started };
}

export const PLAN_METHODS = ["mission.plan_edit", "mission.start"] as const;

export function fanoutHandlers(deps: FanoutDeps): Record<(typeof PLAN_METHODS)[number], (p: unknown) => Promise<unknown>> {
  return {
    "mission.plan_edit": (p) => planEdit(deps, p as PlanEditParams),
    "mission.start": (p) => missionStart(deps, p as StartParams),
  };
}
