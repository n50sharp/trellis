// A9 mission projection: missions and mission_tasks rebuilt from ledger events.
// Specification references:
// - specs/009-missions/spec.md design decision 1 (the mission state machine lives in overlord aux, driven by ledger
//   events, rebuilt by replay), decision 2 (an app is a record; a task's app is an origin or a record it carries)
// - schema/v1/events.json mission_created, mission_planned, mission_state_change
// - docs/v1.3.0/mission-cards-design.md 8.3 (item MC3): plan_style on mission_created / mission_updated; a mission_planned step
//   may carry card and after (the step items do not forbid extra fields)
//
// Every row here is derived: apply() is the only writer, rebuild() drops the tables and replays in seq order.

import { canTransition, isMissionState, isStoppedReason } from "./states.ts";
import type { MissionRole } from "./ui_fields.ts";
import type { MissionCard } from "../card/types.ts";
import type { AppRecord, MissionEdit, MissionStore, ModeSop, MissionTask, PlanStyle, StepWayHint, TimeWindow } from "./store.ts";

export { canTransition } from "./states.ts";

export const MISSION_EVENT_KINDS = [
  "mission_created",
  "mission_planned",
  "mission_state_change",
  "mission_mode_set",
  "mission_archived",
  "mission_unarchived",
  "mission_updated",
  "mission_deleted",
] as const;
export type MissionEventKind = (typeof MISSION_EVENT_KINDS)[number];

export function isMissionEventKind(k: unknown): k is MissionEventKind {
  return typeof k === "string" && (MISSION_EVENT_KINDS as readonly string[]).includes(k);
}

/** The part of a ledger event the projection reads (a LedgerEvent from @trellis/aux-sdk fits). */
export interface MissionEvent {
  seq: number;
  event_id: string;
  kind: string;
  ts?: string;
  payload?: unknown;
}

export interface ApplyResult {
  applied: boolean;
  /** Why the event changed nothing (unknown mission, illegal transition, duplicate, not a mission kind, seen). */
  reason?: string;
  mission_id?: string;
}

type P = Record<string, unknown>;

class Reject extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(reason);
    this.reason = reason;
  }
}

function str(p: P, k: string): string | undefined {
  const v = p[k];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string") throw new Reject(`${k} must be a string`);
  return v;
}

function strList(p: P, k: string): string[] | undefined {
  const v = p[k];
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) throw new Reject(`${k} must be a list of strings`);
  return v as string[];
}

/** An app record is a plain http(s) origin, or {app_id, source web|desktop, origin?|command?}. */
export function appProblem(a: unknown): string | null {
  if (typeof a === "string") return /^https?:\/\/[^/\s]+\/?$/.test(a) ? null : `app ${JSON.stringify(a)} is not an http(s) origin`;
  if (a === null || typeof a !== "object" || Array.isArray(a)) return "app must be an origin or an app record";
  const r = a as P;
  if (typeof r.app_id !== "string" || r.app_id === "") return "app record needs app_id";
  if (r.source !== "web" && r.source !== "desktop") return "app record source must be web or desktop";
  if (r.source === "web" && typeof r.origin === "string" && appProblem(r.origin) !== null) return `app ${r.app_id} origin is not http(s)`;
  return null;
}

function apps(p: P): AppRecord[] | undefined {
  const v = p.apps;
  if (v === undefined) return undefined;
  if (!Array.isArray(v)) throw new Reject("apps must be a list");
  for (const a of v) {
    const why = appProblem(a);
    if (why) throw new Reject(why);
  }
  return v as AppRecord[];
}

function planStyle(p: P): PlanStyle | undefined {
  const v = p.plan_style;
  if (v === undefined) return undefined;
  if (v !== "steps" && v !== "cards") throw new Reject("plan_style must be steps or cards");
  return v;
}

/** A card plan row's `after`: whole card numbers (validateCard checked them against the card's place when it was planned). */
function after(st: P): number[] | undefined {
  const v = st.after;
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || !v.every((x) => Number.isInteger(x) && (x as number) >= 1)) throw new Reject("step after must be a list of card numbers");
  return v as number[];
}

