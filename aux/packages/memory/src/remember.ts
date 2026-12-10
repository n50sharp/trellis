// remember: ledger first, then index synchronously, so recall sees the item when the call returns.
// Specification references:
// - schema/v1/aux-api.json bus memory.remember (scan refuses with E_POLICY_FORBID; memory_write op add, and op
//   close for the superseded item, appended first; then indexed)
// - docs/spec/05-design.md 3.2 memory_write payload {item_id, op, scope, sensitivity, text, valid_from, valid_to?,
//   source_event_ids[]}
// - docs/spec/01-prd.md E03-S03 (a superseding fact closes the old one, never deletes; every item links to a
//   ledger event), E03-S01 (no committed item lost after kill -9)
// - research/v1.1-memory-skills/05-v1.1.1-design.md D1 (M8 facts with time): optional subject + kind; a new open value of
//   the same (agent, subject, kind) closes the open one (history kept, one memory_write op close as for supersedes).
// Reuse: mnemosyne core/triples.py TripleStore.add (end the current triple of the same subject + predicate, then add the
//   new one with valid_from) -> remember's fact path; shape only, the value stays a memory item (no second store).

import {
  CoreError,
  generateUuidV7,
  type LedgerAppendEventInput,
  type LedgerAppendReceipt,
  type LedgerEvent,
} from "@trellis/aux-sdk";
import type { NodeDb } from "./db.ts";
import { applyEvents, defaultOriginOf, factKey, type OriginFn } from "./projection.ts";
import type { Scope, Sensitivity } from "./recall.ts";
import { normAgent } from "./text.ts";

export interface RememberInput {
  text: string;
  agent_id: string;
  session_id?: string;
  scope?: Scope;
  project?: string;
  sensitivity?: Sensitivity;
  importance?: number;
  confidence?: number;
  supersedes?: string;
  source_event_ids: string[];
  valid_from?: string;
  valid_to?: string;
  /** D1: what the fact is about (owner), with kind (timezone). Both or neither; short lowercase words. */
  subject?: string;
  kind?: string;
}

export interface RememberResult {
  item_id: string;
  /** The memory_write op add event. */
  event_id: string;
  /** The item closed by supersedes, or the open value of the same fact (subject + kind), if any. */
  closed?: string;
}

export type ScanResult = { ok: true } | { ok: false; reason: string };
/** Injection and exfiltration scan (T033 plugs the T032 scanner). */
export type ScanFn = (text: string) => ScanResult | Promise<ScanResult>;
/** Ledger append (T033 passes CoreClient.ledgerAppend). */
export type AppendFn = (events: LedgerAppendEventInput[]) => Promise<LedgerAppendReceipt[]>;

export interface RememberDeps {
  append: AppendFn;
  scan?: ScanFn;
  originOf?: OriginFn;
  /** Clock (ms since epoch) for valid_from / valid_to; tests pin it. */
  now?: () => number;
}

export const allowAll: ScanFn = () => ({ ok: true });

const SCOPES = new Set<string>(["node", "project", "fleet"]);
const SENS = new Set<string>(["public", "internal", "secret"]);
export const MAX_ITEM_CHARS = 16_000;

function bad(message: string): CoreError {
  return new CoreError({ code: "E_BAD_REQUEST", message });
}

interface OldItem {
  item_id: string;
  agent_id: string | null;
  scope: string;
  project: string | null;
  sensitivity: string;
  text: string;
  valid_from: string;
  valid_to: string | null;
  source_event_ids: string;
}

