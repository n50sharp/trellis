// Mode store and mode events (spec 012 design decisions 1, 2 and 5; tasks.md Contracts mission_mode_set, mission.mode).
// A mode change appends ONE mission_mode_set (SOP names and the resolved allow entries inline) and tells the mission's
// minions; the projection (store/projection.ts) holds the mission mode and the per-minion overrides. No confirmation
// and no state check: a change is allowed in any mission state and applies from the minion's next act.
import { CoreError } from "@trellis/aux-sdk";
import type { Missions } from "../store/api.ts";
import type { MinionMode, ModeSop } from "../store/store.ts";

export type Mode = "advisor" | "operator" | "supervisor";
export const MODES: readonly Mode[] = ["advisor", "operator", "supervisor"];

/**
 * The three modes as Cheng defined them (R73, 30 Nov). The ledger and config keep the id "advisor"; the owner reads
 * "Apprentice". The mode is chosen on the overlord; a minion only SHOWS it (no mode buttons there). There are no
 * per-act confirmations in any mode (the pane gate allows every act, wire_trust_minion.ts): approval is per RUN.
 */
export interface ModeRules {
  mode: Mode;
  label: string;
  /** Approvals the owner gives to start the mission itself (the Start press): exactly one in every mode. */
  start_approvals: 1;
  /** Apprentice: every task waits for the owner's OK on the machine that carries it out (run_approvals.ts). */
  run_approval: boolean;
  /** Operator: the owner also oversees approval requests the agents raise (they show in Agent Chat with Approve / Deny). */
  oversees_requests: boolean;
  overlord: string;
  minion: string;
}
export const MODE_RULES: Readonly<Record<Mode, ModeRules>> = {
  advisor: {
    mode: "advisor",
    label: "Apprentice",
    start_approvals: 1,
    run_approval: true,
    oversees_requests: true,
    overlord: "Every run needs your approval, in Agent Chat or the approval panel.",
    minion: "A task from the overlord waits for your approval on this machine before it is carried out.",
  },
  operator: {
    mode: "operator",
    label: "Operator",
    start_approvals: 1,
    run_approval: false,
    oversees_requests: true,
    overlord: "You approve running the mission and oversee any approval requests.",
    minion: "No approval here: this machine's agent carries out the overlord's commands.",
  },
  supervisor: {
    mode: "supervisor",
    label: "Supervisor",
    start_approvals: 1,
    run_approval: false,
    oversees_requests: false,
    overlord: "Fully automatic. You get feedback only, after one approval to start.",
    minion: "Fully automatic: this machine only reports back to you.",
  },
};
/** Does a task of a mission in this mode wait for the owner's approval before it is carried out? */
export const needsRunApproval = (mode: string | null | undefined): boolean => mode === "advisor";
export interface SopEntry {
  app_origins?: string[];
  kinds: string[];
  labels?: string[];
  irreversible?: string[];
  /** Resolved entries (allow(), the mission.mode push): the SOP the entry comes from. */
  sop?: string;
}
export type ResolvedSop = { name: string; version: string; allow: SopEntry[] };

export interface ModesDeps {
  append: (events: Array<{ kind: string; payload: Record<string, unknown> }>) => Promise<unknown>;
  missions: Pick<Missions, "store" | "record">;
  /** Names to {name, version, allow}; an unknown name throws E_BAD_REQUEST "no SOP skill named <x>" (T164 over T158). */
  resolveSops: (names: string[]) => Promise<ResolvedSop[]> | ResolvedSop[];
  /** The `mission.mode` fleet command for one minion (T164 sends it). */
  push: (minion: string, payload: Record<string, unknown>) => Promise<unknown> | unknown;
  defaults: { default_mode: Mode; default_sops: string[] };
  now: () => Date;
  /** Whether the minion holds the `work` scope (fleet registry, active). Minions without it are not pushed to; they get the mode on their next task.assign. Absent: push to all. */
  canWork?: (minion: string) => Promise<boolean> | boolean;
}

export interface SetParams {
  mission_id: string;
  scope?: "mission" | "minion";
  minion?: string;
  /** null with scope minion removes the override; absent at mission scope means the configured default. */
  mode?: Mode | null;
  sops?: string[];
  by?: string;
}

export interface ModeView {
  mission_id: string;
  mode: Mode;
  sops: Array<{ name: string; version: string }>;
  set_by: string | null;
  set_at: string | null;
  minions: Array<{ minion: string; mode: Mode; override: boolean; sops: Array<{ name: string; version: string }> }>;
}

export interface Modes {
  set(p: SetParams): Promise<{ event_id: string; seq: number; from: Mode | null; to: Mode | null }>;
  /** The first mission_mode_set of a new mission (from null): the given mode and SOPs, else the configured defaults. */
  init(mission_id: string, p: { mode?: Mode; sops?: string[]; by?: string }): Promise<unknown>;
  get(mission_id: string): ModeView;
  effective(mission_id: string, minion?: string): Mode;
  /** The resolved allow entries that apply to the minion (its override's SOPs, else the mission's). */
  allow(mission_id: string, minion?: string): SopEntry[];
  sopNames(mission_id: string, minion?: string): string[];
}