function timeWindow(p: P): TimeWindow | undefined {
  const v = p.time_window;
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "object" || Array.isArray(v)) throw new Reject("time_window must be an object");
  return v as TimeWindow;
}

/** One planned step as a mission_tasks row: app_id/app_origin come from the step's app record or its own fields. */
function stepRow(s: unknown): Omit<MissionTask, "mission_id"> {
  if (s === null || typeof s !== "object" || Array.isArray(s)) throw new Reject("step must be an object");
  const st = s as P;
  if (typeof st.step_no !== "number" || !Number.isInteger(st.step_no) || st.step_no < 1) throw new Reject("step_no must be an integer >= 1");
  const instruction = str(st, "instruction");
  const assignee = str(st, "assignee");
  if (!instruction) throw new Reject("step instruction is required");
  if (!assignee || !/^(minion|capability):.+$/.test(assignee)) throw new Reject("step assignee must be minion:<id> or capability:<c>");
  const app = st.app === undefined ? null : (st.app as AppRecord);
  if (app !== null) {
    const why = appProblem(app);
    if (why) throw new Reject(why);
  }
  if (st.card !== undefined && (st.card === null || typeof st.card !== "object" || Array.isArray(st.card))) throw new Reject("step card must be an object");
  const waits = after(st);
  let app_id = str(st, "app_id") ?? null;
  let app_origin = str(st, "app_origin") ?? null;
  if (typeof app === "string") app_origin ??= app;
  else if (app) {
    app_id ??= app.app_id;
    if (app.source === "web" && app.origin) app_origin ??= app.origin;
  }
  return {
    step_no: st.step_no,
    task_id: str(st, "task_id") ?? null,
    assignee,
    app_id,
    app_origin,
    app,
    instruction,
    ...(str(st, "goal") !== undefined ? { goal: str(st, "goal")! } : {}),
    ...(str(st, "done_when") !== undefined ? { done_when: str(st, "done_when")! } : {}),
    ...(st.kind === "once" || st.kind === "watch" ? { kind: st.kind } : {}),
    ...(typeof st.every_s === "number" && Number.isFinite(st.every_s) ? { every_s: st.every_s } : {}),
    ...(typeof st.for_min === "number" && Number.isFinite(st.for_min) ? { for_min: st.for_min } : {}),
    ...(st.way_hint !== undefined ? { way_hint: st.way_hint as StepWayHint } : {}),
    ...(st.card !== undefined ? { card: st.card as MissionCard } : {}),
    ...(waits !== undefined ? { after: waits } : {}),
  };
}

export class MissionProjection {
  readonly store: MissionStore;
  constructor(store: MissionStore) {
    this.store = store;
  }

  /** Apply one ledger event. Non-mission kinds and seen events only move the cursor. Never throws on bad payloads. */
  apply(ev: MissionEvent): ApplyResult {
    if (this.store.seen(ev.event_id)) return { applied: false, reason: "event already applied" };
    return this.store.tx(() => {
      const res = this.applyInner(ev);
      this.store.markSeen(ev.event_id, ev.seq);
      if (ev.seq > this.store.cursor()) this.store.setCursor(ev.seq);
      return res;
    });
  }

  /** What apply() would do with this kind and payload, without changing anything (api.ts checks before append). */
  check(kind: string, payload: unknown): ApplyResult {
    this.store.db.exec("BEGIN IMMEDIATE");
    try {
      return this.applyInner({ seq: 0, event_id: "", kind, payload });
    } finally {
      this.store.db.exec("ROLLBACK");
    }
  }

  /** Drop the derived tables and replay `events` in seq order. */
  rebuild(events: Iterable<MissionEvent>): { applied: number; skipped: number } {
    this.store.resetDerived();
    const sorted = [...events].sort((a, b) => a.seq - b.seq);
    let applied = 0;
    for (const ev of sorted) if (this.apply(ev).applied) applied++;
    return { applied, skipped: sorted.length - applied };
  }

