// R111 (Kheira v1.0.4), rework: binds the leftovers finder, the clean-up service and the 10-minute sweeper to one node's real
// stores (its pane list, the kanban cards), and exposes the bus handlers the agent tool `cleanup` calls (cleanup.list,
// cleanup.clean). aux-node/src/missions.ts calls createNodeCleanup on the overlord and on a minion; nothing here knows sockets.

import { createLeftoversService, createLocalLeftovers } from "./service.ts";
import { startLeftoversSweeper, type LeftoversSweeper } from "./sweeper.ts";
import type { CleanupRecord, LeftoverClearers, LeftoverSources, LeftoversService, LocalLeftovers, MachineLeftovers, OpenedBy } from "./types.ts";

/** A kanban card with its window id. `pane_live`: see MissionCardRef (left out = judge against this machine's own windows). */
export interface CardIn {
  task_id: string;
  mission_id: string;
  pane_id?: string;
  pane_live?: boolean | null;
}

/** One live pane as the node's pane controller lists it. */
export interface NodePane {
  pane_id: string;
  source?: string;
  opened_by?: string;
  mission_id?: string;
  mission_name?: string;
  app?: string;
  title?: string;
}

export interface NodeCleanupDeps {
  machine: string;
  /** The panes that exist right now on this machine. */
  panes: () => NodePane[];
  /** Closes a live pane (only called for a live app, after the owner's yes). */
  closePane?: (pane_id: string, reason: string) => Promise<void>;
  /** Whether this mission still runs (no id: whether any mission runs). An unknown mission counts as finished. */
  missionRunning: (mission_id?: string) => boolean;
  missionName?: (mission_id: string) => string | undefined;
  /** Kanban cards that still carry a window id (overlord only). */
  cards?: () => CardIn[] | Promise<CardIn[]>;
  /** Drops that window id from the card (overlord: the kanban projection forgets it and the node keeps the pair in cleared-card-panes.json). */
  clearCardPane?: (task_id: string) => void | Promise<void>;
  /** R111b: the node's other stores. A node leaves out the ones it does not have; each reader answers what that store holds right now. */
  canvasSlots?: NonNullable<LeftoverSources["canvasSlots"]>;
  /** Drops the canvas slot (its `slot_id` from canvasSlots) so the page picks a default again. */
  clearCanvasSlot?: (slot_id: string) => void | Promise<void>;
  paneRows?: NonNullable<LeftoverSources["paneRows"]>;
  clearPaneRow?: (row_id: string) => void | Promise<void>;
  sessions?: NonNullable<LeftoverSources["sessions"]>;
  /** Ends a stuck exploring / watching session without saving anything. */
  clearSession?: (session_id: string, kind: "explore" | "watch") => void | Promise<void>;
  approvals?: NonNullable<LeftoverSources["approvals"]>;
  /** Closes an approval whose request ended. */
  clearApproval?: (request_id: string) => void | Promise<void>;
  chats?: NonNullable<LeftoverSources["chats"]>;
  /** Takes the "working" mark off a chat that has no running turn. */
  clearChatWorking?: (chat_id: string) => void | Promise<void>;
  /** Each clear is recorded here (the node appends it to the ledger). */
  record?: (r: CleanupRecord) => void | Promise<void>;
  /** Other machines (overlord only). */
  remotes?: () => MachineLeftovers[] | Promise<MachineLeftovers[]>;
  sweepEveryMs?: number;
  onError?: (err: unknown) => void;
  now?: () => number;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (t: unknown) => void;
}

export interface NodeCleanup {
  local: LocalLeftovers;
  /** Ids of the windows that exist on this machine right now. */
  livePaneIds(): string[];
  service: LeftoversService;
  sweeper: LeftoversSweeper;
  /** Resolves when the sweep on start is done. */
  firstSweep: Promise<void>;
  stop(): void;
}

function openedBy(p: NodePane): OpenedBy | null {
  if (p.source === "browser_ext") return "attached";
  if (p.source === "owner_open_app" || p.opened_by === "owner" || p.opened_by === "overlord") return "owner";
  if (p.source === "mission_task" || p.opened_by === "mission" || p.mission_id || p.mission_name) return "mission";
  return null; // an agent's own chat pane or the like: not a mission's, not reported
}

