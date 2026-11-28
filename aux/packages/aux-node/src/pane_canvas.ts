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
  if (e.slot === "main") minionCanvas.setMain(`${e.node_id ?? ""}\0${e.pane_id}`);
  for (const fn of [...subs]) {
    try { fn(e); } catch { /* a listener must not break the pane call */ }
  }
}

/** The agent-facing names (main, canvas2) as the Operation page's slots. */
export function slotOf(v: unknown): CanvasSlotName | null {
  return v === "main" ? "main" : v === "canvas2" ? "second" : null;
}