function bad(message: string): CoreError {
  return new CoreError({ code: "E_BAD_REQUEST", message });
}

const names = (s: ModeSop[]) => s.map((x) => ({ name: x.name, version: x.version }));
// Each resolved entry carries the name of its SOP, so the minion's pane_action can say mode_rule "sop:<name>" (tasks.md).
const tagged = (s: ModeSop[]): SopEntry[] => s.flatMap((x) => (x.allow as unknown as SopEntry[]).map((e) => ({ ...e, sop: x.name })));

export function createModes(deps: ModesDeps): Modes {
  const store = deps.missions.store;
  const mission = (id: string) => {
    const m = store.get(id);
    if (!m) throw new CoreError({ code: "E_NOT_FOUND", message: `mission ${id} not found` });
    return m;
  };
  const scopeOf = (id: string, minion?: string): { mode: Mode; sops: ModeSop[]; row: MinionMode | undefined } => {
    const m = mission(id);
    const row = minion ? store.minionModes(id).find((r) => r.minion === minion) : undefined;
    if (row) return { mode: row.mode, sops: row.sops, row };
    return { mode: m.mode ?? deps.defaults.default_mode, sops: m.sops, row: undefined };
  };
  const minionsOf = (id: string): string[] => {
    const out = new Set<string>();
    for (const t of store.tasks(id)) if (t.assignee.startsWith("minion:")) out.add(t.assignee.slice("minion:".length));
    return [...out].sort();
  };

  const self: Modes = {
    effective: (id, minion) => scopeOf(id, minion).mode,
    allow: (id, minion) => tagged(scopeOf(id, minion).sops),
    sopNames: (id, minion) => scopeOf(id, minion).sops.map((s) => s.name),

    get(id) {
      const m = mission(id);
      const overrides = new Map(store.minionModes(id).map((r) => [r.minion, r]));
      const all = new Set([...minionsOf(id), ...overrides.keys()]);
      return {
        mission_id: id,
        mode: m.mode ?? deps.defaults.default_mode,
        sops: names(m.sops),
        set_by: m.mode_by,
        set_at: m.mode_at,
        minions: [...all].sort().map((minion) => {
          const s = scopeOf(id, minion);
          return { minion, mode: s.mode, override: s.row !== undefined, sops: names(s.sops) };
        }),
      };
    },

    init: (id, p) => self.set({ mission_id: id, scope: "mission", ...(p.mode ? { mode: p.mode } : {}), ...(p.sops ? { sops: p.sops } : {}), ...(p.by ? { by: p.by } : {}) }),

    async set(p) {
      const m = mission(p.mission_id);
      const scope = p.scope ?? "mission";
      if (scope !== "mission" && scope !== "minion") throw bad("scope must be mission or minion");
      if (scope === "minion" && !p.minion) throw bad("minion is required for scope minion");
      let to: Mode | null;
      if (p.mode === undefined && scope === "mission") to = deps.defaults.default_mode;
      else if (p.mode === null && scope === "minion") to = null;
      else if (typeof p.mode === "string" && (MODES as readonly string[]).includes(p.mode)) to = p.mode;
      else throw bad("mode must be advisor, operator or supervisor");

      const prev = scope === "minion" ? store.minionModes(p.mission_id).find((r) => r.minion === p.minion) : undefined;
      const from: Mode | null = scope === "minion" ? (prev?.mode ?? null) : m.mode;
      // R73: Supervisor is fully automatic with one approval to start: no SOP allow-list is added unless the owner picks one.
      const sopNames = p.sops;
      let sops: ResolvedSop[] = [];
      if (to !== null && sopNames && sopNames.length > 0) {
        sops = await deps.resolveSops(sopNames);
        for (const n of sopNames) if (!sops.some((s) => s.name === n)) throw bad(`no SOP skill named ${n}`);
      }
      const by = p.by ?? "overlord";
      const payload: Record<string, unknown> = { mission_id: p.mission_id, scope, from, to, sops, by };
      if (scope === "minion") payload.minion = p.minion;
      const rec = await deps.missions.record("mission_mode_set", payload);

      // Tell the minions whose effective mode just changed; a mission-wide change skips minions holding an override.
      const overridden = new Set(store.minionModes(p.mission_id).map((r) => r.minion));
      const targets = scope === "minion" ? [p.minion!] : minionsOf(p.mission_id).filter((x) => !overridden.has(x));
      const at = deps.now().toISOString();
      for (const minion of targets) {
        if (deps.canWork && !(await deps.canWork(minion))) continue;
        const s = scopeOf(p.mission_id, minion);
        await deps.push(minion, {
          mission_id: p.mission_id,
          minion,
          mode: s.mode,
          sop_names: s.sops.map((x) => x.name),
          sop_allow: tagged(s.sops),
          set_by: by,
          at,
          seq: rec.seq,
        });
      }
      return { event_id: rec.event_id, seq: rec.seq, from, to };
    },
  };
  return self;
}
