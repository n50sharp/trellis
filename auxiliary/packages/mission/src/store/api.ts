// mission.create and the mission state machine on the overlord aux (A9).
// Specification references:
// - specs/009-missions/spec.md scenario 1 and design decisions 1, 2 and 8 (mission record in fleet.db, ledger
//   mission_created; text and structured fields stored as given; the planner parses)
// - schema/v1/events.json mission_created, mission_planned, mission_state_change
// - docs/spec/05-design.md section 3.5 (missions, mission_tasks), section 2.2 (ledger.append)
//
// Ledger first, like fleet.tasks.*: every write is checked against the projection, appended through the core, then
// applied with the receipt's seq and event_id. Writes are serialised. Rejected changes append nothing.

import { randomBytes } from "node:crypto";
import {
  CoreError,
  type ErrorCode,
  type LedgerAppendEventInput,
  type LedgerAppendReceipt,
} from "@trellis/aux-sdk";
import { MissionProjection, type ApplyResult, type MissionEventKind } from "./projection.ts";
import { isMissionState, type MissionState } from "./states.ts";
import { systemsToApps, type MissionRole } from "./ui_fields.ts";
import type { Mission, MissionStore, MissionTask } from "./store.ts";

export type AppendFn = (events: LedgerAppendEventInput[]) => Promise<LedgerAppendReceipt[]>;

export interface MissionsOptions {
  store: MissionStore;
  append: AppendFn;
  now?: () => Date;
  /** Mission id generator; default `m-<ulid>`. */
  newId?: () => string;
}

/** Structured mission fields, stored as given (schema/v1 mission_created). */
export interface MissionFields {
  objective?: string;
  success_criteria?: string[];
  scope?: string;
  area_asset?: string;
  apps?: unknown[];
  time_window?: { from?: string; to?: string; tz?: string };
  constraints?: string[];
  interests?: string[];
  sub_objectives?: string[];
  roles?: MissionRole[];
  /** The machines the owner picked (name or node id); the plan keeps every step on them. */
  machines?: string[];
  /** Mission setup systems; mapped to apps and appended to `apps`. */
  systems?: string[];
  /** How the planner plans it: "steps" (the default) or "cards" (v1.3.0 mission cards, design 8.3). */
  plan_style?: "steps" | "cards";
}

export interface CreateParams {
  text: string;
  /** Optional human-readable mission name, trimmed, at most MISSION_NAME_MAX chars; mission_id stays the id. */
  name?: string;
  fields?: MissionFields;
  /** human:<login>, overlord, or agent:<id>. */
  by?: string;
  /** Trust mode and SOP names (spec 012); absent means `[mission] default_mode` / `default_sops`. */
  mode?: "advisor" | "operator" | "supervisor";
  sops?: string[];
}

/** Sets the first mission_mode_set right after mission_created (trust/modes.ts `init`). */
export type ModeInit = (mission_id: string, p: { mode?: CreateParams["mode"]; sops?: string[]; by?: string }) => Promise<unknown>;

export interface UpdateParams {
  mission_id: string;
  text?: string;
  name?: string;
  fields?: MissionFields;
  by?: string;
}

export interface TransitionParams {
  mission_id: string;
  to: MissionState;
  reason?: string;
  by?: string;
}

export interface RecordResult extends ApplyResult {
  event_id: string;
  seq: number;
}

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** A ULID: 48-bit ms time + 80 random bits, Crockford base32. */
export function ulid(now = Date.now()): string {
  let t = now;
  let time = "";
  for (let i = 0; i < 10; i++) {
    time = CROCKFORD[t % 32] + time;
    t = Math.floor(t / 32);
  }
  const rnd = randomBytes(16);
  let rand = "";
  for (let i = 0; i < 16; i++) rand += CROCKFORD[rnd[i]! % 32];
  return time + rand;
}

export const MISSION_NAME_MAX = 80;

/** The picked machines are plain names or ids: trimmed, blanks and repeats dropped (a list of anything else is left for the projection to refuse). */
function cleanMachines(payload: Record<string, unknown>): void {
  const m = payload.machines;
  if (!Array.isArray(m) || !m.every((x) => typeof x === "string")) return;
  payload.machines = [...new Set((m as string[]).map((x) => x.trim()).filter(Boolean))];
}

