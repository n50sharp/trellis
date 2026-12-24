// The memory service's shared bus rules (param checks, who may act for whom, ledger reads) and its history side:
// history.search / grep / expand and the background agent's reads and writes of another agent's history
// (history.turn, capsule.list, capsule.append, outcome.update). The other memory_*.ts modules build on this one.
// Specification references: docs/spec/03-architecture.md A5; schema/v1/aux-api.json bus history.*;
// docs/78-v110-design.md 6.2 "Writes for another agent".

import { CoreError } from "@trellis/aux-sdk";
import type { LedgerEvent } from "@trellis/aux-sdk";
import { historyExpand, historyGrep, historySearch } from "@trellis/memory";
import type { AppendFn, ReadFn, Scope, Sensitivity } from "@trellis/memory";

import { validateAgentName } from "./config.ts";
import type { MemoryService } from "./memory.ts";

/** The agent that runs background jobs and the only one that may act for another agent here. */
export const BACKGROUND_WRITER = "background";

/**
 * The agent a call acts for. The connected agent by default; the background agent may name another one with
 * `agent` (writes then carry payload.by = "background"); any other agent naming another one is refused.
 */
export function actingFor(caller: string, params: unknown, method: string): { agent: string; by?: "background" } {
  const named = params && typeof params === "object" && !Array.isArray(params) ? (params as Record<string, unknown>).agent : undefined;
  if (named === undefined || named === null || named === caller) return { agent: caller };
  if (typeof named !== "string" || named.trim() === "") throw bad(`${method}: agent must be a non-empty string`);
  if (caller !== BACKGROUND_WRITER) throw new CoreError({ code: "E_FORBIDDEN", message: `${method}: only the background agent may act for another agent` });
  validateAgentName(named);
  return { agent: named, by: "background" };
}

export function backgroundOnly(caller: string, method: string): void {
  if (caller !== BACKGROUND_WRITER) throw new CoreError({ code: "E_FORBIDDEN", message: `${method} is for the background agent only` });
}

/** Adds payload.by to every appended event (a write made by the background agent for another agent). */
export function stampBy(append: AppendFn, by: string | undefined): AppendFn {
  if (by === undefined) return append;
  return (events) => append(events.map((e) => ({ ...e, payload: { ...((e.payload ?? {}) as Record<string, unknown>), by } })));
}

// ---- param validation (E_BAD_REQUEST) ----

export const SCOPES = new Set(["node", "project", "fleet"]);
export const SENS = new Set(["public", "internal", "secret"]);

export function bad(message: string): CoreError {
  return new CoreError({ code: "E_BAD_REQUEST", message });
}

export function obj(params: unknown, method: string): Record<string, unknown> {
  if (params === undefined || params === null) return {};
  if (typeof params !== "object" || Array.isArray(params)) throw bad(`${method}: params must be a JSON object`);
  return params as Record<string, unknown>;
}

export function reqStr(p: Record<string, unknown>, key: string, method: string): string {
  const v = p[key];
  if (typeof v !== "string" || v.trim() === "") throw bad(`${method}: ${key} must be a non-empty string`);
  return v;
}

export function optStr(p: Record<string, unknown>, key: string, method: string): string | undefined {
  const v = p[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string") throw bad(`${method}: ${key} must be a string`);
  return v === "" ? undefined : v;
}

export function optInt(p: Record<string, unknown>, key: string, method: string, max: number): number | undefined {
  const v = p[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > max) throw bad(`${method}: ${key} must be an integer in 1..${max}`);
  return v;
}

export function optBool(p: Record<string, unknown>, key: string, method: string): boolean | undefined {
  const v = p[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "boolean") throw bad(`${method}: ${key} must be a boolean`);
  return v;
}

export function optStrArray(p: Record<string, unknown>, key: string, method: string): string[] | undefined {
  const v = p[key];
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) throw bad(`${method}: ${key} must be an array of strings`);
  return v as string[];
}

