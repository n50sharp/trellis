// A9 mission store: the missions and mission_tasks tables of fleet.db (overlord aux).
// Specification references:
// - specs/009-missions/spec.md design decisions 1 (a mission is data on top of the task queue, rebuilt by replay),
//   2 (an app is a record: an http(s) origin string or {app_id, source, origin|command}) and 8; scenario 1
// - docs/spec/05-design.md section 3.5 (missions, mission_tasks rows)
// - schema/v1/events.json mission_created, mission_planned, mission_state_change
//
// The store only holds rows. projection.ts applies ledger events to it; api.ts appends the event first, then applies.
// It may share the fleet.db handle of the work queue store (TaskStore): its own tables and cursor name never clash.
// v1.3.0 mission cards (docs/v1.3.0/mission-cards-design.md 8.3 "Storage, no schema change"; item MC3): a mission's plan_style
// (steps | cards) is a column of the derived missions table; a card plan row keeps its card and after in spec_json.

import { DatabaseSync, type StatementSync } from "node:sqlite";
import type { MissionCard } from "../card/types.ts";
import type { MissionRole } from "./ui_fields.ts";
import { MISSION_STATES, type MissionState } from "./states.ts";

export const MISSION_PROJECTION = "fleet.missions";

/** How a mission is planned: a step script (the default) or mission cards. */
export type PlanStyle = "steps" | "cards";

/** App record (spec 009 decision 2): a plain http(s) origin means source web. */
export type AppRecord =
  | string
  | { app_id: string; source: "web" | "desktop"; name?: string; origin?: string; command?: string };

export interface TimeWindow {
  from?: string;
  to?: string;
  tz?: string;
}

/** Trust mode (spec 012); null on a mission whose mode was never set (the configured default applies). */
export type TrustMode = "advisor" | "operator" | "supervisor";

/** A resolved SOP as the mode event inlines it. */
export interface ModeSop {
  name: string;
  version: string;
  allow: Array<Record<string, unknown>>;
}

export interface MinionMode {
  mission_id: string;
  minion: string;
  mode: TrustMode;
  sops: ModeSop[];
  set_by: string | null;
  set_at: string;
}

export interface Mission {
  mission_id: string;
  text: string;
  /** Optional human-readable name; absent for missions created without one. */
  name?: string;
  objective: string | null;
  success_criteria: string[];
  scope: string | null;
  area_asset: string | null;
  apps: AppRecord[];
  time_window: TimeWindow | null;
  constraints: string[];
  interests: string[];
  sub_objectives: string[];
  roles: MissionRole[];
  /** The machines the owner picked (a machine's name or node id); every step of the plan goes to one of them. Empty: the planner chooses. */
  machines: string[];
  state: MissionState;
  mode: TrustMode | null;
  sops: ModeSop[];
  mode_by: string | null;
  mode_at: string | null;
  plan_revision: number;
  planned_by: string | null;
  created_by: string | null;
  report_ref: string | null;
  /** Why the mission ended (e.g. "stopped by <login>: ..."); present when set on failed. */
  state_reason?: string;
  /** Why the last planning attempt failed (plain words); cleared when the setup is edited or a plan is saved. */
  plan_error?: string;
  /** "cards": the planner writes mission cards. Absent: a steps mission (the default), read back exactly as before. */
  plan_style?: "cards";
  archived?: boolean;
  archived_at?: string | null;
  archived_by?: string | null;
  created_at: string;
  updated_at: string;
}

export type StepWayHint = "direct" | "agent" | { skill: string; inputs: Record<string, string> };

export interface MissionTask {
  mission_id: string;
  step_no: number;
  /** The task once the step fanned out (mission.start); null while only planned. */
  task_id: string | null;
  assignee: string;
  app_id: string | null;
  app_origin: string | null;
  app: AppRecord | null;
  instruction: string;
  goal?: string;
  done_when?: string;
  kind?: "once" | "watch";
  every_s?: number;
  for_min?: number;
  way_hint?: StepWayHint;
  /** A cards plan only: the mission card this row is (step_no = card_no, instruction = its title). */
  card?: MissionCard;
  /** A cards plan only: the earlier card numbers this card waits for. */
  after?: number[];
}