const FIELD_KEYS = ["objective", "success_criteria", "scope", "area_asset", "apps", "time_window", "constraints", "interests", "sub_objectives", "roles", "machines", "plan_style"] as const;

function codeFor(reason: string): ErrorCode {
  if (/not found/.test(reason)) return "E_NOT_FOUND";
  if (/^cannot |already/.test(reason)) return "E_CONFLICT";
  return "E_BAD_REQUEST";
}

function bad(message: string): CoreError {
  return new CoreError({ code: "E_BAD_REQUEST", message });
}

function obj(params: unknown, what = "params"): Record<string, unknown> {
  if (params === null || typeof params !== "object" || Array.isArray(params)) throw bad(`${what} must be an object`);
  return params as Record<string, unknown>;
}

export class Missions {
  readonly store: MissionStore;
  readonly projection: MissionProjection;
  private readonly append: AppendFn;
  private readonly now: () => Date;
  private readonly newId: () => string;
  private chain: Promise<unknown> = Promise.resolve();
  /** Set by the trust wiring; without it a mission is created with no mode event (the default applies by read). */
  modeInit: ModeInit | undefined;

  constructor(opts: MissionsOptions) {
    this.store = opts.store;
    this.projection = new MissionProjection(opts.store);
    this.append = opts.append;
    this.now = opts.now ?? (() => new Date());
    this.newId = opts.newId ?? (() => `m-${ulid(this.now().getTime())}`);
  }

  /** mission.create {text, fields?}: free text and fields as given; appends mission_created; state draft. */
  async create(params: CreateParams): Promise<{ mission: Mission }> {
    const p = obj(params);
    if (typeof p.text !== "string" || p.text.trim() === "") throw bad("text must be a non-empty string");
    const fields = p.fields === undefined ? {} : obj(p.fields, "fields");
    const payload: Record<string, unknown> = { mission_id: this.newId(), text: p.text };
    if (p.name !== undefined && p.name !== null) {
      if (typeof p.name !== "string") throw bad("name must be a string");
      const name = p.name.trim();
      if (name.length > MISSION_NAME_MAX) throw bad(`name must be at most ${MISSION_NAME_MAX} characters`);
      if (name !== "") payload.name = name;
    }
    for (const k of FIELD_KEYS) if (fields[k] !== undefined) payload[k] = fields[k];
    cleanMachines(payload);
    if (Array.isArray(fields.systems) && fields.systems.length > 0) {
      const extra = systemsToApps(fields.systems as string[]);
      payload.apps = [...(Array.isArray(payload.apps) ? (payload.apps as unknown[]) : []), ...extra];
    }
    if (typeof p.by === "string" && p.by !== "") payload.by = p.by;
    const res = await this.record("mission_created", payload);
    if (this.modeInit) {
      const init: Parameters<ModeInit>[1] = {};
      if (p.mode !== undefined) init.mode = p.mode as CreateParams["mode"];
      if (p.sops !== undefined) init.sops = p.sops as string[];
      if (typeof p.by === "string" && p.by !== "") init.by = p.by;
      await this.modeInit(res.mission_id!, init);
    }
    return { mission: this.store.get(res.mission_id!)! };
  }

  get(params: { mission_id: string }): { mission: Mission; tasks: MissionTask[] } {
    const id = obj(params).mission_id;
    if (typeof id !== "string" || id === "") throw bad("mission_id is required");
    const mission = this.store.get(id);
    if (!mission) throw new CoreError({ code: "E_NOT_FOUND", message: `mission ${id} not found` });
    return { mission, tasks: this.store.tasks(id) };
  }

  list(params: { state?: MissionState; includeArchived?: boolean } = {}): { missions: Mission[] } {
    const p = obj(params);
    const state = p.state;
    if (state !== undefined && !isMissionState(state)) throw bad("state must be a mission state");
    const includeArchived = p.includeArchived === true;
    return {
      missions: this.store.list({
        ...(state !== undefined ? { state } : {}),
        ...(includeArchived ? { includeArchived: true } : {}),
      }),
    };
  }