/** D1 fact key as memory/src/projection.ts factKey writes it (trimmed, lowercase, single spaces); null when not one. */
export function factKeyOf(v: string | undefined): string | null {
  if (v === undefined) return null;
  const k = v.trim().toLowerCase().replace(/\s+/g, " ");
  return /^[a-z0-9][a-z0-9 _.:-]{0,63}$/.test(k) ? k : null;
}

export function optScope(p: Record<string, unknown>, key: string, method: string): Scope | undefined {
  const v = optStr(p, key, method);
  if (v !== undefined && !SCOPES.has(v)) throw bad(`${method}: ${key} must be node, project or fleet`);
  return v as Scope | undefined;
}

/** Only errors.json codes leave aux: unknown failures become E_INTERNAL. */
export function wireError(err: unknown): CoreError {
  if (err instanceof CoreError) return err;
  return new CoreError({ code: "E_INTERNAL", message: err instanceof Error ? err.message : String(err) });
}

/** The ledger append (stamped `by`) and the service's clock, as @trellis/memory's writers take them. */
export function appendDeps(svc: MemoryService, by?: string): { append: AppendFn; now: (() => number) | undefined } {
  return { append: stampBy(svc.opts.append, by), now: svc.opts.now };
}

/** A ledger agent_id can also be a system writer, which is no agent name. */
export function isAgentName(name: string): boolean {
  try {
    validateAgentName(name);
    return true;
  } catch {
    return false;
  }
}

export function isoNow(svc: MemoryService): string {
  return new Date(svc.now()).toISOString();
}

// ---- ledger reads ----

/** A ledger read that can also filter (core ledger.read filter); coreReadFn's function carries one. */
export type FilteredRead = (fromSeq: number, limit: number, filter: { agent_id?: string; session_id?: string; kinds?: string[] }) => Promise<LedgerEvent[]>;

/** One ledger read from `from`: filtered by core when it can be, else `plainLimit` events of any kind. */
export async function readEvents(read: ReadFn, from: number, limit: number, filter: Parameters<FilteredRead>[2], plainLimit = limit): Promise<LedgerEvent[]> {
  const filtered = (read as ReadFn & { filtered?: FilteredRead }).filtered;
  const res = filtered ? await filtered(from, limit, filter) : await read(from, plainLimit);
  return Array.isArray(res) ? res : (res?.events ?? []);
}

/** Pages of 500 from `from` to the end of the ledger (at most `maxPages`); the caller still checks each event. */
export async function* ledgerPages(read: ReadFn, from: number, filter: Parameters<FilteredRead>[2], maxPages: number): AsyncGenerator<LedgerEvent[]> {
  for (let page = 0; page < maxPages; page++) {
    const events = await readEvents(read, from, 500, filter);
    yield events;
    if (events.length < 500) return;
    from = events[events.length - 1]!.seq + 1;
  }
}

/** The owner's text of a user_msg event (content text blocks, else payload.text). */
export function userTextOf(ev: LedgerEvent): string {
  const p = (ev.payload ?? {}) as { content?: Array<{ type?: string; text?: string }>; text?: string };
  if (Array.isArray(p.content)) return p.content.filter((b) => b?.type === "text").map((b) => b.text ?? "").join("");
  return typeof p.text === "string" ? p.text : "";
}

/** The append of a Notes or SkillStore write: the event is `agent`'s (and says `by` when the background agent writes it). */
export function agentAppend(svc: MemoryService, agent: string, by?: string): (events: ReadonlyArray<{ kind: string; sensitivity?: string; payload: unknown }>) => Promise<void> {
  const append = stampBy(svc.opts.append, by);
  return async (events) => {
    await append(events.map((e) => ({ kind: e.kind, agent_id: agent, session_id: null, turn_id: null, sensitivity: e.sensitivity ?? "internal", payload: e.payload })) as never);
  };
}

// ---- bus: history.* (sync first so the agent's own latest events are searchable) ----

