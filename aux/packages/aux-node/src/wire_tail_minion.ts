// Minion wiring of update.offer to the updater (spec 013 design decision 6, tasks.md Contracts update.offer / update_result;
// T183). Reached from fleet.ts startFleet (minion branch) next to wireTrustMinion, with the intake pause hook fleet.ts builds.
// D11 (v1.1.1): the updater also waits until this machine is idle (no chat turn, mission step or background job), read from
// this process's background gate (restart.ts machineBusy), at most 30 minutes.
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { createUpdater } from "../../fleet/src/minion/update.ts";
import { nodeBackground } from "./background.ts";
import type { TailConfig } from "./config.ts";
import { machineBusy } from "./restart.ts";
import type { FleetCorePort } from "./fleet.ts";
import type { Disposer } from "./wire_trust_minion.ts";

/** The minion task intake as the updater drains it. */
export interface IntakeHandle {
  pause(): void;
  resume(): void;
  running(): number;
}

export interface TailMinionDeps {
  port: FleetCorePort;
  intake: IntakeHandle;
  config: TailConfig;
  onError: (err: unknown) => void;
  /** aux state dir holding the pending-update file; fleet.ts passes the aux state dir; <tmpdir>/trellis-aux-state only when none is given (unit tests). */
  stateDir?: string;
  /** D11: what keeps this machine busy (empty = idle); default this process's background gate (machineBusy). */
  busy?: () => string[];
}

export function wireTailMinion(deps: TailMinionDeps): Disposer {
  const dir = deps.stateDir ?? path.join(os.tmpdir(), "trellis-aux-state");
  fs.mkdirSync(dir, { recursive: true });
  const updater = createUpdater({
    call: (method, params) => deps.port.call(method, params),
    append: (kind, payload) => deps.port.ledgerAppend([{ kind, sensitivity: "internal", payload: payload as Record<string, unknown> }]),
    intake: deps.intake,
    drainS: deps.config.updates.drain_s,
    stateFile: path.join(dir, "pending-update.json"),
    now: () => new Date(),
    busy: deps.busy ?? (() => machineBusy(nodeBackground().gate)),
  });
  const unsub = deps.port.subscribe(["update.offer"], (d) => {
    updater.onOffer(d.envelope.payload).catch(deps.onError);
  });
  updater.resume().catch(deps.onError);
  return unsub;
}
