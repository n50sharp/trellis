// R44 item 4: the minion page has one canvas. Which pane it shows is kept here, on the machine, so every screen open on
// the minion page follows it (the page polls GET /mission/api/minion/canvas). An agent's pane_open canvas "main" sets it
// (aux-node pane socket). In memory: a restart of the node goes back to the newest pane.
export interface MinionCanvas {
  get(): { main?: string };
  setMain(key: string): void;
  /** R111b: forgets the chosen pane (the page goes back to the newest one). */
  clear(): void;
}

export function createMinionCanvas(): MinionCanvas {
  let main: string | undefined;
  return {
    get: () => (main === undefined ? {} : { main }),
    setMain(key) {
      main = key;
    },
    clear() {
      main = undefined;
    },
  };
}

/** The node's one minion canvas state (shared by the minion page routes and the pane socket in the same process). */
export const minionCanvas: MinionCanvas = createMinionCanvas();