  private applyInner(ev: MissionEvent): ApplyResult {
    if (!isMissionEventKind(ev.kind)) return { applied: false, reason: `not a mission kind: ${ev.kind}` };
    const p = ev.payload;
    if (p === null || typeof p !== "object" || Array.isArray(p)) return { applied: false, reason: "payload must be an object" };
    const payload = p as P;
    const at = typeof payload.at === "string" && payload.at !== "" ? payload.at : (ev.ts ?? "");
    const mission_id = typeof payload.mission_id === "string" ? payload.mission_id : undefined;
    try {
      if (!mission_id) throw new Reject("mission_id is required");
      switch (ev.kind) {
        case "mission_created":
          this.create(mission_id, payload, at);
          break;
        case "mission_planned":
          this.plan(mission_id, payload, at);
          break;
        case "mission_state_change":
          this.change(mission_id, payload, at);
          break;
        case "mission_mode_set":
          this.modeSet(mission_id, payload, at);
          break;
        case "mission_archived":
          this.archive(mission_id, payload, at);
          break;
        case "mission_unarchived":
          this.unarchive(mission_id, payload, at);
          break;
        case "mission_updated":
          this.update(mission_id, payload, at);
          break;
        case "mission_deleted":
          this.remove(mission_id);
          break;
      }
      return { applied: true, mission_id };
    } catch (err) {
      if (err instanceof Reject) return { applied: false, reason: err.reason, ...(mission_id ? { mission_id } : {}) };
      throw err;
    }
  }

  private create(mission_id: string, p: P, at: string): void {
    if (this.store.get(mission_id)) throw new Reject(`mission ${mission_id} already exists`);
    const text = str(p, "text");
    if (!text) throw new Reject("text is required");
    const row = { mission_id, text, at } as Parameters<MissionStore["insertMission"]>[0];
    const name = str(p, "name");
    if (name) row.name = name.trim().slice(0, 80);
    for (const k of ["objective", "scope", "area_asset"] as const) {
      const v = str(p, k);
      if (v !== undefined) row[k] = v;
    }
    for (const k of ["success_criteria", "constraints", "interests", "sub_objectives", "machines"] as const) {
      const v = strList(p, k);
      if (v !== undefined) row[k] = v;
    }
    if (p.roles !== undefined) {
      if (!Array.isArray(p.roles) || !p.roles.every((r) => r && typeof r === "object" && typeof (r as P).name === "string" && typeof (r as P).does === "string")) {
        throw new Reject("roles must be a list of {name, does}");
      }
      row.roles = p.roles as MissionRole[];
    }
    const a = apps(p);
    if (a) row.apps = a;
    const tw = timeWindow(p);
    if (tw) row.time_window = tw;
    const style = planStyle(p);
    if (style) row.plan_style = style;
    const by = str(p, "by");
    if (by) row.created_by = by;
    this.store.insertMission(row);
  }

  private plan(mission_id: string, p: P, at: string): void {
    const m = this.store.get(mission_id);
    if (!m) throw new Reject(`mission ${mission_id} not found`);
    if (m.state === "done" || m.state === "failed") throw new Reject(`cannot plan a ${m.state} mission`);
    const revision = p.revision;
    if (typeof revision !== "number" || !Number.isInteger(revision) || revision < 1) throw new Reject("revision must be an integer >= 1");
    if (revision <= m.plan_revision) throw new Reject(`plan revision ${revision} already applied`);
    if (!Array.isArray(p.steps) || p.steps.length === 0) throw new Reject("steps must be a non-empty list");
    const steps = p.steps.map(stepRow);
    this.store.setPlan(mission_id, revision, str(p, "planned_by") ?? str(p, "by") ?? null, steps, at);
    this.store.updateMission(mission_id, { plan_error: "" }, at);
  }

  private modeSet(mission_id: string, p: P, at: string): void {
    if (!this.store.get(mission_id)) throw new Reject(`mission ${mission_id} not found`);
    const to = p.to ?? null;
    if (to !== null && to !== "advisor" && to !== "operator" && to !== "supervisor") throw new Reject("to must be a mode");
    const sops = p.sops === undefined ? [] : (p.sops as ModeSop[]);
    if (!Array.isArray(sops)) throw new Reject("sops must be a list");
    const by = str(p, "by") ?? null;
    if (p.scope === "minion") {
      const minion = str(p, "minion");
      if (!minion) throw new Reject("minion is required for scope minion");
      this.store.setMinionMode(mission_id, minion, to, sops, by, at);
    } else {
      if (to === null) throw new Reject("a mission mode cannot be removed");
      this.store.setMissionMode(mission_id, to, sops, by, at);
    }
  }

