// R111: the two ends of the clean-up question (mission/src/cleanup/remote.ts) travel on fleet subscriptions the UI wires already own
// (terminal.run on a minion in wire_ui_minion.ts, terminal.out on the overlord in wire_ui_overlord.ts). missions.ts registers its end
// here and those wires hand the payload over, so no node holds a second subscription for the same kind (the node tests count them).

export interface CleanupMinionHook {
  handle(payload: unknown): Promise<void>;
}
export type CleanupOutHook = (payload: unknown, from?: string) => boolean;

let minion: CleanupMinionHook | null = null;
let out: CleanupOutHook | null = null;

/** Registers (or, with null, clears) this node's answering end. Returns a function that clears it only if still the same one. */
export function setCleanupMinion(h: CleanupMinionHook | null): () => void {
  minion = h;
  return () => { if (minion === h) minion = null; };
}
export function cleanupMinionHook(): CleanupMinionHook | null {
  return minion;
}
export function setCleanupOut(h: CleanupOutHook | null): () => void {
  out = h;
  return () => { if (out === h) out = null; };
}
export function cleanupOutHook(): CleanupOutHook | null {
  return out;
}
