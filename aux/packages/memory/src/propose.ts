// Propose a lesson to the overlord (spec 011 design decision 4; docs/spec/03-architecture.md 6.6, PRD E13-S02).
// Order: node item (scope fleet), memory_proposed appended to the ledger, then memory.propose sent. Never a
// direct fleet write: the overlord decides.
import { CoreError, generateUuidV7, type LedgerAppendEventInput, type LedgerAppendReceipt } from "@trellis/aux-sdk";
import type { RememberInput, RememberResult } from "./remember.ts";
import type { Redacted } from "./redact.ts";

export interface ProposeDeps {
  remember: (input: RememberInput) => Promise<RememberResult>;
  send: (msg: { kind: "memory.propose"; payload: Record<string, unknown> }) => Promise<unknown> | unknown;
  redact: (text: string) => Redacted;
  append: (events: LedgerAppendEventInput[]) => Promise<LedgerAppendReceipt[]>;
}

export interface ProposeInput {
  text: string;
  agent_id: string;
  session_id?: string;
  sensitivity?: "public" | "internal" | "secret";
  source_event_ids: string[];
}

export async function proposeFleetMemory(deps: ProposeDeps, input: ProposeInput): Promise<{ proposal_id: string }> {
  const sensitivity = input.sensitivity ?? "internal";
  if (sensitivity === "secret") {
    throw new CoreError({ code: "E_POLICY_FORBID", message: "a secret item is never proposed to the fleet" });
  }
  const text = deps.redact(input.text).text;
  const item = await deps.remember({
    text,
    agent_id: input.agent_id,
    ...(input.session_id !== undefined ? { session_id: input.session_id } : {}),
    scope: "fleet",
    sensitivity,
    source_event_ids: input.source_event_ids,
  });
  const proposal_id = generateUuidV7();
  const payload = { proposal_id, item_id: item.item_id, text, sensitivity, source_event_ids: input.source_event_ids };
  await deps.append([
    { kind: "memory_proposed", agent_id: input.agent_id, session_id: input.session_id ?? null, sensitivity, payload },
  ] as LedgerAppendEventInput[]);
  await deps.send({ kind: "memory.propose", payload: { ...payload, scope: "fleet" } });
  return { proposal_id };
}