/** Build receipts into event records and index them (shared with forget). */
export async function appendAndIndex(
  db: NodeDb,
  inputs: LedgerAppendEventInput[],
  deps: Pick<RememberDeps, "append" | "originOf" | "now">,
): Promise<LedgerAppendReceipt[]> {
  const receipts = await deps.append(inputs);
  if (!Array.isArray(receipts) || receipts.length !== inputs.length) {
    throw new CoreError({ code: "E_UNAVAILABLE", message: "ledger.append returned no receipt for every event" });
  }
  const nowIso = new Date((deps.now ?? Date.now)()).toISOString();
  const events: LedgerEvent[] = inputs.map((inp, i) => {
    const r = receipts[i]!;
    return {
      seq: r.seq,
      event_id: r.event_id,
      node_id: "",
      ts: r.ts ?? nowIso,
      agent_id: inp.agent_id ?? null,
      session_id: inp.session_id ?? null,
      turn_id: inp.turn_id ?? null,
      kind: inp.kind,
      principal: "",
      sensitivity: inp.sensitivity,
      payload: inp.payload,
      payload_hash: "",
      prev_hash: r.prev_hash ?? "",
      hash: r.hash,
    };
  });
  applyEvents(db, events, deps.originOf ?? defaultOriginOf);
  await db.embeddings.catchUp();
  return receipts;
}

/**
 * Remember a fact: validate, scan, append memory_write (add, plus close for a superseded item) to the ledger,
 * then index from the receipts before returning.
 */
export async function remember(db: NodeDb, input: RememberInput, deps: RememberDeps): Promise<RememberResult> {
  const agent = normAgent(input.agent_id);
  if (agent === null) throw bad("remember: agent_id is required");
  if (typeof input.text !== "string" || input.text.trim().length === 0) throw bad("remember: text is required");
  if (input.text.length > MAX_ITEM_CHARS) throw bad(`remember: text is longer than ${MAX_ITEM_CHARS} characters`);
  const sources = Array.isArray(input.source_event_ids)
    ? input.source_event_ids.filter((s) => typeof s === "string" && s.length > 0)
    : [];
  if (sources.length === 0) throw bad("remember: at least one source_event_id is required");
  const scope = input.scope ?? "node";
  if (!SCOPES.has(scope)) throw bad(`remember: bad scope ${String(scope)}`);
  const sensitivity = input.sensitivity ?? "internal";
  if (!SENS.has(sensitivity)) throw bad(`remember: bad sensitivity ${String(sensitivity)}`);
  if (input.importance !== undefined && !(input.importance >= 0 && input.importance <= 1)) {
    throw bad("remember: importance must be in 0..1");
  }
  if (scope === "project" && (input.project === undefined || input.project === "")) {
    throw bad("remember: scope project needs a project");
  }

  let subject: string | null = null;
  let kind: string | null = null;
  if (input.subject !== undefined || input.kind !== undefined) {
    subject = factKey(input.subject);
    kind = factKey(input.kind);
    if (subject === null || kind === null) {
      throw bad("remember: subject and kind go together, each a few lowercase words (for example owner and timezone)");
    }
  }

  const verdict = await (deps.scan ?? allowAll)(input.text);
  if (!verdict.ok) {
    throw new CoreError({ code: "E_POLICY_FORBID", message: `remember refused by scan: ${verdict.reason}` });
  }

  let old: OldItem | undefined;
  if (input.supersedes !== undefined) {
    old = db.stmt("SELECT * FROM memory_items WHERE item_id = ?").get(input.supersedes) as OldItem | undefined;
    if (old === undefined) throw new CoreError({ code: "E_NOT_FOUND", message: `item ${input.supersedes} not found` });
    if (old.agent_id !== null && old.agent_id !== agent) {
      // Do not reveal another agent's secret items: they are "not found" to this agent.
      if (old.sensitivity === "secret") throw new CoreError({ code: "E_NOT_FOUND", message: `item ${input.supersedes} not found` });
      throw new CoreError({ code: "E_FORBIDDEN", message: `item ${input.supersedes} belongs to another agent` });
    }
  }

  const nowIso = new Date((deps.now ?? Date.now)()).toISOString();
  const validFrom = input.valid_from ?? nowIso;
  let validTo = input.valid_to;
  const itemId = generateUuidV7();

  // Items to close: the explicit supersedes (closed now, as before), then the open values of the same fact. A fact value
  // closes when the new one starts (valid_to = the new valid_from, so "true on <date>" has no gap); a new value that starts
  // before the open one is history: it ends where the open one starts and closes nothing.
  const closes: { item: OldItem; at: string }[] = [];
  if (old !== undefined && (old.valid_to === null || old.valid_to > nowIso)) closes.push({ item: old, at: nowIso });
  if (subject !== null && kind !== null) {
    const open = db
      .stmt(
        "SELECT m.* FROM memory_facts f JOIN memory_items m ON m.item_id = f.item_id WHERE f.agent_id = ? AND f.subject = ? " +
          "AND f.kind = ? AND (f.valid_to IS NULL OR f.valid_to > ?) ORDER BY f.valid_from ASC, f.item_id ASC",
      )
      .all(agent, subject, kind, nowIso) as unknown as OldItem[];
    for (const f of open) {
      if (closes.some((c) => c.item.item_id === f.item_id)) continue;
      if (validFrom < f.valid_from) {
        if (validTo === undefined || validTo > f.valid_from) validTo = f.valid_from;
        continue;
      }
      closes.push({ item: f, at: validFrom });
    }
  }

  const add: Record<string, unknown> = {
    item_id: itemId,
    op: "add",
    scope,
    sensitivity,
    text: input.text,
    valid_from: validFrom,
    importance: input.importance ?? 0.5,
    source_event_ids: sources,
  };
  if (input.project !== undefined) add.project = input.project;
  if (input.confidence !== undefined) add.confidence = input.confidence;
  if (validTo !== undefined) add.valid_to = validTo;
  const supersedes = input.supersedes ?? closes[0]?.item.item_id;
  if (supersedes !== undefined) add.supersedes = supersedes;
  if (subject !== null && kind !== null) {
    add.subject = subject;
    add.kind = kind;
  }

  const base = { kind: "memory_write" as const, agent_id: input.agent_id, session_id: input.session_id ?? null };
  const events: LedgerAppendEventInput[] = [{ ...base, sensitivity, payload: add }];
  for (const c of closes) {
    const close: Record<string, unknown> = {
      item_id: c.item.item_id,
      op: "close",
      scope: c.item.scope,
      sensitivity: c.item.sensitivity,
      text: c.item.text,
      valid_from: c.item.valid_from,
      valid_to: c.at,
      superseded_by: itemId,
      reason: `superseded by ${itemId}`,
      source_event_ids: JSON.parse(c.item.source_event_ids) as string[],
    };
    events.push({ ...base, sensitivity: c.item.sensitivity as Sensitivity, payload: close });
  }

  const receipts = await appendAndIndex(db, events, deps);
  const out: RememberResult = { item_id: itemId, event_id: receipts[0]!.event_id };
  if (closes.length > 0) out.closed = closes[0]!.item.item_id;
  return out;
}

