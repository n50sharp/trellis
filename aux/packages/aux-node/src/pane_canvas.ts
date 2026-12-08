// R44 + D17: an agent put a pane in an Operation canvas slot (pane_open with canvas, or canvas_show). panes.ts (the pane socket)
// emits it; wire_ui_overlord.ts listens and writes the slot into the mission's canvas state on the main machine, so every open
// screen follows. In-process only: the pane socket and the overlord's UI routes run in the same aux-node.
import { minionCanvas } from "../../mission/src/canvasstate/minion.ts";

export type CanvasSlotName = "main" | "second";

export interface PaneCanvasEvent {
  /** the machine's own node id when the socket knows it (the minion page keys panes by node id) */
  node_id?: string;
  agent_id: string;
  pane_id: string;
  slot: CanvasSlotName;
  /** true when the pane was opened by this call (pane_open), false for canvas_show */
  opened: boolean;
  app?: string;
  url?: string;
  title?: string;
}

const subs = new Set<(e: PaneCanvasEvent) => void>();

export function onPaneCanvas(fn: (e: PaneCanvasEvent) => void): () => void {
  subs.add(fn);
  return () => void subs.delete(fn);
}

export function emitPaneCanvas(e: PaneCanvasEvent): void {
  // the minion page has one canvas (Main canvas): an agent's main slot is what it shows (R44 item 4)
  // R180 part A: an agent showing a pane is an agent move: it does not override the owner's own pick
  if (e.slot === "main") minionCanvas.agentUses(`${e.node_id ?? ""}\0${e.pane_id}`);
  for (const fn of [...subs]) {
    try { fn(e); } catch { /* a listener must not break the pane call */ }
  }
}

// ---- R180: one canvas beside the chat shows the pane the agent acts in ----------------------------------------------------------
// An agent acting on a pane (pane_act / pane_snapshot / pane_open through panes.ts, whoever opened the pane: an owner's attached tab
// counts), a step starting on its pane (the runner's onPaneUse), or a step on another machine (its chat line's acting_pane, missions.ts)
// is a "pane use". The main machine's Operation page listener (wire_ui_overlord.ts) puts it on its mission's one canvas unless the
// owner picked a pane (canvas state agentUsesPane, R180 part A: "Never; your pick stays until you change it"; picking the agent's
// pane resumes following). This machine's minion page canvas follows the same rule for this machine's own panes (minion.ts).

export interface PaneUseEvent {
  pane_id: string;
  /** the agent that acted (absent when the runner says it) */
  agent_id?: string;
  /** the mission of the step (the runner's); filled from the agent through setPaneUseMission when absent */
  mission_id?: string;
  /** set only for a pane on ANOTHER machine (a remote step's chat line); absent = this machine's own pane */
  node_id?: string;
}

const useSubs = new Set<(e: PaneUseEvent) => void>();
let missionOfUse: ((agent: string, paneId: string) => string | undefined) | null = null;
let lastLocalPane = "";

export function onPaneUse(fn: (e: PaneUseEvent) => void): () => void {
  useSubs.add(fn);
  return () => void useSubs.delete(fn);
}

/** The node's mission runner answers which mission an agent's running step belongs to (and remembers the pane for its chat lines). */
export function setPaneUseMission(fn: ((agent: string, paneId: string) => string | undefined) | null): () => void {
  missionOfUse = fn;
  return () => {
    if (missionOfUse === fn) missionOfUse = null;
  };
}

/** The pane an agent on this machine last acted on ("" = none yet): the minion page names it "agent is here". */
export function agentPaneHere(): string {
  return lastLocalPane;
}

export function emitPaneUse(e: PaneUseEvent): void {
  if (!e.pane_id) return;
  let mission_id = e.mission_id;
  if (!mission_id && e.agent_id && missionOfUse) {
    try {
      mission_id = missionOfUse(e.agent_id, e.pane_id);
    } catch { /* a resolver failure must not break the pane call */ }
  }
  if (e.node_id === undefined) {
    lastLocalPane = e.pane_id;
    // R180 part A: followed unless the owner's own pick holds (minion.ts agentUses)
    minionCanvas.agentUses(`\0${e.pane_id}`);
  }
  const ev: PaneUseEvent = { ...e, ...(mission_id ? { mission_id } : {}) };
  for (const fn of [...useSubs]) {
    try { fn(ev); } catch { /* a listener must not break the pane call */ }
  }
}

/** R180: a remote step's chat line (task.progress) that names its pane, as a pane use of that machine; null when it names none. */
export function paneUseOfProgress(from: string, payload: Record<string, unknown> | undefined): PaneUseEvent | null {
  const pane = payload?.["acting_pane"];
  const mission = payload?.["mission_id"];
  if (!from || typeof pane !== "string" || !pane || typeof mission !== "string" || !mission) return null;
  return { node_id: from, mission_id: mission, pane_id: pane.slice(0, 128) };
}

/** The agent-facing names (main, canvas2) as the Operation page's slots. */
export function slotOf(v: unknown): CanvasSlotName | null {
  return v === "main" ? "main" : v === "canvas2" ? "second" : null;
}
