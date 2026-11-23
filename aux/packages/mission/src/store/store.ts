// A9 mission store: the missions and mission_tasks tables of fleet.db (overlord aux, T102).
// Specification references:
// - specs/009-missions/spec.md design decisions 1 (a mission is data on top of the E31 queue, rebuilt by replay),
//   2 (an app is a record: an http(s) origin string or {app_id, source, origin|command}) and 8; scenario 1
// - docs/spec/05-design.md section 3.5 (missions, mission_tasks rows)
// - schema/v1/events.json mission_created, mission_planned, mission_state_change
//
// The store only holds rows. projection.ts applies ledger events to it; api.ts appends the event first, then applies.
// It may share the fleet.db handle of the work queue store (TaskStore): its own tables and cursor name never clash.

import { DatabaseSync, type StatementSync } from "node:sqlite";
import { MISSION_STATES, type MissionState } from "./states.ts";

export const MISSION_PROJECTION = "fleet.missions";

/** App record (spec 009 decision 2): a plain http(s) origin means source web. */
export type AppRecord =
  | string
  | { app_id: string; source: "web" | "desktop"; name?: string; origin?: string; command?: string };

export interface TimeWindow {
  from?: string;
  to?: string;
  tz?: string;
}

export interface Mission {
  mission_id: string;
  text: string;
  objective: string | null;
  success_criteria: string[];
  scope: string | null;
  area_asset: string | null;
  apps: AppRecord[];
  time_window: TimeWindow | null;
  constraints: string[];
  interests: string[];
  state: MissionState;
  plan_revision: number;
  planned_by: string | null;
  created_by: string | null;
  report_ref: string | null;
  created_at: string;
  updated_at: string;
}

export interface MissionTask {
  mission_id: string;
  step_no: number;
  /** The E31 task once the step fanned out (mission.start); null while only planned. */
  task_id: string | null;
  assignee: string;
  app_id: string | null;
  app_origin: string | null;
  app: AppRecord | null;
  instruction: string;
}

const BASE_SQL = `
CREATE TABLE IF NOT EXISTS projection_cursor (
  projection TEXT PRIMARY KEY,
  last_seq INTEGER NOT NULL DEFAULT 0
);
`;

const DERIVED_TABLES = ["mission_tasks", "missions", "mission_seen_events"] as const;

const STATE_CHECK = MISSION_STATES.map((s) => `'${s}'`).join(",");

const DERIVED_SQL = `
CREATE TABLE IF NOT EXISTS missions (
  mission_id TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  objective TEXT,
  success_criteria TEXT NOT NULL DEFAULT '[]',
  scope TEXT,
  area_asset TEXT,
  apps TEXT NOT NULL DEFAULT '[]',
  time_window TEXT,
  constraints TEXT NOT NULL DEFAULT '[]',
  interests TEXT NOT NULL DEFAULT '[]',
  state TEXT NOT NULL CHECK (state IN (${STATE_CHECK})),
  plan_revision INTEGER NOT NULL DEFAULT 0,
  planned_by TEXT,
  created_by TEXT,
  report_ref TEXT,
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
  PRIMARY KEY (mission_id, step_no)
);
CREATE INDEX IF NOT EXISTS mission_tasks_task ON mission_tasks(task_id);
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
    objective: strOrNull(r.objective),
    success_criteria: json(r.success_criteria, []),
    scope: strOrNull(r.scope),
    area_asset: strOrNull(r.area_asset),
    apps: json(r.apps, []),
    time_window: json(r.time_window, null),
    constraints: json(r.constraints, []),
    interests: json(r.interests, []),
    state: String(r.state) as MissionState,
    plan_revision: Number(r.plan_revision),
    planned_by: strOrNull(r.planned_by),
    created_by: strOrNull(r.created_by),
    report_ref: strOrNull(r.report_ref),
    created_at: String(r.created_at),
    updated_at: String(r.updated_at),
  };
}

function toMissionTask(r: Row): MissionTask {
  return {
    mission_id: String(r.mission_id),
    step_no: Number(r.step_no),
    task_id: strOrNull(r.task_id),
    assignee: String(r.assignee),
    app_id: strOrNull(r.app_id),
    app_origin: strOrNull(r.app_origin),
    app: json(r.app_json, null),
    instruction: String(r.instruction),
  };
}

export interface NewMissionRow {
  mission_id: string;
  text: string;
  objective?: string;
  success_criteria?: string[];
  scope?: string;
  area_asset?: string;
  apps?: AppRecord[];
  time_window?: TimeWindow;
  constraints?: string[];
  interests?: string[];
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

  list(filter: { state?: MissionState } = {}): Mission[] {
    const rows = filter.state
      ? this.stmt("SELECT * FROM missions WHERE state = ? ORDER BY created_at, mission_id").all(filter.state)
      : this.stmt("SELECT * FROM missions ORDER BY created_at, mission_id").all();
    return (rows as Row[]).map(toMission);
  }

  tasks(missionId: string): MissionTask[] {
    return (this.stmt("SELECT * FROM mission_tasks WHERE mission_id = ? ORDER BY step_no").all(missionId) as Row[]).map(toMissionTask);
  }

  seen(eventId: string): boolean {
    return this.stmt("SELECT 1 FROM mission_seen_events WHERE event_id = ?").get(eventId) !== undefined;
  }

  /** Every derived row in a stable order (rebuild equality checks, debugging). */
  dump(): Record<string, Row[]> {
    const order: Record<string, string> = { missions: "mission_id", mission_tasks: "mission_id, step_no" };
    const out: Record<string, Row[]> = {};
    for (const [t, o] of Object.entries(order)) {
      out[t] = (this.db.prepare(`SELECT * FROM ${t} ORDER BY ${o}`).all() as Row[]).map((r) => ({ ...r }));
    }
    return out;
  }

  // --- writes (projection only) --------------------------------------------------------------------------------------

  insertMission(m: NewMissionRow): void {
    this.stmt(
      `INSERT INTO missions(mission_id, text, objective, success_criteria, scope, area_asset, apps, time_window, constraints,
         interests, state, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?)`,
    ).run(
      m.mission_id,
      m.text,
      m.objective ?? null,
      JSON.stringify(m.success_criteria ?? []),
      m.scope ?? null,
      m.area_asset ?? null,
      JSON.stringify(m.apps ?? []),
      m.time_window ? JSON.stringify(m.time_window) : null,
      JSON.stringify(m.constraints ?? []),
      JSON.stringify(m.interests ?? []),
      m.created_by ?? null,
      m.at,
      m.at,
    );
  }

  setState(missionId: string, state: MissionState, at: string): void {
    this.stmt("UPDATE missions SET state = ?, updated_at = ? WHERE mission_id = ?").run(state, at, missionId);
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
      `INSERT INTO mission_tasks(mission_id, step_no, task_id, assignee, app_id, app_origin, app_json, instruction)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const s of steps) {
      ins.run(missionId, s.step_no, s.task_id, s.assignee, s.app_id, s.app_origin, s.app ? JSON.stringify(s.app) : null, s.instruction);
    }
  }

  markSeen(eventId: string, seq: number): void {
    this.stmt("INSERT OR IGNORE INTO mission_seen_events(event_id, seq) VALUES (?, ?)").run(eventId, seq);
  }
}