export function createNodeCleanup(d: NodeCleanupDeps): NodeCleanup {
  const names = (id: string): string | undefined => d.missionName?.(id);
  const sources: LeftoverSources = {
    machine: d.machine,
    ...(d.now ? { now: d.now } : {}),
    livePanes: () => new Set(d.panes().map((p) => p.pane_id)),
    ...(d.cards
      ? {
          missionCards: () =>
            Promise.resolve(d.cards!()).then((cards) =>
              cards.flatMap((c) => {
                if (!c.pane_id) return [];
                const name = names(c.mission_id);
                return [{ card_id: c.task_id, mission_id: c.mission_id, ...(name ? { mission_name: name } : {}), finished: !d.missionRunning(c.mission_id), pane_id: c.pane_id, ...(c.pane_live !== undefined ? { pane_live: c.pane_live } : {}) }];
              }),
            ),
        }
      : {}),
    ...(d.canvasSlots ? { canvasSlots: d.canvasSlots } : {}),
    ...(d.paneRows ? { paneRows: d.paneRows } : {}),
    ...(d.sessions ? { sessions: d.sessions } : {}),
    ...(d.approvals ? { approvals: d.approvals } : {}),
    ...(d.chats ? { chats: d.chats } : {}),
    missionApps: () =>
      d.panes().flatMap((p) => {
        const by = openedBy(p);
        if (!by) return [];
        const finished = by === "mission" ? !d.missionRunning(p.mission_id) : false;
        return [{ pane_id: p.pane_id, mission_id: p.mission_id ?? "", finished, opened_by: by, label: p.title || p.app || p.pane_id }];
      }),
  };
  const clearers: LeftoverClearers = {
    ...(d.clearCardPane ? { card_pane: (i) => d.clearCardPane!(i.ref) } : {}),
    ...(d.clearCanvasSlot ? { canvas_slot: (i) => d.clearCanvasSlot!(i.ref) } : {}),
    ...(d.clearPaneRow ? { minion_pane_row: (i) => d.clearPaneRow!(i.ref) } : {}),
    ...(d.clearSession ? { explore_session: (i) => d.clearSession!(i.ref, "explore"), watch_session: (i) => d.clearSession!(i.ref, "watch") } : {}),
    ...(d.clearApproval ? { approval: (i) => d.clearApproval!(i.ref) } : {}),
    ...(d.clearChatWorking ? { chat_working: (i) => d.clearChatWorking!(i.ref) } : {}),
    ...(d.closePane ? { mission_app: (i) => d.closePane!(i.ref, "cleanup") } : {}),
  };
  const local = createLocalLeftovers({ sources, clearers, ...(d.record ? { record: d.record } : {}), ...(d.now ? { now: d.now } : {}) });
  const service = createLeftoversService({ local, ...(d.remotes ? { remotes: d.remotes } : {}), ...(d.record ? { record: d.record } : {}), ...(d.now ? { now: d.now } : {}) });
  const sweeper = startLeftoversSweeper({
    sweep: () => local.sweep(),
    ...(d.sweepEveryMs ? { intervalMs: d.sweepEveryMs } : {}),
    ...(d.onError ? { onError: d.onError } : {}),
    ...(d.setInterval ? { setInterval: d.setInterval } : {}),
    ...(d.clearInterval ? { clearInterval: d.clearInterval } : {}),
  });
  return { local, livePaneIds: () => d.panes().map((p) => p.pane_id), service, sweeper, firstSweep: sweeper.firstRun, stop: () => sweeper.stop() };
}

/** Agent bus handlers (agent -> aux-node): the tool `cleanup` calls these. `agent` is the caller, recorded as who asked. */
export function cleanupBusHandlers(service: LeftoversService): Record<string, (agent: string, params: unknown) => Promise<unknown>> {
  const strings = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x !== "") : undefined);
  return {
    "cleanup.list": async () => service.list(),
    "cleanup.clean": async (agent, params) => {
      const p = (params ?? {}) as { ids?: unknown; named?: unknown; approved?: unknown };
      const ids = strings(p.ids);
      if (!ids || ids.length === 0) throw Object.assign(new Error("ids must list at least one leftover to clear"), { code: "E_BAD_REQUEST" });
      const named = strings(p.named);
      return service.clean({ ids, by: `agent:${agent}`, approved: p.approved === true, ...(named ? { named } : {}) });
    },
  };
}