  /**
   * Save edits to a draft or planned mission's setup (appends mission_updated). Only what is given changes.
   * `fields.systems` replaces the mission's apps (an owner who removed a system expects it gone); a planned mission
   * whose setup changed goes back to draft so it can be planned again. Anything else is refused: nothing appended.
   */
  update(params: UpdateParams): Promise<{ mission: Mission }> {
    const p = obj(params);
    const id = p.mission_id;
    if (typeof id !== "string" || id === "") return Promise.reject(bad("mission_id is required"));
    return this.serial(async () => {
      if (!this.store.get(id)) throw new CoreError({ code: "E_NOT_FOUND", message: `mission ${id} not found` });
      const fields = p.fields === undefined ? {} : obj(p.fields, "fields");
      const payload: Record<string, unknown> = { mission_id: id };
      if (p.text !== undefined) {
        if (typeof p.text !== "string" || p.text.trim() === "") throw bad("text must be a non-empty string");
        payload.text = p.text;
      }
      if (p.name !== undefined && p.name !== null) {
        if (typeof p.name !== "string") throw bad("name must be a string");
        const name = p.name.trim();
        if (name.length > MISSION_NAME_MAX) throw bad(`name must be at most ${MISSION_NAME_MAX} characters`);
        payload.name = name;
      }
      for (const k of FIELD_KEYS) if (fields[k] !== undefined) payload[k] = fields[k];
    cleanMachines(payload);
      if (Array.isArray(fields.systems)) {
        payload.apps = [...(Array.isArray(payload.apps) ? (payload.apps as unknown[]) : []), ...systemsToApps(fields.systems as string[])];
      }
      payload.by = typeof p.by === "string" && p.by !== "" ? p.by : "overlord";
      await this.recordLocked("mission_updated", payload);
      return { mission: this.store.get(id)! };
    });
  }

  /**
   * Say something in the mission's Agent Chat history, from the overlord (appends a plain mission_msg; the chat
   * projection reads it from the ledger like any other). Used when planning could not finish.
   */
  say(mission_id: string, text: string): Promise<void> {
    return this.serial(async () => {
      const at = this.now().toISOString();
      await this.append([{ kind: "mission_msg", payload: { mission_id, msg_id: `p-${ulid(this.now().getTime())}`, from: "overlord", text, at }, sensitivity: "internal" }]);
    });
  }

  /** Archive a mission: appends mission_archived {mission_id, by, at, reason?}; idempotent if already archived. */
  archive(params: { mission_id: string; by?: string; reason?: string }): Promise<{ mission: Mission }> {
    const p = obj(params);
    const id = p.mission_id;
    if (typeof id !== "string" || id === "") return Promise.reject(bad("mission_id is required"));
    return this.serial(async () => {
      const m = this.store.get(id);
      if (!m) throw new CoreError({ code: "E_NOT_FOUND", message: `mission ${id} not found` });
      if (m.archived) return { mission: m };
      const by = typeof p.by === "string" && p.by !== "" ? p.by : "overlord";
      // A mission stuck in judging cannot finish once archived (the store refuses moves of an archived mission), so it
      // is closed as failed first, like a running one is.
      if (m.state === "judging") {
        await this.recordLocked("mission_state_change", { mission_id: id, from: "judging", to: "failed", reason: `archived by ${by}`, by });
      }
      const payload: Record<string, unknown> = { mission_id: id, by };
      if (typeof p.reason === "string" && p.reason !== "") payload.reason = p.reason;
      await this.recordLocked("mission_archived", payload);
      return { mission: this.store.get(id)! };
    });
  }

  /**
   * A real Delete. Appends mission_deleted {mission_id, by, at, name?} (the audit ledger stays append-only and keeps this
   * marker) and drops the mission, its plan steps and modes from the store, so no list shows it again. A running mission
   * is refused (archive stops it); an unknown one is E_NOT_FOUND.
   */
  delete(params: { mission_id: string; by?: string }): Promise<{ mission_id: string }> {
    const p = obj(params);
    const id = p.mission_id;
    if (typeof id !== "string" || id === "") return Promise.reject(bad("mission_id is required"));
    return this.serial(async () => {
      await this.deleteLocked(id, typeof p.by === "string" && p.by !== "" ? p.by : "overlord");
      return { mission_id: id };
    });
  }

  /** "Delete all archived": every archived mission that is not running is deleted, one mission_deleted marker each. */
  deleteArchived(params: { by?: string } = {}): Promise<{ deleted: number; mission_ids: string[] }> {
    const p = obj(params);
    const by = typeof p.by === "string" && p.by !== "" ? p.by : "overlord";
    return this.serial(async () => {
      const ids: string[] = [];
      for (const m of this.store.list({ includeArchived: true })) {
        if (!m.archived || m.state === "running") continue;
        await this.deleteLocked(m.mission_id, by);
        ids.push(m.mission_id);
      }
      return { deleted: ids.length, mission_ids: ids };
    });
  }

