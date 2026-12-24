// What the background clean-up jobs read and write on this machine: memory.agents, the save check (D2:
// memory.save_check_facts, memory.flag_conflict, memory.set_fact) and the nightly sleep pass (D3: memory.sleep_input,
// memory.set_importance). Every one refuses any caller but the background agent.
// Specification references: research/v1.1-memory-skills/05-v1.1.1-design.md D2 (decisions 1-2) and D3 (decision 4).

import { CoreError } from "@trellis/aux-sdk";
import { appendAndIndex, normaliseText } from "@trellis/memory";
import type { ProviderRegistry, Sensitivity } from "@trellis/memory";

import { redactSensitiveText } from "../../aux-sdk/src/redact.ts";
import { bgLastDoneFor, MEMORY_CONFLICT_KIND, memoryConflicts } from "../../memory/src/projection.ts";

import type { MemoryService } from "./memory.ts";
import { actingFor, appendDeps, BACKGROUND_WRITER, backgroundOnly, bad, factKeyOf, isAgentName, ledgerPages, isoNow, obj, optStr, reqStr, userTextOf, wireError } from "./memory_history.ts";

/** One memory item as the save check sees it (memory.save_check_facts). */
export interface SaveCheckItem {
  item_id: string;
  text: string;
  open: boolean;
  sensitivity: string;
  subject?: string;
  kind?: string;
}

/** One owner turn as the sleep pass reads it (the user_msg and the last reply after it in that session). */
export interface SleepTurn {
  event_id: string;
  session_id: string | null;
  ts: string;
  text: string;
  /** The turn's last reply that is not a progress line ("" when none): the job skips a silent scheduled run by it. */
  reply: string;
  sensitivity: string;
  /** user_msg payload.trigger (fleet: another agent's delivery, not the owner). */
  trigger?: string;
}

/** An open item nobody recalled or wrote for SLEEP_STALE_DAYS. */
export interface SleepStaleItem {
  item_id: string;
  text: string;
  importance: number;
  /** When it was last written or recalled (ISO). */
  last_used: string;
}

/** An item not recalled or written for this many days gets lower importance (never closed). */
export const SLEEP_STALE_DAYS = 30;
/** The sleep pass reads at most this many days back (a machine that was off catches up this far). */
export const SLEEP_MAX_DAYS = 7;
/** Importance is never lowered below this (an item is never closed for being old). */
export const SLEEP_IMPORTANCE_FLOOR = 0.1;
const SLEEP_MAX_TURNS = 2000;
const SLEEP_MAX_STALE = 200;
const DAY = 24 * 3_600_000;

/** One background write as `agent`'s: appended, indexed, then the poll is kicked. Returns the event id. */
async function writeFor(svc: MemoryService, agent: string, kind: string, sensitivity: Sensitivity, payload: Record<string, unknown>): Promise<string> {
  try {
    const [rec] = await appendAndIndex(svc.db, [{ kind, agent_id: agent, session_id: null, sensitivity, payload: { ...payload, by: BACKGROUND_WRITER } } as never], appendDeps(svc));
    svc.kick();
    return rec!.event_id;
  } catch (err) {
    throw wireError(err);
  }
}

/** The fact (subject + kind) an item holds a value of, as {subject, kind} params for remember; {} when none. */
export function factOf(svc: MemoryService, itemId: string): { subject?: string; kind?: string } {
  const f = svc.db.stmt("SELECT subject, kind FROM memory_facts WHERE item_id = ?").get(itemId) as { subject: string; kind: string } | undefined;
  return f === undefined ? {} : { subject: f.subject, kind: f.kind };
}

/** bus memory.agents {} (background only): every agent with memory, notes or runs on this machine (never background). */
export async function memoryAgents(svc: MemoryService, caller: string): Promise<{ agents: string[] }> {
  backgroundOnly(caller, "memory.agents");
  const rows = svc.db
    .stmt(
      "SELECT agent_id FROM memory_items WHERE agent_id IS NOT NULL UNION SELECT agent_id FROM ledger_events WHERE agent_id IS NOT NULL " +
        "AND kind IN ('user_msg', 'assistant_msg', 'memory_write', 'skill_run', 'skill_write') ORDER BY agent_id",
    )
    .all() as Array<{ agent_id: string }>;
  return { agents: rows.map((r) => r.agent_id).filter((a) => a !== BACKGROUND_WRITER && isAgentName(a)) };
}

// ---- D2: the save check's reads and writes ----

