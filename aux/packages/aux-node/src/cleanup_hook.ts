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

// R111b: the stores a node keeps that can hold dead references (canvas slots and window rows, exploring / watching sessions, chats
// marked working). The wire that owns the store registers it here when it is built, and missions.ts (bindCleanup) reads it when the
// finder asks, so the order the wires start in does not matter and a node without a store lists nothing for it.
export interface StoreSlot {
  /** `<mission>/<slot>`: what clearSlot takes back. */
  id: string;
  mission_id: string;
  slot: "main" | "second";
  /** The pane the slot names, and the machine that holds it (judged on that machine). */
  node_id: string;
  pane_id: string;
}
export interface StoreRow {
  id: string;
  mission_id: string;
  node_id: string;
  pane_id: string;
  title?: string;
}
export interface CanvasStore {
  slots(): StoreSlot[] | Promise<StoreSlot[]>;
  rows(): StoreRow[] | Promise<StoreRow[]>;
  clearSlot(id: string): void | Promise<void>;
  clearRow(id: string): void | Promise<void>;
}
export interface SessionRef {
  session_id: string;
  kind: "explore" | "watch";
  /** The window it runs in. */
  pane_id: string;
  /** When the time limit ran out, epoch ms. */
  ends_ms: number;
}
export interface SessionStore {
  sessions(): SessionRef[];
  /** Ends the session, saving nothing. */
  end(session_id: string): Promise<void>;
}
export interface ChatRef {
  chat_id: string;
  /** Epoch ms the turn that marks it working began. */
  since_ms: number;
}
export interface ChatStore {
  working(): ChatRef[];
  /** Takes the working mark off. */
  clear(chat_id: string): void;
}
export interface CleanupStores {
  canvas: CanvasStore;
  sessions: SessionStore;
  chats: ChatStore;
}

const stores: Partial<CleanupStores> = {};

/** Registers a store (or, with null, clears it). Returns a function that clears it only if still the same one. */
export function setCleanupStore<K extends keyof CleanupStores>(key: K, store: CleanupStores[K] | null): () => void {
  if (store) stores[key] = store;
  else delete stores[key];
  return () => { if (stores[key] === store) delete stores[key]; };
}
export function cleanupStore<K extends keyof CleanupStores>(key: K): CleanupStores[K] | undefined {
  return stores[key];
}