  private change(mission_id: string, p: P, at: string): void {
    const m = this.store.get(mission_id);
    if (!m) throw new Reject(`mission ${mission_id} not found`);
    if (m.archived) throw new Reject(`mission ${mission_id} is archived`);
    const { from, to } = p;
    if (!isMissionState(from) || !isMissionState(to)) throw new Reject("from and to must be mission states");
    if (from !== m.state) throw new Reject(`cannot move from ${from}: mission is ${m.state}`);
    const reason = str(p, "reason") ?? null;
    const resumingStopped = from === "failed" && to === "running" && isStoppedReason(m.state_reason);
    if (!resumingStopped && !canTransition(from, to)) throw new Reject(`cannot move a mission from ${from} to ${to}`);
    this.store.setState(mission_id, to, at, to === "failed" ? reason : null);
  }

  /** Edit a draft or planned mission's setup; a planned mission goes back to draft (its plan stays in the ledger). */
  private update(mission_id: string, p: P, at: string): void {
    const m = this.store.get(mission_id);
    if (!m) throw new Reject(`mission ${mission_id} not found`);
    if (m.archived) throw new Reject(`mission ${mission_id} is archived`);
    if (m.state !== "draft" && m.state !== "planned") throw new Reject(`cannot edit a ${m.state} mission`);
    const f: MissionEdit = {};
    for (const k of ["text", "name", "objective", "scope"] as const) {
      const v = str(p, k);
      if (v !== undefined) f[k] = k === "name" ? v.trim().slice(0, 80) : v;
    }
    if (f.text !== undefined && f.text.trim() === "") throw new Reject("text must not be empty");
    for (const k of ["success_criteria", "constraints", "interests", "sub_objectives", "machines"] as const) {
      const v = strList(p, k);
      if (v !== undefined) f[k] = v;
    }
    if (p.roles !== undefined) {
      if (!Array.isArray(p.roles) || !p.roles.every((r) => r && typeof r === "object" && typeof (r as P).name === "string" && typeof (r as P).does === "string")) {
        throw new Reject("roles must be a list of {name, does}");
      }
      f.roles = p.roles as MissionRole[];
    }
    const a = apps(p);
    if (a) f.apps = a;
    const style = planStyle(p);
    if (style) f.plan_style = style;
    if (p.time_window === null) f.time_window = null;
    else {
      const tw = timeWindow(p);
      if (tw) f.time_window = tw;
    }
    const note = str(p, "plan_error");
    const changed = Object.keys(f).length > 0;
    if (note !== undefined) f.plan_error = note;
    else if (changed) f.plan_error = "";
    // a planning failure note alone changes nothing about the setup, so a planned mission stays planned
    if (changed && m.state === "planned") f.toDraft = true;
    this.store.updateMission(mission_id, f, at);
  }

  private archive(mission_id: string, p: P, at: string): void {
    const m = this.store.get(mission_id);
    if (!m) throw new Reject(`mission ${mission_id} not found`);
    if (m.archived) throw new Reject(`mission ${mission_id} is already archived`);
    this.store.setArchived(mission_id, true, str(p, "by") ?? null, at);
  }

  /** A real Delete. A running mission must be stopped (archived) first; the ledger marker stays for the audit record. */
  private remove(mission_id: string): void {
    const m = this.store.get(mission_id);
    if (!m) throw new Reject(`mission ${mission_id} not found`);
    if (m.state === "running") throw new Reject(`cannot delete a running mission: archive it first, which stops it`);
    this.store.deleteMission(mission_id);
  }

  private unarchive(mission_id: string, p: P, at: string): void {
    const m = this.store.get(mission_id);
    if (!m) throw new Reject(`mission ${mission_id} not found`);
    if (!m.archived) throw new Reject(`mission ${mission_id} is not archived`);
    this.store.setArchived(mission_id, false, str(p, "by") ?? null, at);
  }
}
