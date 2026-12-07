// T104 step 1: the overlord aux tool `mission.plan {mission_id}` (specs/009-missions/spec.md design decision 4,
// scenario 1; plan.md D2). It returns the parsed mission fields and the online minions with their capabilities and
// pane apps (from core fleet.status), the context the overlord planning turn (turn.ts) plans against.
// Apps are records (decision 2): nothing here names a specific app.
//
// The mission store (T102, store/api.ts `Missions`) and the E31 queue (`FleetTasks`) are injected through the small
// structural ports below, so this module depends on neither implementation.

import { ownerChangesOf } from "./owner_change.ts";
import type { AppLessons } from "../learn/plan_journal_words.ts";

/** App record (spec 009 decision 2): a plain http(s) origin string means source web. */
export type AppRecord =
  | string
  | { app_id: string; source: "web" | "desktop"; name?: string; origin?: string; command?: string };

/** The mission row as the T102 store returns it (fields this module reads). */
export interface MissionRecord {
  mission_id: string;
  text?: string;
  objective: string | null;
  success_criteria: string[];
  scope?: string | null;
  sub_objectives?: string[];
  roles?: { name: string; does: string }[];
  /** R113m: the machines the owner picked (name or node id). */
  machines?: string[];
  apps: AppRecord[];
  time_window?: { from?: string; to?: string; tz?: string } | null;
  constraints: string[];
  interests?: string[];
  state: string;
  plan_revision: number;
}

/** A planned step row (T102 mission_tasks). */
export interface MissionStepRow {
  step_no: number;
  task_id: string | null;
  assignee: string;
  app_origin: string | null;
  app_id?: string | null;
  instruction: string;
  criterion_refs?: number[];
  goal?: string;
  done_when?: string;
  kind?: "once" | "watch";
  every_s?: number;
  for_min?: number;
  way_hint?: "direct" | "agent" | { skill: string; inputs: Record<string, string> };
}

/** What plan/ needs from the T102 mission store (`Missions` fits). */
export interface MissionsPort {
  get(p: { mission_id: string }): { mission: MissionRecord; tasks: MissionStepRow[] };
  transition(p: { mission_id: string; to: string; reason?: string; by?: string }): Promise<unknown>;
  record(kind: "mission_planned" | "mission_updated", payload: Record<string, unknown>): Promise<unknown>;
  /** D28: says a line in the mission's Agent Chat history (the real store has it; a test double may not). */
  say?(mission_id: string, text: string): Promise<unknown>;
}

/** core fleet.status (schema/v1/core-api.json), the parts read here. */
export type FleetStatusFn = () => Promise<unknown>;

export interface MinionInfo {
  node_id: string;
  name?: string;
  /** R144: every other name the machine goes by (registry name, host name, the Windows host name), so the owner's word for it matches. */
  aliases?: string[];
  capabilities: string[];
  pane_apps: string[];
}

/**
 * R112a: what one app can do on one machine, so the planner learns app abilities from the app's own working skills
 * and feature list (never from a name in the planner). `inputs` are the skill's blanks, e.g. ["place"] for "Go to [place]".
 */
export interface AppAbilities {
  /** The app's origin or app id, as a step's app_origin names it. */
  app: string;
  /** The machine these skills work on (absent: any machine the app is on). */
  node_id?: string;
  skills: AppSkill[];
  features: string[];
}

/**
 * One skill of an app on a machine, as the planner reads it. R140: everything the planner needs to choose it: what it does (goal, the
 * app's own words), its inputs with an example value, how it works (the app's command / an address change / clicks on the page) and what a
 * command answers. Only skills whose test run passed on that machine are given (abilities.ts).
 */
export interface AppSkill {
  name: string;
  inputs: string[];
  goal: string;
  command?: AppCommand;
  /** R140: how a run does it: the app's own command, an address change (the view moves), or clicks on the page. */
  way?: "command" | "address" | "clicks";
  /** R140: an example value per input, as the skill was learned with ("place": "Changi"). */
  examples?: Record<string, string>;
}

/** D109c: a skill that is the app's own command (its tool): what it takes and what it answers. */
export interface AppCommand {
  tool: string;
  /** Dotted argument names, for example "area.lat". */
  inputs: string[];
  /** False when it changes something, so it asks the owner first. */
  reads_only: boolean;
  /** Top-level inputs whose learned argument was a number (the tool takes a number there); absent: not said (an older machine), none checked. */
  numbers?: string[];
  /** Field names its answer had. */
  answers?: string[];
}

