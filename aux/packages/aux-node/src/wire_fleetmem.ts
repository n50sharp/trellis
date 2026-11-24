// Minion fleet-memory wiring point (spec 011 T135; behaviour lands in T140). A no-op until then.
export type Disposer = () => void | Promise<void>;

export interface FleetMemoryDeps {
  /** fleet.send / fleet.subscribe of the local core (the FleetCorePort). */
  port: unknown;
  stateDir?: string;
  onError?: (err: unknown) => void;
}

export type MemoryItemHandler = (item: unknown) => void | Promise<void>;

export interface FleetMemoryHandle {
  dispose: Disposer;
  /** Item handlers by item kind ("skill"), registered by wire_changes_minion.ts (T147). */
  registerHandler(kind: string, fn: MemoryItemHandler): void;
  pullNow(): Promise<void>;
}

export function wireFleetMemory(_deps: FleetMemoryDeps): FleetMemoryHandle {
  return { dispose: () => {}, registerHandler: () => {}, pullNow: async () => {} };
}
