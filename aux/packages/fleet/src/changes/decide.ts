// Owner decision on a stored change (spec 011 design decision 3 and scenarios 3 and 5, T146).
// approve: state approved, change_decided on the ledger, one fleet_memory skill item (every minion adopts by pull).
// reject: state rejected with the note, nothing recorded in memory. The approval record IS the change_decided event.
import type { FleetMemoryStore, FleetMemoryItem } from "../fleetmem/store.ts";
import { intakeChange, whatOf, type AppendFn, type IntakeDeps, type IntakeDelivery } from "./intake.ts";
import { ChangeStore, type ChangeRecord } from "./store.ts";

export interface DecideDeps {
  store: ChangeStore;
  memory: FleetMemoryStore;
  append: AppendFn;
  now?: () => Date;
}

export interface DecideInput {
  decision: "approve" | "reject" | "deny";
  note?: string;
  by: string;
}

export interface DecideResult {
  proposal_id: string;
  state: "approved" | "rejected";
  /** Fleet memory version of the recorded skill item (approve only), for the rollout (T149). */
  version?: number;
  item?: FleetMemoryItem;
}

function fail(code: string, msg: string): never {
  throw Object.assign(new Error(`${code}: ${msg}`), { code });
}

export async function decideChange(deps: DecideDeps, proposal_id: string, input: DecideInput): Promise<DecideResult> {
  const rec = deps.store.get(proposal_id);
  if (!rec) fail("E_NOT_FOUND", `no change ${proposal_id}`);
  if (rec.state !== "pending") return { proposal_id, state: rec.state };
  const approve = input.decision === "approve";
  const by = input.by.includes(":") ? input.by : `human:${input.by}`;
  const at = (deps.now ?? (() => new Date()))().toISOString();
  let item: FleetMemoryItem | undefined;
  if (approve) {
    const item_id = `skill:${rec.name}`;
    const prev = deps.memory.since(0).filter((i) => i.item_id === item_id).pop();
    item = deps.memory.append({
      item_id,
      kind: "skill",
      skill: { name: rec.name, files: rec.files },
      source_node: rec.minion,
      proposal_id,
      approved_by: by,
      valid_from: at,
      ...(prev ? { supersedes: item_id } : {}),
    });
  }
  deps.store.decide(proposal_id, approve ? "approved" : "rejected", by, input.note, at);
  await deps.append([
    {
      kind: "change_decided",
      payload: {
        proposal_id,
        tier: rec.tier,
        decision: approve ? "approved" : "rejected",
        decided_by: by,
        what: whatOf(rec),
        ...(input.note ? { note: input.note } : {}),
        ...(rec.mission_id ? { mission_id: rec.mission_id } : {}),
        ...(rec.task_id ? { task_id: rec.task_id } : {}),
        ...(item ? { version: item.version } : {}),
      },
      sensitivity: "internal",
    },
  ]);
  return { proposal_id, state: approve ? "approved" : "rejected", ...(item ? { version: item.version, item } : {}) };
}

export interface ChangesService {
  store: ChangeStore;
  intake(delivery: IntakeDelivery): Promise<ChangeRecord>;
  decide(proposal_id: string, input: DecideInput): Promise<DecideResult>;
  list: ChangeStore["list"];
}

/** The changes service the overlord wiring uses (and later cards: gap handler T148, rollout T149). */
export function createChanges(deps: Omit<IntakeDeps, "store"> & { memory: FleetMemoryStore; store?: ChangeStore }): ChangesService {
  const store = deps.store ?? new ChangeStore(deps.memory.db);
  const d = { ...deps, store };
  return {
    store,
    intake: (delivery) => intakeChange(d, delivery),
    decide: (id, input) => decideChange(d, id, input),
    list: (f) => store.list(f),
  };
}