/** The mission.plan tool result. */
export interface PlanContext {
  /** R122: the run number of a rerun (2 and up); absent for the first run. */
  run?: number;
  mission: {
    mission_id: string;
    objective: string;
    success_criteria: string[];
    scope: string | null;
    apps: AppRecord[];
    time_window: { from?: string; to?: string; tz?: string } | null;
    constraints: string[];
    interests: string[];
    sub_objectives?: string[];
    roles?: Array<{ name: string; does: string }>;
    /** R113m: the machines the owner picked (name or node id); absent or empty: the planner chooses. */
    machines?: string[];
    state: string;
    plan_revision: number;
  };
  /** The app_origin values a step may use: web origins and desktop app ids. */
  allowed_apps: string[];
  minions: MinionInfo[];
  /** R112a: per app (on the target machine), its working skills and feature list. Empty when none is known. */
  app_abilities?: AppAbilities[];
  /** v1.0.11: the owner watches the app while it runs (absent: the mission's words decide, turn.ts watchedMission). */
  watched?: boolean;
  /** R158: what earlier missions taught the planner about these apps (learn/plan_journal.ts), per app. */
  planner_lessons?: AppLessons[];
  /** R170: what the owner changed in the plan (their Change words, in order), read from the mission's text; the top instruction of the plan. */
  owner_changes?: string[];
  /** R171 (R170's chat part): what the owner told the agent in Agent Chat with this mission selected (instructions, oldest first); said with the changes. */
  owner_notes?: string[];
}

/** Normalised http(s) origin, or null when `s` is not one. */
export function originOf(s: string): string | null {
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin : null;
  } catch {
    return null;
  }
}

/** The app_origin values allowed for a mission: each web app's origin and each record's app_id. */
export function allowedApps(apps: AppRecord[]): string[] {
  const out = new Set<string>();
  for (const a of apps) {
    if (typeof a === "string") {
      const o = originOf(a);
      if (o) out.add(o);
      continue;
    }
    if (a.origin) {
      const o = originOf(a.origin);
      if (o) out.add(o);
    }
    if (a.app_id) out.add(a.app_id);
  }
  return [...out];
}

