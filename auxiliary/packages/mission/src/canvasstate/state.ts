// What each Operation canvas slot (Main canvas, Canvas 2) shows for a mission lives on the main machine, not in
// a browser. Every open screen reads this one state (GET .../canvas-state, polled every ~2 s with the last rev) and writes
// to it (POST), so two browsers show the same apps in the same slots. The pane rows are the apps the owner opened with
// Open app (owner_panes) plus the apps any agent opened (agent_panes, read live from the pane controller, so a chat helper's
// or task agent's pane is in the pickers of every screen). Slot values: undefined = never chosen (the page picks a default),
// "" = explicitly empty, else the pane key `<node_id>\0<pane_id>`.
// With no owner pick the main slot follows the pane the
// mission's agent acts in (agentUsesPane). The owner's pick (setSlot / addOwnerPane, owner_pick) then stays until the owner changes
// it: a new step or the agent moving to another pane does not move the canvas. Picking the agent's own pane, "No pane", closing
// the picked pane or the clean-up forgetting the slot makes the canvas follow the agent again.
import crypto from "node:crypto";
import fs from "node:fs";
import { atomicWriteJsonSync } from "@trellis/aux-sdk";
import { resolveReleaseVersion } from "../web/version.ts";

export type SlotName = "main" | "second";

export interface CanvasPaneRow {
  pane_id: string;
  node_id: string;
  node_name?: string;
  title?: string;
  origin?: string;
  app?: string;
  url?: string;
  source?: string;
  opened_by?: string;
  opened_at?: string;
  active_at?: string;
  mission_id?: string;
  mission_name?: string;
  agent_id?: string;
  /** The version and browser of the add-on an attached tab came through (the canvas says when it is older than Kheira's). */
  ext_version?: string;
  ext_browser?: string;
  /** The session using the pane (Agent Chat, a mission), for the picker label. */
  session_name?: string;
  nav_error?: unknown;
}

export interface CanvasView {
  rev: string;
  slots: { main?: string; second?: string };
  owner_panes: CanvasPaneRow[];
  agent_panes: CanvasPaneRow[];
  /** The pane this mission's agent last acted on (`<node>\0<pane>`): the picker names it "agent is here". */
  agent_pane?: string;
  /** Part A: true while the owner's own pick holds (the agent's panes do not move the canvas). */
  owner_pick?: true;
  /** The add-on version this Kheira ships; a tab whose add-on is older gets a notice in the canvas. */
  ext_current: string;
}

interface MissionRec {
  slots: { main?: string; second?: string };
  owner_panes: CanvasPaneRow[];
  agent_pane?: string;
  /** Part A: the main slot is the owner's pick (set by the owner, not the agent's pane); absent in files of older Kheiras = follow. */
  owner_pick?: boolean;
}

export const paneKey = (p: { node_id?: string; pane_id?: string }): string => `${p.node_id ?? ""}\0${p.pane_id ?? ""}`;

/** Remove duplicate pane rows by pane_id, keeping the browser_ext entry when both exist. */
export function dedupePanesById<T extends { pane_id?: string; source?: unknown }>(rows: readonly T[]): T[] {
  const byId = new Map<string, T>();
  for (const p of rows) {
    if (!p.pane_id) continue;
    const prev = byId.get(p.pane_id);
    if (!prev || (prev.source !== "browser_ext" && p.source === "browser_ext")) byId.set(p.pane_id, p);
  }
  return [...byId.values()];
}

const str = (v: unknown, max = 600): string | undefined => (typeof v === "string" && v ? v.slice(0, max) : undefined);

/** Takes only the known fields, so a screen cannot stash arbitrary data in the shared state. */
export function cleanRow(raw: unknown): CanvasPaneRow | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const pane_id = str(r.pane_id, 128);
  const node_id = str(r.node_id, 128);
  if (!pane_id || !node_id) return null;
  const out: CanvasPaneRow = { pane_id, node_id };
  for (const k of ["node_name", "title", "origin", "app", "url", "source", "opened_by", "opened_at", "active_at", "mission_id", "mission_name", "agent_id", "ext_version", "ext_browser", "session_name"] as const) {
    const v = str(r[k], 2048);
    if (v) out[k] = v;
  }
  if (r.nav_error && typeof r.nav_error === "object") out.nav_error = r.nav_error;
  return out;
}

export interface CanvasStateDeps {
  /** JSON file for the state (stateDir/canvas-state.json); memory only without it. */
  file?: string;
  /** The node's state folder; the release version is read the same way GET /mission/api/version reads it. */
  stateDir?: string;
  /** The agents' live panes on the main machine (the pane controller's list), as rows. */
  livePanes?: () => Promise<CanvasPaneRow[]> | CanvasPaneRow[];
}