  private async deleteLocked(id: string, by: string): Promise<void> {
    const m = this.store.get(id);
    if (!m) throw new CoreError({ code: "E_NOT_FOUND", message: `mission ${id} not found` });
    const payload: Record<string, unknown> = { mission_id: id, by };
    const label = m.name ?? m.text;
    if (label) payload.name = label.slice(0, 80);
    await this.recordLocked("mission_deleted", payload);
  }

  /** Restore an archived mission: appends mission_unarchived {mission_id, by, at}; idempotent if not archived. */
  unarchive(params: { mission_id: string; by?: string }): Promise<{ mission: Mission }> {
    const p = obj(params);
    const id = p.mission_id;
    if (typeof id !== "string" || id === "") return Promise.reject(bad("mission_id is required"));
    return this.serial(async () => {
      const m = this.store.get(id);
      if (!m) throw new CoreError({ code: "E_NOT_FOUND", message: `mission ${id} not found` });
      if (!m.archived) return { mission: m };
      const payload: Record<string, unknown> = {
        mission_id: id,
        by: typeof p.by === "string" && p.by !== "" ? p.by : "overlord",
      };
      await this.recordLocked("mission_unarchived", payload);
      return { mission: this.store.get(id)! };
    });
  }

  /** One state machine step: appends mission_state_change {from, to}; illegal moves are refused, nothing appended. */
  transition(params: TransitionParams): Promise<{ mission: Mission }> {
    const p = obj(params);
    const id = p.mission_id;
    if (typeof id !== "string" || id === "") return Promise.reject(bad("mission_id is required"));
    if (!isMissionState(p.to)) return Promise.reject(bad("to must be a mission state"));
    const to = p.to;
    return this.serial(async () => {
      const m = this.store.get(id);
      if (!m) throw new CoreError({ code: "E_NOT_FOUND", message: `mission ${id} not found` });
      const payload: Record<string, unknown> = { mission_id: id, from: m.state, to };
      if (typeof p.reason === "string" && p.reason !== "") payload.reason = p.reason;
      if (typeof p.by === "string" && p.by !== "") payload.by = p.by;
      await this.recordLocked("mission_state_change", payload);
      return { mission: this.store.get(id)! };
    });
  }

  /**
   * Set an ended mission (done, or failed/stopped) up again. It goes back to draft (appends mission_state_change {from, to: draft}),
   * keeping its text, objective, apps and plan history, so the planner can plan it again and the owner can approve a new run. The
   * same mission: no copy is made. Anything not ended, or archived, is refused (E_CONFLICT) and nothing is appended.
   */
  rerun(params: { mission_id: string; by?: string; reason?: string }): Promise<{ mission: Mission }> {
    const p = obj(params);
    const id = p.mission_id;
    if (typeof id !== "string" || id === "") return Promise.reject(bad("mission_id is required"));
    return this.serial(async () => {
      const m = this.store.get(id);
      if (!m) throw new CoreError({ code: "E_NOT_FOUND", message: `mission ${id} not found` });
      if (m.archived) throw new CoreError({ code: "E_CONFLICT", message: `cannot set up an archived mission again: restore it first` });
      if (m.state !== "done" && m.state !== "failed") throw new CoreError({ code: "E_CONFLICT", message: `cannot set up a ${m.state} mission again: only a finished or stopped mission can be run again` });
      const payload: Record<string, unknown> = { mission_id: id, from: m.state, to: "draft", reason: typeof p.reason === "string" && p.reason !== "" ? p.reason : "set up again" };
      if (typeof p.by === "string" && p.by !== "") payload.by = p.by;
      await this.recordLocked("mission_state_change", payload);
      return { mission: this.store.get(id)! };
    });
  }