/** An item of `agent` as the save check sees it (null: none, or another agent's). */
export function checkItem(svc: MemoryService, itemId: string, agent: string, nowIso: string): (SaveCheckItem & { rid: number }) | null {
  const r = svc.db.stmt("SELECT rowid AS rid, item_id, agent_id, text, valid_to, sensitivity FROM memory_items WHERE item_id = ?").get(itemId) as
    | { rid: number | bigint; item_id: string; agent_id: string | null; text: string; valid_to: string | null; sensitivity: string }
    | undefined;
  if (!r || r.agent_id !== agent) return null;
  return { rid: Number(r.rid), item_id: r.item_id, text: r.text, open: r.valid_to === null || r.valid_to > nowIso, sensitivity: r.sensitivity, ...factOf(svc, r.item_id) };
}

/**
 * bus memory.save_check_facts {agent, item_id} (background only, D2): what the save check of one new item needs. `item`: the
 * item (absent when it is not this agent's); `duplicate_of`: an OLDER open item of the same agent with the same normalised
 * text (memory/src/text.ts normaliseText; exact duplicate, no model needed); `similar`: up to 10 older open items that
 * memory.recall finds for the item's text, best first, with recall's score. Only older items: a check judges the new item
 * against what was known before it, so two checks of a pair never close both sides.
 */
export async function saveCheckFacts(svc: MemoryService, caller: string, params: unknown): Promise<{ item?: SaveCheckItem; duplicate_of?: SaveCheckItem; similar: Array<SaveCheckItem & { score: number }> }> {
  const m = "memory.save_check_facts";
  backgroundOnly(caller, m);
  const p = obj(params, m);
  const { agent } = actingFor(caller, p, m);
  const nowIso = isoNow(svc);
  const it = checkItem(svc, reqStr(p, "item_id", m), agent, nowIso);
  if (!it) return { similar: [] };
  const { rid, ...item } = it;
  if (!item.open) return { item, similar: [] };
  const norm = normaliseText(item.text);
  const older = svc.db
    .stmt("SELECT item_id, text FROM memory_items WHERE agent_id = ? AND rowid < ? AND (valid_to IS NULL OR valid_to > ?) ORDER BY rowid")
    .all(agent, rid, nowIso) as Array<{ item_id: string; text: string }>;
  const twin = older.find((o) => normaliseText(o.text) === norm);
  if (twin) {
    const { rid: _r, ...dup } = checkItem(svc, twin.item_id, agent, nowIso)!;
    return { item, duplicate_of: dup, similar: [] };
  }
  const similar: Array<SaveCheckItem & { score: number }> = [];
  try {
    // abstain:false: a candidate search, not an answer; D4's answer-time floor would hide the older value an update replaces
    const hits = await svc.registry.recall({ text: item.text, k: 30, now: svc.now(), abstain: false } as Parameters<ProviderRegistry["recall"]>[0], { agent_id: agent });
    for (const h of hits) {
      if (similar.length >= 10) break;
      if (h.source !== "item" || h.ref === item.item_id || similar.some((s) => s.item_id === h.ref)) continue;
      const c = checkItem(svc, h.ref, agent, nowIso);
      if (!c || !c.open || c.rid >= rid) continue;
      const { rid: _r, ...cand } = c;
      similar.push({ ...cand, score: h.score });
    }
  } catch (err) {
    throw wireError(err);
  }
  return { item, similar };
}

/** Both items of a pair, this agent's and open, or the error the save check gets. */
function openPair(svc: MemoryService, m: string, agent: string, ids: readonly string[], nowIso: string): SaveCheckItem[] {
  return ids.map((id) => {
    const it = checkItem(svc, id, agent, nowIso);
    if (!it) throw new CoreError({ code: "E_NOT_FOUND", message: `${m}: item ${id} not found` });
    if (!it.open) throw new CoreError({ code: "E_CONFLICT", message: `${m}: item ${id} is not in use any more` });
    const { rid: _r, ...item } = it;
    return item;
  });
}

/**
 * bus memory.flag_conflict {agent, a, b, why} (background only, D2 decision 2): one ledger event memory_conflict {a, b, why,
 * by: background} as that agent's; the projection adds one memory_conflicts row. Both items stay open (VAOS librarian
 * rule: flag both sides, never delete a side); the owner settles it in chat (memory_manage keep). A pair already flagged
 * is not written again ({flagged: false}).
 */
