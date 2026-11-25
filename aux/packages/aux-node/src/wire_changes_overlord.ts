// Overlord change intake and decision wiring (spec 011 design decision 3, T146).
// Subscribes change.propose, builds the changes service and exposes the ApprovalsPort `change:` decide.
// The gap handler (T148) and rollout (T149) plug in through `service`/`decide` by their T135 signatures.
import fs from "node:fs";
import path from "node:path";

import { FleetMemoryStore } from "../../fleet/src/fleetmem/store.ts";
import { createChanges, type ChangesService, type DecideInput, type DecideResult } from "../../fleet/src/changes/decide.ts";

export type Disposer = () => void | Promise<void>;

/** The slice of the aux-node FleetCorePort this wiring uses. */
export interface ChangesOverlordPort {
  call<T = unknown>(method: string, params?: unknown): Promise<T>;
  subscribe(kinds: string[], cb: (d: { from?: string; envelope: { kind: string; sender?: string; payload?: unknown } }) => void): () => void;
}

export interface ChangesOverlordDeps {
  port: unknown;
  append: unknown;
  onError?: (err: unknown) => void;
  stateDir?: string;
  /** Default: fleet.db under stateDir (":memory:" without one). */
  memory?: FleetMemoryStore;
  /** The open gap a minion was asked to close (intake.ts IntakeDeps.gapOf). */
  gapOf?: (minion: string) => { mission_id: string; task_id: string } | undefined;
}

export interface ChangesOverlordHandle extends Disposer {
  service: ChangesService;
  /** The fleet memory store approved changes are recorded in (the rollout pushes from it). */
  memory: FleetMemoryStore;
  /** ApprovalsPort for ids `change:<proposal_id>`: approve|deny -> decideChange. */
  decide(request_id: string, p: { decision: "approve" | "deny"; note?: string; by?: string }): Promise<DecideResult>;
}

export function wireChangesOverlord(deps: ChangesOverlordDeps): ChangesOverlordHandle {
  const port = deps.port as ChangesOverlordPort;
  const append = deps.append as Parameters<typeof createChanges>[0]["append"];
  const onError = deps.onError ?? (() => {});
  let dbFile = ":memory:";
  if (deps.stateDir && !deps.memory) {
    fs.mkdirSync(deps.stateDir, { recursive: true });
    dbFile = path.join(deps.stateDir, "fleet.db");
  }
  const memory = deps.memory ?? new FleetMemoryStore(dbFile);
  const service = createChanges({
    memory,
    append,
    ...(deps.gapOf ? { gapOf: deps.gapOf } : {}),
    core: {
      gateRun: (kind, ref) => port.call("gate.run", { kind, candidate_ref: ref }),
      gateReport: (report) => port.call("gate.report", report),
    },
  });
  const unsub = port.subscribe(["change.propose"], (d) => {
    service.intake(d).catch(onError);
  });
  const dispose = (() => {
    unsub();
    if (!deps.memory) memory.db.close();
  }) as ChangesOverlordHandle;
  dispose.service = service;
  dispose.memory = memory;
  dispose.decide = (id, p) => {
    const input: DecideInput = { decision: p.decision, note: p.note, by: p.by ?? "owner" };
    return service.decide(id.startsWith("change:") ? id.slice("change:".length) : id, input);
  };
  return dispose;
}