  /**
   * State moves the findings consumer already made in the store (FindingsConsumer.drive calls store.setState straight
   * from task events) get their mission_state_change here, from/to as moved, reason and at. Idempotent: a move is
   * keyed by its cause event and from>to, so a replay of the same ledger event appends nothing twice. The store is
   * already at `to`, so this appends without the from-must-match check that transition() applies.
   */
  ledgerStateChanges(
    mission_id: string,
    changes: ReadonlyArray<{ from: string; to: string }>,
    cause: string,
    reason: string,
  ): Promise<number> {
    return this.serial(async () => {
      let n = 0;
      for (const c of changes) {
        const key = `${mission_id}:${cause}:${c.from}>${c.to}`;
        if (this.store.stmt("SELECT 1 FROM mission_state_ledgered WHERE key = ?").get(key)) continue;
        const payload = { mission_id, from: c.from, to: c.to, reason, by: "overlord", at: this.now().toISOString() };
        await this.append([{ kind: "mission_state_change", payload, sensitivity: "internal" }]);
        this.store.stmt("INSERT OR IGNORE INTO mission_state_ledgered(key) VALUES (?)").run(key);
        n++;
      }
      return n;
    });
  }

  /** Append one mission_* event and apply it (used above and by the planner card for mission_planned). */
  record(kind: MissionEventKind, payload: Record<string, unknown>): Promise<RecordResult> {
    return this.serial(() => this.recordLocked(kind, payload));
  }

  private async recordLocked(kind: MissionEventKind, payload: Record<string, unknown>): Promise<RecordResult> {
    const body = { ...payload, at: this.now().toISOString() };
    const checked = this.projection.check(kind, body);
    if (!checked.applied) {
      const reason = checked.reason ?? "rejected";
      throw new CoreError({ code: codeFor(reason), message: reason });
    }
    const receipts = await this.append([{ kind, payload: body, sensitivity: "internal" }]);
    const r = receipts[0];
    if (!r || typeof r.event_id !== "string" || typeof r.seq !== "number") {
      throw new CoreError({ code: "E_INTERNAL", message: "ledger.append returned no receipt" });
    }
    const applied = this.projection.apply({ seq: r.seq, event_id: r.event_id, kind, ts: r.ts, payload: body });
    if (!applied.applied) {
      const moved = kind === "mission_state_change" ? await this.reapplyAfterMove(kind, body, applied, r) : null;
      if (moved) return moved;
      throw new CoreError({ code: "E_INTERNAL", message: `appended ${r.event_id} but apply failed: ${applied.reason}` });
    }
    return { ...applied, event_id: r.event_id, seq: r.seq };
  }

  /**
   * A state move whose apply failed AFTER its append: the store moved on during the await (the findings consumer calls store.setState
   * outside this queue, e.g. the cancel of a Stop turns a step blocked and the poll moves the mission running > blocked, k62e). If the
   * store already is at `to`, the move is done. Otherwise the same move is appended again from the state the store is in now, when that
   * is allowed; the first event stays on the ledger and replays as skipped (its `from` no longer matches), so store and ledger agree.
   * Null when nothing can be done: the caller throws as before.
   */
  private async reapplyAfterMove(kind: MissionEventKind, body: Record<string, unknown>, failed: ApplyResult, first: { event_id: string; seq: number }): Promise<RecordResult | null> {
    if (typeof body.mission_id !== "string" || typeof body.to !== "string") return null;
    const current = this.store.get(body.mission_id);
    if (!current) return null;
    if (current.state === body.to) return { ...failed, applied: true, event_id: first.event_id, seq: first.seq };
    const retryBody = { ...body, from: current.state, at: this.now().toISOString() };
    if (!this.projection.check(kind, retryBody).applied) return null;
    const rr = (await this.append([{ kind, payload: retryBody, sensitivity: "internal" }]))[0];
    if (!rr || typeof rr.event_id !== "string" || typeof rr.seq !== "number") return null;
    const applied = this.projection.apply({ seq: rr.seq, event_id: rr.event_id, kind, ts: rr.ts, payload: retryBody });
    return applied.applied ? { ...applied, event_id: rr.event_id, seq: rr.seq } : null;
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }
}

/** The aux API method this module provides (wave-0 contract); mission.plan / plan_edit / start come with the planner. */
export const MISSION_STORE_METHODS = ["mission.create"] as const;
export type MissionStoreMethod = (typeof MISSION_STORE_METHODS)[number];

export function missionHandlers(api: Missions): Record<MissionStoreMethod, (params: unknown) => Promise<unknown>> {
  return {
    "mission.create": (params) => api.create(params as CreateParams),
  };
}