export async function flagConflict(svc: MemoryService, caller: string, params: unknown): Promise<{ flagged: boolean; event_id?: string }> {
  const m = "memory.flag_conflict";
  backgroundOnly(caller, m);
  const p = obj(params, m);
  const { agent } = actingFor(caller, p, m);
  const a = reqStr(p, "a", m);
  const b = reqStr(p, "b", m);
  if (a === b) throw bad(`${m}: a and b must be two different items`);
  const nowIso = isoNow(svc);
  const pair = openPair(svc, m, agent, [a, b], nowIso);
  if (memoryConflicts(svc.db, { nowIso, open_only: false, item: a }).some((c) => c.a === b || c.b === b)) return { flagged: false };
  // Why may quote the items or a model answer; it shows on the owner's pages
  const why = redactSensitiveText(optStr(p, "why", m) ?? "").slice(0, 200);
  const sensitivity: Sensitivity = pair.some((x) => x.sensitivity === "secret") ? "secret" : "internal";
  return { flagged: true, event_id: await writeFor(svc, agent, MEMORY_CONFLICT_KIND, sensitivity, { a, b, why }) };
}

/**
 * bus memory.set_fact {agent, item_id, subject, kind} (background only, D2): puts D1's subject + kind on an open item (one
 * memory_write op update; the projection fills memory_facts). Not written when the item already holds that fact, or when
 * another open item of the agent holds it ({set: false}): D1 allows one open value per fact, and the save check settles
 * the old value first (update closes it; a conflict keeps both, so neither gets the fact).
 */
export async function setFact(svc: MemoryService, caller: string, params: unknown): Promise<{ set: boolean; event_id?: string }> {
  const m = "memory.set_fact";
  backgroundOnly(caller, m);
  const p = obj(params, m);
  const { agent } = actingFor(caller, p, m);
  const itemId = reqStr(p, "item_id", m);
  const subject = factKeyOf(reqStr(p, "subject", m));
  const kind = factKeyOf(reqStr(p, "kind", m));
  if (subject === null || kind === null) throw bad(`${m}: subject and kind are a few lowercase words, for example owner and timezone`);
  const nowIso = isoNow(svc);
  const [item] = openPair(svc, m, agent, [itemId], nowIso);
  if (item!.subject === subject && item!.kind === kind) return { set: false };
  const other = svc.db
    .stmt("SELECT item_id FROM memory_facts WHERE agent_id = ? AND subject = ? AND kind = ? AND item_id <> ? AND (valid_to IS NULL OR valid_to > ?) LIMIT 1")
    .get(agent, subject, kind, itemId, nowIso);
  if (other !== undefined) return { set: false };
  return { set: true, event_id: await writeFor(svc, agent, "memory_write", item!.sensitivity as Sensitivity, { item_id: itemId, op: "update", subject, kind }) };
}

// ---- D3: the nightly sleep pass's reads and its one new write ----

/**
 * bus memory.sleep_input {agent, since?, until?} (background only, D3): what one agent's sleep pass reads. `turns`: the
 * owner turns in [since, until) (default: since this agent's last done sleep job, at most SLEEP_MAX_DAYS back, else the
 * last 24 h; until now), each with its reply; never the background agent's. `stale`: open items with importance above the
 * floor that no turn recalled (outcomes.recall_ids) and nothing wrote for SLEEP_STALE_DAYS.
 */
export async function sleepInput(svc: MemoryService, caller: string, params: unknown): Promise<{ since: string; until: string; turns: SleepTurn[]; stale: SleepStaleItem[] }> {
  const m = "memory.sleep_input";
  backgroundOnly(caller, m);
  const p = obj(params, m);
  const { agent } = actingFor(caller, p, m);
  const now = svc.now();
  const iso = (t: number) => new Date(t).toISOString();
  const until = optStr(p, "until", m) ?? iso(now);
  const since =
    optStr(p, "since", m) ??
    (() => {
      const last = bgLastDoneFor(svc.db, "sleep", agent);
      const t = last !== null && Number.isFinite(Date.parse(last)) ? Math.max(Date.parse(last), now - SLEEP_MAX_DAYS * DAY) : now - DAY;
      return iso(Math.min(t, now - 60_000));
    })();
  if (agent === BACKGROUND_WRITER) return { since, until, turns: [], stale: [] };
  try {
    await svc.sync().catch(() => undefined);
    return { since, until, turns: await sleepTurns(svc, agent, since, until), stale: staleItems(svc, agent, now) };
  } catch (err) {
    throw wireError(err);
  }
}

