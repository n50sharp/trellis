// R44 item 4: the minion page has one canvas. Which pane it shows is kept here, on the machine, so every screen open on
// the minion page follows it (the page polls GET /mission/api/minion/canvas). In memory: a restart of the node goes back to the newest pane.
// R180 part A (Cheng 8 Dec, "Never; your pick stays until you change it"): with no owner pick the canvas follows the pane this
// machine's agent acts in (agentUses). The owner's pick (setMain, the page's POST) then stays until the owner changes it; picking
// the agent's own pane (or "No pane") makes the canvas follow the agent again.
export interface MinionCanvas {
  /** owner_pick: true while the owner's own pick holds (the agent's panes do not move the canvas). */
  get(): { main?: string; owner_pick?: true };
  /** The owner's pick (the minion page's picker / Open app / close). */
  setMain(key: string): void;
  /** R180: this machine's agent acted on pane `key` (`<node>\0<pane>` or `\0<pane>`): shown unless the owner's pick holds. */
  agentUses(key: string): void;
  /** R111b: forgets the chosen pane (the page goes back to the newest one) and the owner's pick. */
  clear(): void;
}

const paneOf = (key: string): string => key.slice(key.indexOf("\0") + 1);

export function createMinionCanvas(): MinionCanvas {
  let main: string | undefined;
  let agent = "";
  let ownerPick = false;
  return {
    get: () => (main === undefined ? {} : { main, ...(ownerPick ? { owner_pick: true as const } : {}) }),
    setMain(key) {
      main = key;
      ownerPick = Boolean(key) && paneOf(key) !== paneOf(agent);
    },
    agentUses(key) {
      if (!paneOf(key)) return;
      agent = key;
      if (!ownerPick) main = key;
    },
    clear() {
      main = undefined;
      ownerPick = false;
    },
  };
}

/** The node's one minion canvas state (shared by the minion page routes and the pane socket in the same process). */
export const minionCanvas: MinionCanvas = createMinionCanvas();