export interface CanvasState {
  view(missionId: string): Promise<CanvasView>;
  setSlot(missionId: string, slot: SlotName, key: string): Promise<void>;
  /**
   * The mission's agent acted on pane `key`: it is remembered as the agent's pane and, unless the owner's pick holds
   * (owner_pick), becomes the main slot. True when the view changed.
   */
  agentUsesPane(missionId: string, key: string): Promise<boolean>;
  addOwnerPane(missionId: string, row: CanvasPaneRow, slot?: SlotName): Promise<void>;
  removeOwnerPane(missionId: string, key: string): Promise<void>;
  /** Every slot that names a pane (an empty or never-chosen slot names none). */
  slotRefs(): Array<{ mission_id: string; slot: SlotName; key: string; node_id: string; pane_id: string }>;
  /** Every pane row the owner's Open app kept. */
  rowRefs(): Array<{ mission_id: string; key: string; node_id: string; pane_id: string; title?: string }>;
  /** Forgets the choice of a slot (it goes back to "never chosen", so the page picks a default again). */
  clearSlot(missionId: string, slot: SlotName): Promise<void>;
}

/** Part A: the owner picked `key` for the main slot: it holds, unless it is the agent's own pane or "No pane" (follow again). */
function ownerPicks(r: MissionRec, key: string): void {
  if (key && key !== r.agent_pane) r.owner_pick = true;
  else delete r.owner_pick;
}

export function createCanvasState(d: CanvasStateDeps = {}): CanvasState {
  // Read once per canvas: the same release version GET /mission/api/version answers with.
  let releaseVersion: Promise<string> | undefined;
  const currentReleaseVersion = (): Promise<string> =>
    (releaseVersion ??= resolveReleaseVersion({ stateDir: d.stateDir }).then((v) => v.version || "").catch(() => ""));
  let recs: Record<string, MissionRec> = {};
  if (d.file) {
    try {
      const v = JSON.parse(fs.readFileSync(d.file, "utf8")) as unknown;
      if (v && typeof v === "object" && !Array.isArray(v)) recs = v as Record<string, MissionRec>;
    } catch { /* first run, or an unreadable file: start empty */ }
  }
  const rec = (id: string): MissionRec => (recs[id] ??= { slots: {}, owner_panes: [] });
  const save = (): void => {
    if (!d.file) return;
    atomicWriteJsonSync(d.file, recs);
  };
  return {
    async view(missionId) {
      const r = rec(missionId);
      const owned = new Set(r.owner_panes.map(paneKey));
      const live = dedupePanesById((await Promise.resolve(d.livePanes?.() ?? [])) ?? []);
      const agent_panes = live.filter((p) => !owned.has(paneKey(p)));
      const liveKeys = new Set(live.map(paneKey));
      const slots: CanvasView["slots"] = {};
      for (const s of ["main", "second"] as const) if (r.slots[s] !== undefined) slots[s] = r.slots[s];
      const ext_current = await currentReleaseVersion();
      const body = {
        slots, owner_panes: r.owner_panes, agent_panes, ...(r.agent_pane ? { agent_pane: r.agent_pane } : {}),
        ...(r.owner_pick === true ? { owner_pick: true as const } : {}), ext_current,
      };
      const rev = crypto.createHash("sha1").update(JSON.stringify(body)).digest("hex").slice(0, 12);
      return { rev, ...body };
    },
    async setSlot(missionId, slot, key) {
      const r = rec(missionId);
      r.slots[slot] = key;
      if (slot === "main") ownerPicks(r, key);
      save();
    },
    async agentUsesPane(missionId, key) {
      const r = rec(missionId);
      if (!key) return false;
      let changed = false;
      if (r.agent_pane !== key) {
        r.agent_pane = key;
        changed = true;
      }
      if (r.owner_pick !== true && r.slots.main !== key) {
        r.slots.main = key;
        changed = true;
      }
      if (changed) save();
      return changed;
    },
    async addOwnerPane(missionId, row, slot) {
      const r = rec(missionId);
      const at = r.owner_panes.findIndex((p) => paneKey(p) === paneKey(row));
      if (at >= 0) r.owner_panes[at] = row;
      else r.owner_panes.push(row);
      if (slot) r.slots[slot] = paneKey(row);
      if (slot === "main") ownerPicks(r, paneKey(row));
      save();
    },
    slotRefs() {
      const out: ReturnType<CanvasState["slotRefs"]> = [];
      for (const [mission_id, r] of Object.entries(recs)) {
        for (const slot of ["main", "second"] as const) {
          const key = r.slots[slot];
          if (!key) continue;
          const [node_id = "", pane_id = ""] = key.split("\0");
          if (pane_id) out.push({ mission_id, slot, key, node_id, pane_id });
        }
      }
      return out;
    },
    rowRefs() {
      const out: ReturnType<CanvasState["rowRefs"]> = [];
      for (const [mission_id, r] of Object.entries(recs)) {
        for (const p of r.owner_panes) out.push({ mission_id, key: paneKey(p), node_id: p.node_id, pane_id: p.pane_id, ...(p.title ? { title: p.title } : {}) });
      }
      return out;
    },
    async clearSlot(missionId, slot) {
      const r = recs[missionId];
      if (!r || r.slots[slot] === undefined) return;
      delete r.slots[slot];
      if (slot === "main") delete r.owner_pick;
      save();
    },
    async removeOwnerPane(missionId, key) {
      const r = rec(missionId);
      r.owner_panes = r.owner_panes.filter((p) => paneKey(p) !== key);
      if (r.slots.main === key) delete r.owner_pick; // the picked pane is gone: the canvas follows the agent again
      for (const s of ["main", "second"] as const) if (r.slots[s] === key) r.slots[s] = "";
      save();
    },
  };
}