const BASE_SQL = `
CREATE TABLE IF NOT EXISTS projection_cursor (
  projection TEXT PRIMARY KEY,
  last_seq INTEGER NOT NULL DEFAULT 0
);
-- Durable (not derived): which state moves already have a mission_state_change on the ledger, so a replay never doubles one.
CREATE TABLE IF NOT EXISTS mission_state_ledgered (
  key TEXT PRIMARY KEY
);
`;

const DERIVED_TABLES = ["mission_modes", "mission_tasks", "missions", "mission_seen_events"] as const;

const STATE_CHECK = MISSION_STATES.map((s) => `'${s}'`).join(",");

// Indexes on columns that older databases get from ALTER TABLE: created only after migrateMissions().
const MIGRATED_INDEX_SQL = `
CREATE INDEX IF NOT EXISTS missions_archived ON missions(archived);
`;

const DERIVED_SQL = `
CREATE TABLE IF NOT EXISTS missions (
  mission_id TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  name TEXT,
  objective TEXT,
  success_criteria TEXT NOT NULL DEFAULT '[]',
  scope TEXT,
  area_asset TEXT,
  apps TEXT NOT NULL DEFAULT '[]',
  time_window TEXT,
  constraints TEXT NOT NULL DEFAULT '[]',
  interests TEXT NOT NULL DEFAULT '[]',
  sub_objectives TEXT NOT NULL DEFAULT '[]',
  roles TEXT NOT NULL DEFAULT '[]',
  machines TEXT NOT NULL DEFAULT '[]',
  state TEXT NOT NULL CHECK (state IN (${STATE_CHECK})),
  mode TEXT,
  sops_json TEXT NOT NULL DEFAULT '[]',
  mode_by TEXT,
  mode_at TEXT,
  plan_revision INTEGER NOT NULL DEFAULT 0,
  planned_by TEXT,
  created_by TEXT,
  report_ref TEXT,
  state_reason TEXT,
  plan_error TEXT,
  plan_style TEXT,
  archived INTEGER NOT NULL DEFAULT 0,
  archived_at TEXT,
  archived_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS missions_state ON missions(state);
CREATE TABLE IF NOT EXISTS mission_tasks (
  mission_id TEXT NOT NULL REFERENCES missions(mission_id),
  step_no INTEGER NOT NULL,
  task_id TEXT,
  assignee TEXT NOT NULL,
  app_id TEXT,
  app_origin TEXT,
  app_json TEXT,
  instruction TEXT NOT NULL,
  spec_json TEXT,
  PRIMARY KEY (mission_id, step_no)
);
CREATE INDEX IF NOT EXISTS mission_tasks_task ON mission_tasks(task_id);
CREATE TABLE IF NOT EXISTS mission_modes (
  mission_id TEXT NOT NULL,
  minion TEXT NOT NULL,
  mode TEXT NOT NULL,
  sops_json TEXT NOT NULL DEFAULT '[]',
  set_by TEXT,
  set_at TEXT NOT NULL,
  PRIMARY KEY (mission_id, minion)
);
CREATE TABLE IF NOT EXISTS mission_seen_events (
  event_id TEXT PRIMARY KEY,
  seq INTEGER NOT NULL
);
`;

type Row = Record<string, unknown>;

function json<T>(v: unknown, dflt: T): T {
  return typeof v === "string" ? (JSON.parse(v) as T) : dflt;
}