export async function searchHistory(svc: MemoryService, agent: string, params: unknown): Promise<{ groups: unknown[] }> {
  const m = "history.search";
  const p = obj(params, m);
  const q: Parameters<typeof historySearch>[1] = { query: reqStr(p, "query", m), agent_id: agent };
  const sid = optStr(p, "session_id", m);
  if (sid !== undefined) q.session_id = sid;
  const limit = optInt(p, "limit", m, 500);
  if (limit !== undefined) q.limit = limit;
  try {
    await svc.sync();
    return historySearch(svc.db, q);
  } catch (err) {
    throw wireError(err);
  }
}

export async function grepHistory(svc: MemoryService, agent: string, params: unknown): Promise<{ matches: unknown[] }> {
  const m = "history.grep";
  const p = obj(params, m);
  const q: Parameters<typeof historyGrep>[1] = { pattern: reqStr(p, "pattern", m), agent_id: agent };
  const sid = optStr(p, "session_id", m);
  if (sid !== undefined) q.session_id = sid;
  const kinds = optStrArray(p, "kinds", m);
  if (kinds !== undefined && kinds.length > 0) q.kinds = kinds;
  const limit = optInt(p, "limit", m, 1000);
  if (limit !== undefined) q.limit = limit;
  try {
    await svc.sync();
    return { matches: historyGrep(svc.db, q).matches };
  } catch (err) {
    throw wireError(err);
  }
}

export async function expandHistory(svc: MemoryService, agent: string, params: unknown): Promise<{ events: LedgerEvent[] }> {
  const m = "history.expand";
  const p = obj(params, m);
  const capsuleId = reqStr(p, "capsule_id", m);
  const limit = optInt(p, "limit", m, 100_000);
  try {
    await svc.sync();
    const opts: { agent_id: string; limit?: number } = { agent_id: agent };
    if (limit !== undefined) opts.limit = limit;
    const r = await historyExpand(svc.db, capsuleId, svc.opts.read, opts);
    return { events: r.events };
  } catch (err) {
    throw wireError(err);
  }
}

// ---- reads and writes of the background agent for another agent ----

/** Events of one session from fromSeq on (a filtered core read when there is one; else pages of the whole ledger). */
async function sessionEvents(svc: MemoryService, agent: string, sessionId: string): Promise<LedgerEvent[]> {
  const row = svc.db.stmt("SELECT MIN(seq) AS s FROM ledger_events WHERE session_id = ?").get(sessionId) as { s: number | bigint | null } | undefined;
  let from = row?.s !== null && row?.s !== undefined ? Number(row.s) : 1;
  const out: LedgerEvent[] = [];
  for await (const events of ledgerPages(svc.opts.read, from, { agent_id: agent, session_id: sessionId }, 200)) {
    for (const ev of events) if (ev.session_id === sessionId && (ev.agent_id ?? agent) === agent) out.push(ev);
  }
  return out;
}

/**
 * bus history.turn {agent, turn_id, session_id?} (background only): the events of one turn (to rebuild the review
 * digest, design 6.1) and the text of the owner's next message in that session, if any (the late owner_signal). The
 * session comes from the turn's outcome record when not given (a review job knows only the turn).
 */
export async function turnHistory(svc: MemoryService, caller: string, params: unknown): Promise<{ events: LedgerEvent[]; next_user_text?: string }> {
  const m = "history.turn";
  backgroundOnly(caller, m);
  const p = obj(params, m);
  const { agent } = actingFor(caller, p, m);
  const turnId = reqStr(p, "turn_id", m);
  try {
    await svc.sync().catch(() => undefined);
    const row = svc.db.stmt("SELECT session_id FROM outcomes WHERE turn_id = ?").get(turnId) as { session_id: string | null } | undefined;
    const sessionId = optStr(p, "session_id", m) ?? row?.session_id ?? undefined;
    if (sessionId === undefined) return { events: [] };
    const all = await sessionEvents(svc, agent, sessionId);
    const events = all.filter((e) => e.turn_id === turnId);
    const lastSeq = events.length ? events[events.length - 1]!.seq : -1;
    const next = lastSeq < 0 ? undefined : all.find((e) => e.seq > lastSeq && e.kind === "user_msg" && e.turn_id !== turnId);
    const text = next ? userTextOf(next) : undefined;
    return { events, ...(text !== undefined ? { next_user_text: text } : {}) };
  } catch (err) {
    throw wireError(err);
  }
}

