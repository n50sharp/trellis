// Minion change-proposal wiring point (spec 011 T135; behaviour lands in T145 and T147). A no-op until then.
import type { ChangesConfig } from "./config.ts";
import type { FleetMemoryHandle } from "./wire_fleetmem.ts";

export type Disposer = () => void | Promise<void>;

export interface ChangesMinionDeps {
  port: unknown;
  fleetmem: FleetMemoryHandle;
  config: ChangesConfig;
  onError?: (err: unknown) => void;
}

export function wireChangesMinion(_deps: ChangesMinionDeps): Disposer {
  return () => {};
}