/** The app record a step's app_origin selects, or undefined when it is not one of the mission's apps. */
export function appFor(apps: AppRecord[], app_origin: string): AppRecord | undefined {
  const o = originOf(app_origin);
  return apps.find((a) =>
    typeof a === "string" ? o !== null && originOf(a) === o : a.app_id === app_origin || (o !== null && !!a.origin && originOf(a.origin) === o),
  );
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

/**
 * Online minions from a fleet.status result: `nodes` (registry rows) joined with `health` (heartbeat states).
 * A node is online when its registry row is active and its heartbeat state is not offline/lost. Capabilities and
 * pane apps are read from the node row or its heartbeat info when the node reports them (empty otherwise).
 */
export function onlineMinions(status: unknown): MinionInfo[] {
  const s = (status ?? {}) as Record<string, unknown>;
  const nodes = Array.isArray(s.nodes) ? (s.nodes as Record<string, unknown>[]) : [];
  const health = new Map<string, Record<string, unknown>>();
  for (const h of Array.isArray(s.health) ? (s.health as Record<string, unknown>[]) : []) {
    if (typeof h?.node_id === "string") health.set(h.node_id, h);
  }
  const out: MinionInfo[] = [];
  for (const n of nodes) {
    if (typeof n?.node_id !== "string") continue;
    if (typeof n.state === "string" && n.state !== "active") continue;
    // Only nodes granted the `work` scope may be planned onto or sent tasks (a node without it refuses task.assign).
    // A row with no `scopes` field at all is an older registry shape (real rows always carry the defaults): not filtered.
    if (Array.isArray(n.scopes) && !strings(n.scopes).includes("work")) continue;
    const h = health.get(n.node_id);
    const hs = typeof h?.state === "string" ? h.state : "online";
    if (hs === "offline" || hs === "lost" || hs === "dead") continue;
    const info = (h?.info ?? {}) as Record<string, unknown>;
    const caps = strings(n.capabilities ?? info.capabilities);
    const hostCap = caps.find((c) => c.startsWith("host:"))?.slice("host:".length);
    const name =
      (typeof n.name === "string" && n.name) ||
      (typeof n.host === "string" && n.host) ||
      (typeof info.name === "string" && info.name) ||
      (typeof info.host === "string" && info.host) ||
      hostCap ||
      undefined;
    const aliases = [...new Set([n.name, n.host, info.name, info.host, hostCap].filter((x): x is string => typeof x === "string" && x.trim() !== "" && x !== name))];
    out.push({
      node_id: n.node_id,
      ...(name ? { name } : {}),
      ...(aliases.length ? { aliases } : {}),
      capabilities: caps,
      pane_apps: strings(n.pane_apps ?? info.pane_apps),
    });
  }
  return out;
}

export interface PlanToolDeps {
  missions: MissionsPort;
  fleetStatus: FleetStatusFn;
  /** R112a: the working skills and feature list of the mission's apps on the online machines (optional; planning works without). */
  appAbilities?: (p: { apps: AppRecord[]; minions: MinionInfo[]; mission_id?: string }) => Promise<AppAbilities[]> | AppAbilities[];
  /** R122: which run of the mission this is (1 = the first; each set-up-again adds one). Plans a rerun with the last run's skills, and keys its tasks apart. */
  runOf?(mission_id: string): number;
  /** R158: the planner's own lessons for the mission's apps (the overlord's planner journal); planning works without. */
  plannerLessons?(apps: string[]): AppLessons[];
  /** R171: the owner's Agent Chat instructions for this mission (owner_change.ts ownerChatNotes); planning works without. */
  ownerNotes?(mission_id: string): string[];
  /** R171: keeps the owner's changes and chat instructions as owner lessons of the mission's apps (the planner journal); optional. */
  rememberOwner?(apps: string[], said: { changes: string[]; notes: string[] }): unknown;
}

/** mission.plan {mission_id}: the planning context for one mission. */
export async function missionPlan(deps: PlanToolDeps, params: { mission_id: string }): Promise<PlanContext> {
  const id = params?.mission_id;
  if (typeof id !== "string" || id === "") throw new Error("mission_id is required");
  const { mission: m } = deps.missions.get({ mission_id: id });
  const minions = onlineMinions(await deps.fleetStatus());
  let app_abilities: AppAbilities[] = [];
  try {
    app_abilities = (await deps.appAbilities?.({ apps: m.apps ?? [], minions, mission_id: id })) ?? [];
  } catch {
    /* a skills store that is down must not stop planning: the planner then plans without skill names */
  }
  let planner_lessons: AppLessons[] = [];
  try {
    planner_lessons = (deps.plannerLessons?.(allowedApps(m.apps ?? [])) ?? []).filter((a) => a.lessons.length > 0);
  } catch {
    /* a journal that cannot be read must not stop planning */
  }
  let owner_notes: string[] = [];
  try {
    owner_notes = (deps.ownerNotes?.(id) ?? []).filter((n) => typeof n === "string" && n.trim() !== "");
  } catch {
    /* a chat history that cannot be read must not stop planning */
  }
  return {
    mission: {
      mission_id: m.mission_id,
      objective: m.objective ?? m.text ?? "",
      success_criteria: m.success_criteria ?? [],
      scope: m.scope ?? null,
      apps: m.apps ?? [],
      time_window: m.time_window ?? null,
      constraints: m.constraints ?? [],
      interests: m.interests ?? [],
      sub_objectives: m.sub_objectives ?? [],
      roles: m.roles ?? [],
      ...(m.machines?.length ? { machines: m.machines } : {}),
      state: m.state,
      plan_revision: m.plan_revision ?? 0,
    },
    allowed_apps: allowedApps(m.apps ?? []),
    minions,
    app_abilities,
    ...((deps.runOf?.(id) ?? 1) > 1 ? { run: deps.runOf!(id) } : {}),
    ...(planner_lessons.length > 0 ? { planner_lessons } : {}),
    // R170: the Change words live in the mission's text; the planner reads the objective, which is a separate field
    ...(ownerChangesOf(m.text).length > 0 ? { owner_changes: ownerChangesOf(m.text) } : {}),
    // R171: the owner's Agent Chat words for this mission reach the planner with the changes
    ...(owner_notes.length > 0 ? { owner_notes } : {}),
  };
}

/** The handler map entry for the overlord aux tool registry. */
export function planToolHandlers(deps: PlanToolDeps): Record<"mission.plan", (p: unknown) => Promise<PlanContext>> {
  return { "mission.plan": (p) => missionPlan(deps, p as { mission_id: string }) };
}