async function sleepTurns(svc: MemoryService, agent: string, since: string, until: string): Promise<SleepTurn[]> {
  const first = svc.db.stmt("SELECT MIN(seq) AS s FROM ledger_events WHERE agent_id = ? AND kind = 'user_msg' AND ts >= ? AND ts < ?").get(agent, since, until) as
    | { s: number | bigint | null }
    | undefined;
  if (first?.s === null || first?.s === undefined) return [];
  const turns: SleepTurn[] = [];
  const open = new Map<string, SleepTurn>();
  for await (const events of ledgerPages(svc.opts.read, Number(first.s), { agent_id: agent, kinds: ["user_msg", "assistant_msg"] }, 200)) {
    let past = false;
    for (const ev of events) {
      if (ev.agent_id !== agent || (ev.kind !== "user_msg" && ev.kind !== "assistant_msg")) continue;
      const key = ev.session_id ?? "";
      if (ev.kind === "user_msg") {
        if (ev.ts >= until) {
          past = true;
          break;
        }
        if (ev.ts < since) {
          open.delete(key);
          continue;
        }
        const pl = (ev.payload ?? {}) as { trigger?: unknown };
        const t: SleepTurn = { event_id: ev.event_id, session_id: ev.session_id ?? null, ts: ev.ts, text: userTextOf(ev), reply: "", sensitivity: ev.sensitivity ?? "internal", ...(typeof pl.trigger === "string" ? { trigger: pl.trigger } : {}) };
        turns.push(t);
        open.set(key, t);
        if (turns.length >= SLEEP_MAX_TURNS) break;
      } else {
        if ((ev.payload as { progress?: unknown } | undefined)?.progress === true) continue;
        const cur = open.get(key);
        const text = userTextOf(ev);
        if (cur && text) cur.reply = text;
      }
    }
    if (past || turns.length >= SLEEP_MAX_TURNS) break;
  }
  return turns;
}

function staleItems(svc: MemoryService, agent: string, now: number): SleepStaleItem[] {
  const cutoff = new Date(now - SLEEP_STALE_DAYS * DAY).toISOString();
  const nowIso = new Date(now).toISOString();
  const recalled = new Set<string>();
  for (const r of svc.db.stmt("SELECT recall_ids FROM outcomes WHERE agent_id = ? AND ts >= ?").all(agent, cutoff) as Array<{ recall_ids: string }>) {
    try {
      for (const id of JSON.parse(r.recall_ids) as unknown[]) if (typeof id === "string") recalled.add(id.replace(/^item:/, ""));
    } catch {
      /* a bad row recalls nothing */
    }
  }
  const rows = svc.db
    .stmt(
      "SELECT i.item_id, i.text, i.importance, i.valid_from, " +
        "(SELECT MAX(le.ts) FROM json_each(i.event_ids) j JOIN ledger_events le ON le.event_id = j.value) AS last_write " +
        "FROM memory_items i WHERE i.agent_id = ? AND (i.valid_to IS NULL OR i.valid_to > ?) AND i.importance > ? ORDER BY i.rowid",
    )
    .all(agent, nowIso, SLEEP_IMPORTANCE_FLOOR) as Array<{ item_id: string; text: string; importance: number; valid_from: string; last_write: string | null }>;
  const out: SleepStaleItem[] = [];
  for (const r of rows) {
    const used = r.last_write ?? r.valid_from;
    if (recalled.has(r.item_id) || used >= cutoff) continue;
    out.push({ item_id: r.item_id, text: redactSensitiveText(r.text).slice(0, 200), importance: Number(r.importance), last_used: used });
    if (out.length >= SLEEP_MAX_STALE) break;
  }
  return out;
}

/**
 * bus memory.set_importance {agent, item_id, importance} (background only, D3): one memory_write op update {importance}
 * on an open item of the agent (the projection keeps everything else). Never closes an item. {set: false} when it already
 * has that importance; `from` is the importance before (the sleep pass's undo puts it back).
 */
export async function setImportance(svc: MemoryService, caller: string, params: unknown): Promise<{ set: boolean; from: number; event_id?: string }> {
  const m = "memory.set_importance";
  backgroundOnly(caller, m);
  const p = obj(params, m);
  const { agent } = actingFor(caller, p, m);
  const itemId = reqStr(p, "item_id", m);
  const imp = p.importance;
  if (typeof imp !== "number" || !(imp >= 0 && imp <= 1)) throw bad(`${m}: importance must be a number in 0..1`);
  const [item] = openPair(svc, m, agent, [itemId], isoNow(svc));
  const cur = Number((svc.db.stmt("SELECT importance FROM memory_items WHERE item_id = ?").get(itemId) as { importance: number }).importance);
  if (Math.abs(cur - imp) < 1e-9) return { set: false, from: cur };
  return { set: true, from: cur, event_id: await writeFor(svc, agent, "memory_write", item!.sensitivity as Sensitivity, { item_id: itemId, op: "update", importance: imp }) };
}