/** Close an item with a reason (forget in this release; tombstones are R2). Ledger first, then index. */
export async function closeItem(
  db: NodeDb,
  itemId: string,
  reason: string,
  ctx: { agent_id: string; session_id?: string },
  deps: Pick<RememberDeps, "append" | "originOf" | "now">,
): Promise<{ event_id: string }> {
  const agent = normAgent(ctx.agent_id);
  const old = db.stmt("SELECT * FROM memory_items WHERE item_id = ?").get(itemId) as OldItem | undefined;
  if (old === undefined || (old.agent_id !== null && old.agent_id !== agent && old.sensitivity === "secret")) {
    throw new CoreError({ code: "E_NOT_FOUND", message: `item ${itemId} not found` });
  }
  if (old.agent_id !== null && old.agent_id !== agent) {
    throw new CoreError({ code: "E_FORBIDDEN", message: `item ${itemId} belongs to another agent` });
  }
  const nowIso = new Date((deps.now ?? Date.now)()).toISOString();
  const receipts = await appendAndIndex(
    db,
    [
      {
        kind: "memory_write",
        agent_id: ctx.agent_id,
        session_id: ctx.session_id ?? null,
        sensitivity: old.sensitivity as Sensitivity,
        payload: {
          item_id: itemId,
          op: "close",
          scope: old.scope,
          sensitivity: old.sensitivity,
          text: old.text,
          valid_from: old.valid_from,
          valid_to: nowIso,
          reason,
          source_event_ids: JSON.parse(old.source_event_ids) as string[],
        },
      },
    ],
    deps,
  );
  return { event_id: receipts[0]!.event_id };
}
