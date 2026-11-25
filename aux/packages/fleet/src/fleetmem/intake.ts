// Overlord intake of memory.propose (spec 011 design decision 4 and scenario 1, T140).
// A proposal is accepted or rejected with a reason by rule; there is no owner approval for a lesson.
// Records memory_proposed (unless the minion's replicated) and memory_decided on the ledger.

import type { FleetMemoryStore, FleetMemoryItem } from "./store.ts";

export interface IntakeDelivery {
  from?: string;
  envelope: { kind?: string; sender?: string; payload?: unknown };
}

export interface IntakeDeps {
  store: FleetMemoryStore;
  append: (events: { kind: string; payload: Record<string, unknown>; sensitivity?: string }[]) => Promise<unknown>;
  /** Redaction check (T139 redactForFleet): returns text with secrets masked. Default: a built-in pattern check. */
  redact?: (text: string) => string;
  /** True when the minion's memory_proposed already replicated to this ledger. */
  replicated?: (proposal_id: string) => boolean;
  approvedBy?: string;
  now?: () => Date;
}

export interface IntakeResult {
  decision: "accepted" | "rejected";
  reason: string;
  proposal_id: string;
  version?: number;
  item?: FleetMemoryItem;
}

const SECRET_RES = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:sk|pk|ghp|gho|xox[bap])[-_][A-Za-z0-9_-]{16,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\b(?:api[_-]?key|secret|token|password|passwd)\s*[:=]\s*\S{6,}/i,
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}/,
];

export function defaultRedact(text: string): string {
  let out = text;
  for (const re of SECRET_RES) out = out.replace(new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`), "[redacted]");
  return out;
}

export async function intakeMemoryProposal(deps: IntakeDeps, delivery: IntakeDelivery): Promise<IntakeResult> {
  const p = (delivery.envelope.payload ?? {}) as Record<string, unknown>;
  const proposal_id = String(p.proposal_id ?? "");
  const item_id = String(p.item_id ?? "");
  const text = typeof p.text === "string" ? p.text : "";
  const from = delivery.from || delivery.envelope.sender || "";
  const { store } = deps;
  const now = (deps.now ?? (() => new Date()))();

  const prior = store.proposal(proposal_id);
  if (prior && prior.state !== "pending") {
    return { decision: prior.state as "accepted" | "rejected", reason: prior.reason, proposal_id };
  }

  if (!deps.replicated?.(proposal_id)) {
    await deps.append([
      {
        kind: "memory_proposed",
        payload: {
          proposal_id,
          item_id,
          text,
          sensitivity: p.sensitivity === "public" ? "public" : "internal",
          source_event_ids: Array.isArray(p.source_event_ids) ? p.source_event_ids : [],
        },
        sensitivity: "internal",
      },
    ]);
  }
  store.setProposal(proposal_id, "pending");

  const redact = deps.redact ?? defaultRedact;
  let decision: "accepted" | "rejected" = "accepted";
  let reason = "accepted";
  let item: FleetMemoryItem | undefined;
  if (!proposal_id || !item_id || !text) {
    decision = "rejected";
    reason = "malformed proposal";
  } else if (redact(text) !== text) {
    decision = "rejected";
    reason = "secret pattern";
  } else if (store.findLiveByText(text)) {
    decision = "rejected";
    reason = "duplicate";
  } else {
    item = store.append({
      item_id,
      kind: "lesson",
      text,
      source_node: from,
      proposal_id,
      approved_by: deps.approvedBy ?? "overlord",
      valid_from: now.toISOString(),
    });
  }
  store.setProposal(proposal_id, decision, reason);
  const payload: Record<string, unknown> = { proposal_id, decision, reason };
  if (item) payload.version = item.version;
  await deps.append([{ kind: "memory_decided", payload, sensitivity: "internal" }]);
  return { decision, reason, proposal_id, ...(item ? { version: item.version, item } : {}) };
}