/** bus capsule.list {agent} (background only): that agent's capsule_created events, oldest first. */
export async function listCapsules(svc: MemoryService, caller: string, params: unknown): Promise<{ events: LedgerEvent[] }> {
  const m = "capsule.list";
  backgroundOnly(caller, m);
  const { agent } = actingFor(caller, obj(params, m), m);
  const out: LedgerEvent[] = [];
  try {
    for await (const events of ledgerPages(svc.opts.read, 1, { agent_id: agent, kinds: ["capsule_created"] }, 10_000)) {
      for (const ev of events) if (ev.kind === "capsule_created" && ev.agent_id === agent) out.push(ev);
    }
    return { events: out };
  } catch (err) {
    throw wireError(err);
  }
}

/**
 * bus capsule.append {agent, events: [{kind: "capsule_created", session_id?, payload, sensitivity?}]} (background only):
 * a handover capsule made by the background agent, appended as that agent's (payload.by = "background").
 */
export async function appendCapsules(svc: MemoryService, caller: string, params: unknown): Promise<{ event_ids: string[] }> {
  const m = "capsule.append";
  backgroundOnly(caller, m);
  const p = obj(params, m);
  const { agent, by } = actingFor(caller, p, m);
  if (!Array.isArray(p.events) || p.events.length === 0 || p.events.length > 20) throw bad(`${m}: events must be 1..20 capsule_created events`);
  const events = p.events.map((raw, i) => {
    const e = obj(raw, `${m} events[${i}]`);
    if (e.kind !== "capsule_created") throw bad(`${m}: only capsule_created events`);
    const sens = optStr(e, "sensitivity", m) ?? "internal";
    if (!SENS.has(sens)) throw bad(`${m}: sensitivity must be public, internal or secret`);
    return {
      kind: "capsule_created",
      agent_id: agent,
      session_id: optStr(e, "session_id", m) ?? null,
      turn_id: null,
      sensitivity: sens as Sensitivity,
      payload: obj(e.payload, `${m} payload`),
    };
  });
  try {
    const receipts = (await stampBy(svc.opts.append, by ?? BACKGROUND_WRITER)(events as never)) as unknown as Array<{ event_id?: string }>;
    svc.kick();
    return { event_ids: (Array.isArray(receipts) ? receipts : []).map((r) => r?.event_id ?? "").filter(Boolean) };
  } catch (err) {
    throw wireError(err);
  }
}

/**
 * bus outcome.update {agent, payload} (background only): the late owner_signal, the second turn_outcome of a turn with
 * `update: true` (agent-runtime outcome.ts ownerSignalUpdate), appended as that agent's.
 */
export async function updateOutcome(svc: MemoryService, caller: string, params: unknown): Promise<{ event_id: string }> {
  const m = "outcome.update";
  backgroundOnly(caller, m);
  const p = obj(params, m);
  const { agent, by } = actingFor(caller, p, m);
  const payload = obj(p.payload, `${m} payload`);
  if (payload.update !== true || typeof payload.turn_id !== "string" || payload.review !== undefined) {
    throw bad(`${m}: payload must be a turn_outcome update (update: true, turn_id, no review)`);
  }
  try {
    const receipts = (await stampBy(svc.opts.append, by ?? BACKGROUND_WRITER)([
      {
        kind: "turn_outcome",
        agent_id: agent,
        session_id: typeof payload.session_id === "string" ? payload.session_id : null,
        turn_id: payload.turn_id,
        sensitivity: "internal",
        payload,
      },
    ] as never)) as unknown as Array<{ event_id?: string }>;
    svc.kick();
    return { event_id: (Array.isArray(receipts) ? receipts[0]?.event_id : undefined) ?? "" };
  } catch (err) {
    throw wireError(err);
  }
}