function strOrNull(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

function toMission(r: Row): Mission {
  return {
    mission_id: String(r.mission_id),
    text: String(r.text),
    ...(typeof r.name === "string" && r.name !== "" ? { name: r.name } : {}),
    objective: strOrNull(r.objective),
    success_criteria: json(r.success_criteria, []),
    scope: strOrNull(r.scope),
    area_asset: strOrNull(r.area_asset),
    apps: json(r.apps, []),
    time_window: json(r.time_window, null),
    constraints: json(r.constraints, []),
    interests: json(r.interests, []),
    sub_objectives: json(r.sub_objectives, []),
    roles: json(r.roles, []),
    machines: json(r.machines, []),
    state: String(r.state) as MissionState,
    mode: (strOrNull(r.mode) as TrustMode | null),
    sops: json(r.sops_json, []),
    mode_by: strOrNull(r.mode_by),
    mode_at: strOrNull(r.mode_at),
    plan_revision: Number(r.plan_revision),
    planned_by: strOrNull(r.planned_by),
    created_by: strOrNull(r.created_by),
    report_ref: strOrNull(r.report_ref),
    ...(typeof r.state_reason === "string" && r.state_reason !== "" ? { state_reason: r.state_reason } : {}),
    ...(typeof r.plan_error === "string" && r.plan_error !== "" ? { plan_error: r.plan_error } : {}),
    ...(r.plan_style === "cards" ? { plan_style: "cards" as const } : {}),
    ...(Number(r.archived) === 1 ? { archived: true } : {}),
    ...(typeof r.archived_at === "string" && r.archived_at !== "" ? { archived_at: r.archived_at } : {}),
    ...(typeof r.archived_by === "string" && r.archived_by !== "" ? { archived_by: r.archived_by } : {}),
    created_at: String(r.created_at),
    updated_at: String(r.updated_at),
  };
}

function toMissionTask(r: Row): MissionTask {
  const spec = json<Record<string, unknown> | null>(r.spec_json, null);
  return {
    mission_id: String(r.mission_id),
    step_no: Number(r.step_no),
    task_id: strOrNull(r.task_id),
    assignee: String(r.assignee),
    app_id: strOrNull(r.app_id),
    app_origin: strOrNull(r.app_origin),
    app: json(r.app_json, null),
    instruction: String(r.instruction),
    ...(typeof spec?.goal === "string" ? { goal: spec.goal } : {}),
    ...(typeof spec?.done_when === "string" ? { done_when: spec.done_when } : {}),
    ...(spec?.kind === "once" || spec?.kind === "watch" ? { kind: spec.kind } : {}),
    ...(typeof spec?.every_s === "number" ? { every_s: spec.every_s } : {}),
    ...(typeof spec?.for_min === "number" ? { for_min: spec.for_min } : {}),
    ...(spec?.way_hint !== undefined ? { way_hint: spec.way_hint as StepWayHint } : {}),
    ...(spec?.card !== undefined ? { card: spec.card as MissionCard } : {}),
    ...(Array.isArray(spec?.after) ? { after: spec.after as number[] } : {}),
  };
}

function toMinionMode(r: Row): MinionMode {
  return {
    mission_id: String(r.mission_id),
    minion: String(r.minion),
    mode: String(r.mode) as TrustMode,
    sops: json(r.sops_json, []),
    set_by: strOrNull(r.set_by),
    set_at: String(r.set_at),
  };
}

/** The setup fields a mission_updated can change (a key left out stays as it is). */
export interface MissionEdit {
  text?: string;
  name?: string;
  objective?: string;
  scope?: string;
  success_criteria?: string[];
  apps?: AppRecord[];
  time_window?: TimeWindow | null;
  constraints?: string[];
  interests?: string[];
  sub_objectives?: string[];
  roles?: MissionRole[];
  machines?: string[];
  /** "" clears the note. */
  plan_error?: string;
  plan_style?: PlanStyle;
  toDraft?: boolean;
}

export interface NewMissionRow {
  mission_id: string;
  text: string;
  name?: string;
  objective?: string;
  success_criteria?: string[];
  scope?: string;
  area_asset?: string;
  apps?: AppRecord[];
  time_window?: TimeWindow;
  constraints?: string[];
  interests?: string[];
  sub_objectives?: string[];
  roles?: MissionRole[];
  machines?: string[];
  plan_style?: PlanStyle;
  created_by?: string;
  at: string;
}

export class MissionStore {
  readonly db: DatabaseSync;
  private readonly owned: boolean;
  private readonly cache = new Map<string, StatementSync>();

  constructor(target: string | DatabaseSync) {
    if (typeof target === "string") {
      this.db = new DatabaseSync(target);
      this.owned = true;
    } else {
      this.db = target;
      this.owned = false;
    }
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON;");
    this.db.exec(BASE_SQL);
    this.db.exec(DERIVED_SQL);
    this.migrateMissions();
  }

  /** Idempotent: add columns missing from an older missions table, then the indexes that need them. */
  private migrateMissions(): void {
    const cols = (this.db.prepare("PRAGMA table_info(missions)").all() as Row[]).map((c) => String(c.name));
    for (const [c, ddl] of [
      ["name", "TEXT"],
      ["state_reason", "TEXT"],
      ["plan_error", "TEXT"],
      ["plan_style", "TEXT"],
      ["sub_objectives", "TEXT NOT NULL DEFAULT '[]'"],
      ["roles", "TEXT NOT NULL DEFAULT '[]'"],
      ["machines", "TEXT NOT NULL DEFAULT '[]'"],
      ["mode", "TEXT"],
      ["sops_json", "TEXT NOT NULL DEFAULT '[]'"],
      ["mode_by", "TEXT"],
      ["mode_at", "TEXT"],
      ["archived", "INTEGER NOT NULL DEFAULT 0"],
      ["archived_at", "TEXT"],
      ["archived_by", "TEXT"],
    ] as const) {
      if (!cols.includes(c)) this.db.exec(`ALTER TABLE missions ADD COLUMN ${c} ${ddl}`);
    }
    const taskCols = (this.db.prepare("PRAGMA table_info(mission_tasks)").all() as Row[]).map((c) => String(c.name));
    if (!taskCols.includes("spec_json")) this.db.exec("ALTER TABLE mission_tasks ADD COLUMN spec_json TEXT");
    this.db.exec(MIGRATED_INDEX_SQL);
  }

  close(): void {
    this.cache.clear();
    if (this.owned) this.db.close();
  }

  stmt(sql: string): StatementSync {
    let s = this.cache.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      this.cache.set(sql, s);
    }
    return s;
  }

  tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  /** Drop and recreate the derived tables and reset the cursor (rebuild). */
  resetDerived(): void {
    this.cache.clear();
    for (const t of DERIVED_TABLES) this.db.exec(`DROP TABLE IF EXISTS ${t}`);
    this.db.exec(DERIVED_SQL);
    this.migrateMissions();
    this.setCursor(0);
  }

  cursor(): number {
    const r = this.stmt("SELECT last_seq FROM projection_cursor WHERE projection = ?").get(MISSION_PROJECTION) as Row | undefined;
    return r ? Number(r.last_seq) : 0;
  }

  setCursor(seq: number): void {
    this.stmt(
      "INSERT INTO projection_cursor(projection, last_seq) VALUES (?, ?) ON CONFLICT(projection) DO UPDATE SET last_seq = excluded.last_seq",
    ).run(MISSION_PROJECTION, seq);
  }

  // --- reads ---------------------------------------------------------------------------------------------------------

  get(missionId: string): Mission | null {
    const r = this.stmt("SELECT * FROM missions WHERE mission_id = ?").get(missionId) as Row | undefined;
    return r ? toMission(r) : null;
  }

  list(filter: { state?: MissionState; includeArchived?: boolean } = {}): Mission[] {
    const includeArchived = filter.includeArchived === true;
    const rows = filter.state
      ? includeArchived
        ? this.stmt("SELECT * FROM missions WHERE state = ? ORDER BY created_at, mission_id").all(filter.state)
        : this.stmt("SELECT * FROM missions WHERE state = ? AND archived = 0 ORDER BY created_at, mission_id").all(filter.state)
      : includeArchived
        ? this.stmt("SELECT * FROM missions ORDER BY created_at, mission_id").all()
        : this.stmt("SELECT * FROM missions WHERE archived = 0 ORDER BY created_at, mission_id").all();
    return (rows as Row[]).map(toMission);
  }

  tasks(missionId: string): MissionTask[] {
    return (this.stmt("SELECT * FROM mission_tasks WHERE mission_id = ? ORDER BY step_no").all(missionId) as Row[]).map(toMissionTask);
  }

  /** Per-minion overrides of a mission. */
  minionModes(missionId: string): MinionMode[] {
    return (this.stmt("SELECT * FROM mission_modes WHERE mission_id = ? ORDER BY minion").all(missionId) as Row[]).map(toMinionMode);
  }

  seen(eventId: string): boolean {
    return this.stmt("SELECT 1 FROM mission_seen_events WHERE event_id = ?").get(eventId) !== undefined;
  }

  /** Every derived row in a stable order (rebuild equality checks, debugging). */
  dump(): Record<string, Row[]> {
    const order: Record<string, string> = { missions: "mission_id", mission_tasks: "mission_id, step_no", mission_modes: "mission_id, minion" };
    const out: Record<string, Row[]> = {};
    for (const [t, o] of Object.entries(order)) {
      out[t] = (this.db.prepare(`SELECT * FROM ${t} ORDER BY ${o}`).all() as Row[]).map((r) => ({ ...r }));
    }
    return out;
  }

  // --- writes (projection only) --------------------------------------------------------------------------------------

  insertMission(m: NewMissionRow): void {
    this.stmt(
      `INSERT INTO missions(mission_id, text, name, objective, success_criteria, scope, area_asset, apps, time_window, constraints,
         interests, sub_objectives, roles, machines, plan_style, state, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?)`,
    ).run(
      m.mission_id,
      m.text,
      m.name ?? null,
      m.objective ?? null,
      JSON.stringify(m.success_criteria ?? []),
      m.scope ?? null,
      m.area_asset ?? null,
      JSON.stringify(m.apps ?? []),
      m.time_window ? JSON.stringify(m.time_window) : null,
      JSON.stringify(m.constraints ?? []),
      JSON.stringify(m.interests ?? []),
      JSON.stringify(m.sub_objectives ?? []),
      JSON.stringify(m.roles ?? []),
      JSON.stringify(m.machines ?? []),
      m.plan_style === "cards" ? "cards" : null,
      m.created_by ?? null,
      m.at,
      m.at,
    );
  }

  setState(missionId: string, state: MissionState, at: string, reason: string | null = null): void {
    this.stmt("UPDATE missions SET state = ?, state_reason = ?, updated_at = ? WHERE mission_id = ?").run(state, reason, at, missionId);
  }

  /**
   * Edit a mission's setup (mission_updated). Only the keys present in `f` change; `toDraft` moves a planned mission
   * back to draft; `plan_error` null clears the note. The plan revision and its steps stay until the next plan replaces them.
   */
  updateMission(missionId: string, f: MissionEdit, at: string): void {
    const sets: string[] = [];
    const vals: Array<string | number | null> = [];
    const put = (col: string, v: string | number | null) => {
      sets.push(`${col} = ?`);
      vals.push(v);
    };
    if (f.text !== undefined) put("text", f.text);
    if (f.name !== undefined) put("name", f.name === "" ? null : f.name);
    if (f.objective !== undefined) put("objective", f.objective);
    if (f.scope !== undefined) put("scope", f.scope);
    for (const k of ["success_criteria", "apps", "constraints", "interests", "sub_objectives", "roles", "machines"] as const) {
      if (f[k] !== undefined) put(k, JSON.stringify(f[k]));
    }
    if (f.time_window !== undefined) put("time_window", f.time_window ? JSON.stringify(f.time_window) : null);
    if (f.plan_error !== undefined) put("plan_error", f.plan_error === "" ? null : f.plan_error);
    // steps is the default: stored as NULL, so a steps mission's row is the same as before plan_style existed
    if (f.plan_style !== undefined) put("plan_style", f.plan_style === "cards" ? "cards" : null);
    if (f.toDraft) put("state", "draft");
    put("updated_at", at);
    this.db.prepare(`UPDATE missions SET ${sets.join(", ")} WHERE mission_id = ?`).run(...vals, missionId);
  }

  setArchived(missionId: string, archived: boolean, by: string | null, at: string): void {
    this.stmt(
      "UPDATE missions SET archived = ?, archived_at = ?, archived_by = ?, updated_at = ? WHERE mission_id = ?",
    ).run(archived ? 1 : 0, archived ? at : null, archived ? by : null, at, missionId);
  }

  /** Remove a mission and everything derived for it (plan steps, modes). The ledger keeps its events and a mission_deleted marker. */
  deleteMission(missionId: string): void {
    this.stmt("DELETE FROM mission_tasks WHERE mission_id = ?").run(missionId);
    this.stmt("DELETE FROM mission_modes WHERE mission_id = ?").run(missionId);
    this.stmt("DELETE FROM missions WHERE mission_id = ?").run(missionId);
  }

  /** Replace the mission's planned steps with a new plan revision. */
  setPlan(missionId: string, revision: number, plannedBy: string | null, steps: Omit<MissionTask, "mission_id">[], at: string): void {
    this.stmt("UPDATE missions SET plan_revision = ?, planned_by = ?, updated_at = ? WHERE mission_id = ?").run(
      revision,
      plannedBy,
      at,
      missionId,
    );
    this.stmt("DELETE FROM mission_tasks WHERE mission_id = ?").run(missionId);
    const ins = this.stmt(
      `INSERT INTO mission_tasks(mission_id, step_no, task_id, assignee, app_id, app_origin, app_json, instruction, spec_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const s of steps) {
      const spec: Record<string, unknown> = {};
      if (s.goal !== undefined) spec.goal = s.goal;
      if (s.done_when !== undefined) spec.done_when = s.done_when;
      if (s.kind !== undefined) spec.kind = s.kind;
      if (s.every_s !== undefined) spec.every_s = s.every_s;
      if (s.for_min !== undefined) spec.for_min = s.for_min;
      if (s.way_hint !== undefined) spec.way_hint = s.way_hint;
      if (s.card !== undefined) spec.card = s.card;
      if (s.after !== undefined) spec.after = s.after;
      ins.run(
        missionId,
        s.step_no,
        s.task_id,
        s.assignee,
        s.app_id,
        s.app_origin,
        s.app ? JSON.stringify(s.app) : null,
        s.instruction,
        Object.keys(spec).length > 0 ? JSON.stringify(spec) : null,
      );
    }
  }

  setMissionMode(missionId: string, mode: TrustMode, sops: ModeSop[], by: string | null, at: string): void {
    this.stmt("UPDATE missions SET mode = ?, sops_json = ?, mode_by = ?, mode_at = ?, updated_at = ? WHERE mission_id = ?").run(
      mode,
      JSON.stringify(sops),
      by,
      at,
      at,
      missionId,
    );
  }

  /** mode null removes the minion's override. */
  setMinionMode(missionId: string, minion: string, mode: TrustMode | null, sops: ModeSop[], by: string | null, at: string): void {
    if (mode === null) {
      this.stmt("DELETE FROM mission_modes WHERE mission_id = ? AND minion = ?").run(missionId, minion);
      return;
    }
    this.stmt(
      `INSERT INTO mission_modes(mission_id, minion, mode, sops_json, set_by, set_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(mission_id, minion) DO UPDATE SET mode = excluded.mode, sops_json = excluded.sops_json,
         set_by = excluded.set_by, set_at = excluded.set_at`,
    ).run(missionId, minion, mode, JSON.stringify(sops), by, at);
  }

  markSeen(eventId: string, seq: number): void {
    this.stmt("INSERT OR IGNORE INTO mission_seen_events(event_id, seq) VALUES (?, ?)").run(eventId, seq);
  }
}
