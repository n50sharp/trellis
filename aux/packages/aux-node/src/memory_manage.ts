// The owner's side of the memory service: memory.forget / edit / manage (the chat tool memory_manage), notes.write,
// memory.list (admin view) and the Memory page's rows (mission/src/memory/memory_http.ts MemoryReadView; refs from
// mission/src/memory/refs.ts; text is masked by memory_http.ts).
// Specification references: docs/78-v110-design.md 1 M1, 6.5; research/v1.1-memory-skills/05-v1.1.1-design.md D1
// (facts over time), D2 (conflicts, keep); docs/spec/01-prd.md E03-S04.

import fsp from "node:fs/promises";
import path from "node:path";

import { CoreError } from "@trellis/aux-sdk";
import type { LedgerEvent } from "@trellis/aux-sdk";
import { closeItem, listItems } from "@trellis/memory";
import { ARCHIVE_DIR, isCandidateSkill, loadSkillDir, loadSkills, Notes, readUsage, usageFile, type NotesArgs, type Skill } from "@trellis/skills";

import { changeRef, itemRef, locateNote, noteRef, notesEntries, parseRef, skillRef, type MemoryRef, type NotesFileName } from "../../mission/src/memory/refs.ts";
import type { MemoryListQuery, MemoryReadView, MemoryRow } from "../../mission/src/memory/memory_http.ts";
import { redactSensitiveText } from "../../aux-sdk/src/redact.ts";
import { conflictWith, fleetShareOf, listLessons, memoryConflicts } from "../../memory/src/projection.ts";
import { sourceHeadOf } from "../../memory/src/recall.ts";
import { WORKFLOW_KEEP_RUNS, WORKFLOW_RETIRE_FAILS } from "../../skills/src/health_review.ts";

import { validateAgentName } from "./config.ts";
import { sharedSkillsDir } from "./skills_home.ts";
import type { MemoryService } from "./memory.ts";
import { actingFor, agentAppend, appendDeps, BACKGROUND_WRITER, backgroundOnly, bad, factKeyOf, isAgentName, isoNow, obj, optBool, optInt, optScope, optStr, optStrArray, readEvents, reqStr, userTextOf, wireError } from "./memory_history.ts";
import { healthRow, queueOwnerChange, skillStore } from "./memory_skill_health.ts";
import { checkItem, factOf } from "./memory_sleep.ts";

/** One value of a fact over time (memory.manage history). */
export interface FactHistoryRow {
  ref: string;
  item_id: string;
  subject: string;
  kind: string;
  valid_from: string;
  valid_to: string | null;
  text: string;
  close_reason: string | null;
}

const EVENT_ID_RE = /\bfrom ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/gi;

/**
 * bus notes.write {agent, action, file, text?, old_text?} (background only): one Notes op on that agent's notes file
 * (atomic write, ledgered first as that agent's, payload.by = "background"). The same op as the agent's own notes tool.
 */
export async function writeNotes(svc: MemoryService, caller: string, params: unknown): Promise<{ text: string; changed: boolean }> {
  const m = "notes.write";
  backgroundOnly(caller, m);
  const p = obj(params, m);
  const { agent, by } = actingFor(caller, p, m);
  if (by === undefined) throw bad(`${m}: agent must name the agent the notes belong to`);
  // design 6.4: an agent's notes are in use while it has a turn running (the write waits for the next idle window)
  if (svc.inUse(`agent:${agent}`)) throw new CoreError({ code: "E_CONFLICT", message: `${m}: ${agent} is in a turn; try again later`, retryable: true });
  const action = p.action;
  const file = p.file;
  if (action !== "add" && action !== "replace" && action !== "remove") throw bad(`${m}: action must be add, replace or remove`);
  if (file !== "memory" && file !== "user") throw bad(`${m}: file must be memory or user`);
  const args: NotesArgs = { action, file };
  const text = optStr(p, "text", m);
  const oldText = optStr(p, "old_text", m);
  if (text !== undefined) args.text = text;
  if (oldText !== undefined) args.old_text = oldText;
  try {
    const notes = await notesFor(svc, agent, by);
    const r = await notes.apply(args);
    return { text: r.text, changed: r.changed };
  } catch (err) {
    throw wireError(err);
  }
}

/**
 * D1 history: the values of a fact over time, oldest first (Mnemosyne TripleStore.query without as_of, shape only). The
 * agent's own facts; kind left out = every kind of the subject.
 */
function factHistory(svc: MemoryService, agent: string, subject: string, kind: string | undefined): FactHistoryRow[] {
  const sql =
    "SELECT f.item_id AS item_id, f.subject AS subject, f.kind AS kind, f.valid_from AS valid_from, f.valid_to AS valid_to, " +
    "m.text AS text, m.close_reason AS close_reason FROM memory_facts f JOIN memory_items m ON m.item_id = f.item_id " +
    `WHERE f.agent_id = ? AND f.subject = ?${kind !== undefined ? " AND f.kind = ?" : ""} ORDER BY f.kind ASC, f.valid_from ASC, f.item_id ASC LIMIT 200`;
  const rows = svc.db.stmt(sql).all(...(kind !== undefined ? [agent, subject, kind] : [agent, subject])) as unknown as FactHistoryRow[];
  return rows.map((r) => ({ ...r, ref: itemRef(r.item_id) }));
}

function itemRow(svc: MemoryService, itemId: string): { item_id: string; agent_id: string | null; text: string; valid_to: string | null; source_event_ids: string; sensitivity: string; scope: string } | undefined {
  return svc.db.stmt("SELECT item_id, agent_id, text, valid_to, source_event_ids, sensitivity, scope FROM memory_items WHERE item_id = ?").get(itemId) as never;
}

/** bus memory.forget {agent?, item_id, reason?, session_id?}: closes the item (one memory_write close event; the ledger keeps its source). */
export async function forgetItem(svc: MemoryService, caller: string, params: unknown): Promise<{ item_id: string; event_id: string }> {
  const m = "memory.forget";
  const p = obj(params, m);
  const { agent, by } = actingFor(caller, p, m);
  const itemId = reqStr(p, "item_id", m);
  const reason = optStr(p, "reason", m) ?? "forgotten by the owner";
  const sessionId = optStr(p, "session_id", m);
  try {
    const r = await closeItem(svc.db, itemId, reason.slice(0, 300), sessionId !== undefined ? { agent_id: agent, session_id: sessionId } : { agent_id: agent }, appendDeps(svc, by));
    svc.kick();
    return { item_id: itemId, event_id: r.event_id };
  } catch (err) {
    throw wireError(err);
  }
}

/**
 * bus memory.edit {agent?, item_id, text, session_id?, source_event_ids?}: `remember` the new text with supersedes = the old
 * item, which closes it (one supersede write). The new item keeps the old item's sources (and any new ones given).
 */
export async function editItem(svc: MemoryService, caller: string, params: unknown): Promise<{ item_id: string; event_id: string; closed?: string }> {
  const m = "memory.edit";
  const p = obj(params, m);
  const { agent } = actingFor(caller, p, m);
  const itemId = reqStr(p, "item_id", m);
  const text = reqStr(p, "text", m);
  const old = itemRow(svc, itemId);
  if (!old || (old.agent_id !== null && old.agent_id !== agent && old.sensitivity === "secret")) throw new CoreError({ code: "E_NOT_FOUND", message: `${m}: item ${itemId} not found` });
  if (old.valid_to !== null && old.valid_to <= isoNow(svc)) throw new CoreError({ code: "E_CONFLICT", message: `${m}: item ${itemId} is already closed; restore it first or remember the new text` });
  const sources = [...new Set([...(JSON.parse(old.source_event_ids) as string[]), ...(optStrArray(p, "source_event_ids", m) ?? [])])];
  return svc.remember(caller, {
    ...(p.agent !== undefined ? { agent: p.agent } : {}),
    text,
    session_id: optStr(p, "session_id", m) ?? "owner-edit",
    source_event_ids: sources,
    supersedes: itemId,
    scope: old.scope,
    sensitivity: old.sensitivity,
    ...factOf(svc, itemId), // D1: the new wording stays a value of the same fact
  });
}

async function notesFor(svc: MemoryService, agent: string, by?: string): Promise<Notes> {
  const home = await svc.home(agent);
  return new Notes({
    home,
    append: agentAppend(svc, agent, by),
    ...(svc.opts.now !== undefined ? { now: () => new Date(svc.opts.now!()) } : {}),
  });
}

/** One notes op on the entry a note ref names (Hermes learning_mutations _mutate_memory: resolved again at write time). */
async function noteOp(svc: MemoryService, agent: string, ref: Extract<MemoryRef, { kind: "note" }>, text: string | undefined): Promise<{ text: string }> {
  if (ref.agent !== agent) throw new CoreError({ code: "E_FORBIDDEN", message: `That note belongs to ${ref.agent}; only ${ref.agent} can change it.` });
  if (ref.file === "user") throw new CoreError({ code: "E_BAD_REQUEST", message: "Your profile (file user) is shared by every agent on this machine: change it with the notes tool, file user." });
  const notes = await notesFor(svc, agent);
  const entries = notesEntries(await notes.read(ref.file));
  const at = locateNote(entries, ref);
  if (at < 0) throw new CoreError({ code: "E_NOT_FOUND", message: "That note is not there any more (it was changed or removed). List the notes again for the current refs." });
  const r = await notes.apply(text === undefined ? { action: "remove", file: ref.file, old_text: entries[at]! } : { action: "replace", file: ref.file, old_text: entries[at]!, text });
  return { text: text === undefined ? `Removed the note: ${r.text}` : `Changed the note: ${r.text}` };
}

/**
 * bus memory.manage {action: list|lessons|history|conflicts|keep|forget|edit|restore|undo, ref?, text?, query?, subject?,
 * kind?, days?, session_id?}: the chat tool memory_manage.
 */
export async function manageMemory(svc: MemoryService, caller: string, params: unknown): Promise<{ text: string; rows?: MemoryRow[]; [k: string]: unknown }> {
  const m = "memory.manage";
  const p = obj(params, m);
  const { agent } = actingFor(caller, p, m);
  const action = p.action;
  if (action === "list") {
    const q: MemoryListQuery = { agent };
    const query = optStr(p, "query", m);
    if (query !== undefined) q.query = query;
    const rows = [...(await itemRows(svc, q)), ...(await noteRows(svc, q)), ...(await skillRows(svc, q))];
    const text = rows.length ? rows.map((r) => `${r.ref}${r.state && r.state !== "open" && r.state !== "active" ? ` (${r.state})` : ""}: ${r.text.replace(/\s+/g, " ").slice(0, 160)}`).join("\n") : "(nothing remembered yet)";
    return { text, rows };
  }
  if (action === "lessons") {
    // "what did you learn this week?" lists open lessons in the window with used/helped/hurt counts
    const days = optInt(p, "days", m, 365) ?? 7;
    const lessons = listLessons(svc.db, { agent_id: agent, days, now: svc.now() }).map((l) => ({
      ...l,
      ref: itemRef(l.item_id),
    }));
    const text = lessons.length
      ? lessons
          .map(
            (l) =>
              `${l.ref} (used ${l.used}, helped ${l.helped}, hurt ${l.hurt}): ${l.text.replace(/\s+/g, " ").slice(0, 160)}`,
          )
          .join("\n")
      : `No lessons learned in the last ${days} ${days === 1 ? "day" : "days"}.`;
    return { text, lessons };
  }
  if (action === "history") {
    // "what was the owner's timezone over time": every value of the fact, with when it was true
    const subject = factKeyOf(optStr(p, "subject", m));
    const kindRaw = optStr(p, "kind", m);
    const kind = kindRaw === undefined || kindRaw.trim() === "" ? undefined : factKeyOf(kindRaw);
    if (subject === null || kind === null) throw bad(`${m}: history needs a subject (and maybe a kind), a few lowercase words such as owner and timezone`);
    const facts = factHistory(svc, agent, subject, kind);
    const day = (t: string) => t.slice(0, 10);
    const text = facts.length
      ? facts.map((f) => `${f.ref} ${f.subject} ${f.kind}, ${day(f.valid_from)} to ${f.valid_to === null ? "now" : day(f.valid_to)}: ${f.text.replace(/\s+/g, " ").slice(0, 160)}`).join("\n")
      : `Nothing remembered about ${subject}${kind !== undefined ? ` ${kind}` : ""} over time.`;
    return { text, facts };
  }
  if (action === "conflicts") return conflictsText(svc, agent);
  if (action === "keep") return keep(svc, caller, agent, p);
  if (action !== "forget" && action !== "edit" && action !== "restore" && action !== "undo") throw bad(`${m}: action must be list, lessons, history, conflicts, keep, forget, edit, restore or undo`);
  const ref = parseRef(p.ref);
  if (!ref) throw bad(`${m}: ref must be one from the list or the Memory page (item:..., note:..., skill:..., change:...)`);
  const text = optStr(p, "text", m);
  const sessionId = optStr(p, "session_id", m);
  if (action === "edit" && (text === undefined || text.trim() === "")) throw bad(`${m}: edit needs the new text`);
  switch (ref.kind) {
    case "item": {
      if (action === "forget") {
        const r = await forgetItem(svc, caller, { item_id: ref.item_id, reason: optStr(p, "reason", m) ?? "forgotten by the owner", ...(sessionId ? { session_id: sessionId } : {}) });
        return { text: `Forgotten: ${itemRef(ref.item_id)} is no longer used. The record of the chat it came from is kept.`, ...r };
      }
      if (action === "edit") {
        const r = await editItem(svc, caller, { item_id: ref.item_id, text, ...(sessionId ? { session_id: sessionId } : {}) });
        return { text: `Changed: ${itemRef(ref.item_id)} is now ${itemRef(r.item_id)}.`, ...r };
      }
      // restore / undo
      const old = itemRow(svc, ref.item_id);
      if (!old || (old.agent_id !== null && old.agent_id !== agent)) throw new CoreError({ code: "E_NOT_FOUND", message: `${m}: item ${ref.item_id} not found` });
      if (old.valid_to === null || old.valid_to > isoNow(svc)) return { text: `${itemRef(ref.item_id)} is in use already; nothing to restore.` };
      // The background agent restores for the agent named (the sleep / failure-note undo), never as its own item
      const r = await svc.remember(caller, { ...(p.agent !== undefined ? { agent: p.agent } : {}), text: old.text, session_id: sessionId ?? "owner-restore", source_event_ids: JSON.parse(old.source_event_ids) as string[], scope: old.scope, sensitivity: old.sensitivity, ...factOf(svc, ref.item_id) });
      return { text: `Restored as ${itemRef(r.item_id)}.`, ...r };
    }
    case "note": {
      if (action === "forget") return noteOp(svc, agent, ref, undefined);
      if (action === "edit") return noteOp(svc, agent, ref, text);
      throw bad(`${m}: a removed note cannot be restored from here; say the text and it is added again`);
    }
    case "skill": {
      if (action === "forget") return queueOwnerChange(svc, agent, `${skillRef(ref.name)} retire`, ref.name);
      if (action === "restore" || action === "undo") return queueOwnerChange(svc, agent, `${skillRef(ref.name)} restore`, ref.name);
      throw bad(`${m}: a skill's text is changed with the skills tool, not here`);
    }
    case "change": {
      if (action !== "undo") throw bad(`${m}: a change made in the background can only be undone`);
      const row = svc.db.stmt("SELECT job_id, ref FROM bg_jobs WHERE job_id = ?").get(ref.job_id) as { job_id: string; ref: string } | undefined;
      if (!row) throw new CoreError({ code: "E_NOT_FOUND", message: `${m}: no background change ${ref.job_id}` });
      return queueOwnerChange(svc, agent, `undo ${ref.job_id}`, row.ref.split(" ")[0]?.replace(/^skill:/, "") || "it");
    }
  }
}

async function readLedgerEvent(svc: MemoryService, eventId: string): Promise<LedgerEvent | undefined> {
  const row = svc.db.stmt("SELECT seq FROM ledger_events WHERE event_id = ?").get(eventId) as { seq: number | bigint } | undefined;
  if (!row) return undefined;
  const res = await svc.opts.read(Number(row.seq), 1).catch(() => null);
  const events = Array.isArray(res) ? res : ((res as { events?: LedgerEvent[] } | null)?.events ?? []);
  return events.find((e) => e.event_id === eventId);
}

/** The owner's words of each "from <event id>" in change lines (up to 200 characters, masked); unknown ids are left out. */
async function fromWords(svc: MemoryService, lines: readonly string[], cache: Map<string, string | null>): Promise<Array<{ event_id: string; words: string }>> {
  const out: Array<{ event_id: string; words: string }> = [];
  for (const l of lines) {
    for (const mt of l.matchAll(EVENT_ID_RE)) {
      const id = mt[1]!.toLowerCase();
      if (out.some((o) => o.event_id === id)) continue;
      if (!cache.has(id)) {
        if (cache.size >= 200) continue;
        const ev = await readLedgerEvent(svc, id);
        const words = ev ? redactSensitiveText(userTextOf(ev).replace(/\s+/g, " ").trim()).slice(0, 200) : null;
        cache.set(id, words);
      }
      const words = cache.get(id);
      if (words) out.push({ event_id: id, words });
    }
  }
  return out;
}

/** memory_manage conflicts: the open pairs of this agent, in plain words, with what to say to settle one. */
function conflictsText(svc: MemoryService, agent: string): { text: string; conflicts: Array<{ a: string; b: string; why: string; flagged_at: string }> } {
  const rows = memoryConflicts(svc.db, { agent, nowIso: isoNow(svc) });
  const one = (t: string) => t.replace(/\s+/g, " ").slice(0, 160);
  const text = rows.length
    ? rows.map((c) => `${itemRef(c.a)} and ${itemRef(c.b)} disagree${c.why ? ` (${c.why})` : ""}:\n  ${itemRef(c.a)}: ${one(c.a_text)}\n  ${itemRef(c.b)}: ${one(c.b_text)}`).join("\n") +
      `\nBoth are still used. To settle one, say which to keep, for example: keep ${itemRef(rows[0]!.b)}.`
    : "No conflicts: nothing remembered disagrees.";
  return { text, conflicts: rows.map((c) => ({ a: itemRef(c.a), b: itemRef(c.b), why: c.why, flagged_at: c.flagged_at })) };
}

/** memory_manage keep <item ref>: the owner settles every open conflict of that item; the other side is closed (kept in the ledger). */
async function keep(svc: MemoryService, caller: string, agent: string, p: Record<string, unknown>): Promise<{ text: string; kept?: string; closed?: string[] }> {
  const m = "memory.manage";
  const ref = parseRef(p.ref);
  if (!ref || ref.kind !== "item") throw bad(`${m}: keep needs the item ref to keep, from the conflicts list (item:...)`);
  const nowIso = isoNow(svc);
  const kept = checkItem(svc, ref.item_id, agent, nowIso);
  if (!kept) throw new CoreError({ code: "E_NOT_FOUND", message: `${m}: item ${ref.item_id} not found` });
  if (!kept.open) throw new CoreError({ code: "E_CONFLICT", message: `${itemRef(ref.item_id)} is not in use any more; list the conflicts again.` });
  const rows = memoryConflicts(svc.db, { agent, nowIso, item: ref.item_id });
  if (rows.length === 0) return { text: `${itemRef(ref.item_id)} has no open conflict; nothing changed.` };
  const sessionId = optStr(p, "session_id", m);
  const closed: string[] = [];
  for (const c of rows) {
    const other = c.a === ref.item_id ? c.b : c.a;
    if (closed.includes(other)) continue;
    await forgetItem(svc, caller, { ...(p.agent !== undefined ? { agent: p.agent } : {}), item_id: other, reason: `the owner kept ${itemRef(ref.item_id)} instead`, ...(sessionId ? { session_id: sessionId } : {}) });
    closed.push(other);
  }
  return {
    text: `Kept ${itemRef(ref.item_id)}. No longer used: ${closed.map(itemRef).join(", ")}. The record of the chat it came from is kept.`,
    kept: itemRef(ref.item_id),
    closed: closed.map(itemRef),
  };
}

// ---- the Memory page's rows (read-only) ----

function agentsOf(svc: MemoryService, q: MemoryListQuery): string[] {
  if (q.agent) {
    validateAgentName(q.agent);
    return [q.agent];
  }
  return (svc.db.stmt("SELECT DISTINCT agent_id FROM memory_items WHERE agent_id IS NOT NULL ORDER BY agent_id").all() as Array<{ agent_id: string }>).map((r) => r.agent_id);
}

/** How a list row names where an item came from. */
function sourceLabel(kind: string | undefined): string {
  return kind === "user_msg" ? "you said" : kind ? `from ${kind.replace(/_/g, " ")}` : "source";
}

async function itemRows(svc: MemoryService, q: MemoryListQuery): Promise<MemoryRow[]> {
  const seen = new Set<string>();
  const out: MemoryRow[] = [];
  const nowIso = isoNow(svc);
  const conflicts = conflictWith(svc.db, nowIso); // D2: open conflicts, shown per item (read-only)
  for (const agent of agentsOf(svc, q)) {
    const lq: Parameters<typeof listItems>[1] = { agent_id: agent, now: svc.now(), include_source: true, limit: q.limit ?? 200 };
    if (q.query) lq.query = q.query;
    if (q.include_closed) lq.include_closed = true;
    for (const it of await listItems(svc.db, lq)) {
      if (seen.has(it.item_id)) continue;
      seen.add(it.item_id);
      const closed = it.valid_to !== undefined && it.valid_to <= nowIso;
      const src = it.source;
      const who = sourceLabel(src?.kind);
      const source = src ? `${it.agent_id ?? agent} · ${who}${src.ts ? ` on ${src.ts.slice(0, 10)}` : ""}: "${src.head}"` : `${it.agent_id ?? agent} · source event ${it.source_event_ids[0] ?? "unknown"} (not on this machine)`;
      out.push({ ref: itemRef(it.item_id), text: it.text, source, agent: it.agent_id ?? agent, state: closed ? "closed" : "open", since: it.valid_from, scope: it.scope, ...(it.close_reason ? { close_reason: it.close_reason } : {}), ...(it.supersedes ? { supersedes: itemRef(it.supersedes) } : {}), ...(conflicts.has(it.item_id) ? { conflict_with: conflicts.get(it.item_id)!.map(itemRef) } : {}) });
    }
  }
  return out;
}

async function noteRows(svc: MemoryService, q: MemoryListQuery): Promise<MemoryRow[]> {
  const out: MemoryRow[] = [];
  for (const agent of agentsOf(svc, q)) {
    const notes = await notesFor(svc, agent);
    for (const file of ["memory", "user"] as NotesFileName[]) {
      const entries = notesEntries(await notes.read(file).catch(() => ""));
      entries.forEach((e, i) => {
        if (q.query && !e.toLowerCase().includes(q.query.toLowerCase())) return;
        out.push({ ref: noteRef(agent, file, i, e), text: e, source: `${agent} · ${file === "user" ? "your profile" : "notes"}, entry ${i + 1}`, agent, file, state: "open" });
      });
    }
  }
  return out;
}

async function skillRows(svc: MemoryService, q: MemoryListQuery): Promise<MemoryRow[]> {
  const out: MemoryRow[] = [];
  for (const agent of agentsOf(svc, q)) {
    const store = await skillStore(svc, agent);
    for (const r of await store.rows().catch(() => [])) {
      if (q.query && !`${r.name} ${r.description}`.toLowerCase().includes(q.query.toLowerCase())) continue;
      const h = healthRow(svc, r.name);
      const health = h ? `${String(h.state)}${h.held_since ? ", on hold" : ""}` : undefined;
      out.push({
        ref: skillRef(r.name),
        text: r.description || r.name,
        source: `${agent} · ${r.state === "archived" ? "archived skill" : "skill"}${r.version ? ` version ${r.version}` : ""}${h?.last_run_at ? `, last run ${String(h.last_run_at).slice(0, 10)}` : ""}`,
        agent,
        state: r.state,
        name: r.name,
        ...(health ? { health } : {}),
      });
    }
  }
  return out;
}

/** Changes made in the background (bg_job_run with changes) and owner changes still waiting. */
async function changeRows(svc: MemoryService, q: MemoryListQuery): Promise<MemoryRow[]> {
  const limit = q.limit ?? 50;
  const out: MemoryRow[] = [];
  const waiting = svc.db.stmt("SELECT job_id, kind, for_agent, ref, state, created_at FROM bg_jobs WHERE kind = 'owner_change' AND state = 'waiting' ORDER BY created_seq DESC LIMIT ?").all(BigInt(limit)) as Array<{ job_id: string; kind: string; for_agent: string | null; ref: string; state: string; created_at: string }>;
  for (const w of waiting) out.push({ ref: changeRef(w.job_id), text: `waiting: ${w.ref}`, source: `asked in chat${w.for_agent ? ` by ${w.for_agent}` : ""} on ${w.created_at.slice(0, 10)}`, state: "waiting", since: w.created_at, ...(w.for_agent ? { agent: w.for_agent } : {}) });
  const seqs = svc.db.stmt("SELECT seq FROM ledger_events WHERE kind = 'bg_job_run' ORDER BY seq DESC LIMIT ?").all(BigInt(limit * 3)) as Array<{ seq: number | bigint }>;
  if (seqs.length === 0) return out;
  const from = Number(seqs[seqs.length - 1]!.seq);
  const events = (await readEvents(svc.opts.read, from, limit * 3, { kinds: ["bg_job_run"] }, 1000)).filter((e) => e.kind === "bg_job_run");
  const words = new Map<string, string | null>(); // D3: one ledger read per source event
  for (const ev of events.reverse()) {
    const pl = (ev.payload ?? {}) as { job_id?: string; status?: string; changes?: unknown; error?: string };
    const changes = Array.isArray(pl.changes) ? pl.changes.filter((c): c is string => typeof c === "string") : [];
    if (changes.length === 0 || typeof pl.job_id !== "string") continue;
    const job = svc.db.stmt("SELECT kind, for_agent FROM bg_jobs WHERE job_id = ?").get(pl.job_id) as { kind: string; for_agent: string | null } | undefined;
    const from = await fromWords(svc, changes, words);
    out.push({ ref: changeRef(pl.job_id), text: changes.join("; "), source: `background work · ${job?.kind ?? "job"} · ${pl.status ?? "done"} on ${ev.ts.slice(0, 10)}`, state: pl.status ?? "done", since: ev.ts, ...(job?.for_agent ? { agent: job.for_agent } : {}), ...(from.length ? { from } : {}) });
    if (out.length >= limit) break;
  }
  return out;
}

async function lessonFromNode(svc: MemoryService, itemId: string): Promise<string | undefined> {
  const item = svc.db.stmt("SELECT fleet_version, event_ids FROM memory_items WHERE item_id = ?").get(itemId) as
    | { fleet_version: number | null; event_ids: string }
    | undefined;
  if (!item || item.fleet_version == null) return undefined;
  const share = fleetShareOf(svc.db, itemId);
  if (typeof share?.from_node === "string" && share.from_node.trim()) return share.from_node.trim();
  let evIds: string[] = [];
  try {
    const parsed = JSON.parse(item.event_ids) as unknown;
    if (Array.isArray(parsed)) evIds = parsed.filter((x): x is string => typeof x === "string");
  } catch {
    /* a bad row names no events */
  }
  for (const id of [...evIds].reverse()) {
    const ev = await readLedgerEvent(svc, id);
    const p = (ev?.payload ?? {}) as { from_node?: unknown; source_node?: unknown };
    const node = typeof p.from_node === "string" ? p.from_node.trim() : typeof p.source_node === "string" ? p.source_node.trim() : "";
    if (node) return node;
  }
  return undefined;
}

function lessonTaskOutcome(svc: MemoryService, sourceEventIds: readonly string[]): { task: string; result: "ok" | "failed" } | undefined {
  for (const id of sourceEventIds) {
    let row = svc.db.stmt("SELECT goal, result FROM outcomes WHERE event_id = ? LIMIT 1").get(id) as { goal: string; result: string } | undefined;
    if (!row) {
      const ev = svc.db.stmt("SELECT seq, session_id FROM ledger_events WHERE event_id = ?").get(id) as { seq: number | bigint; session_id: string | null } | undefined;
      if (!ev?.session_id) continue;
      row = (svc.db.stmt("SELECT goal, result FROM outcomes WHERE session_id = ? AND seq >= ? ORDER BY seq ASC LIMIT 1").get(ev.session_id, ev.seq) ??
        svc.db.stmt("SELECT goal, result FROM outcomes WHERE session_id = ? ORDER BY seq DESC LIMIT 1").get(ev.session_id)) as typeof row;
    }
    if (row) return { task: row.goal.replace(/\s+/g, " ").trim(), result: row.result === "done" ? "ok" : "failed" };
  }
  return undefined;
}

/** Open lessons ranked by helped - hurt, with source task + result, counts, and shared source machine. */
async function lessonRows(svc: MemoryService, q: MemoryListQuery): Promise<MemoryRow[]> {
  if (q.agent) validateAgentName(q.agent);
  const limit = q.limit ?? 200;
  const lessons = listLessons(svc.db, {
    ...(q.agent ? { agent_id: q.agent } : {}),
    days: 3650,
    now: svc.now(),
    limit: q.query ? 1000 : limit,
  });
  const out: MemoryRow[] = [];
  const needle = q.query?.toLowerCase() ?? "";
  for (const l of lessons) {
    const fromNode = await lessonFromNode(svc, l.item_id);
    const outcome = lessonTaskOutcome(svc, l.source_event_ids);
    const src = outcome ? undefined : sourceHeadOf(svc.db, l.source_event_ids);
    const who = l.agent_id ?? "overlord";
    let source: string;
    if (outcome?.task) {
      source = `${who} · task "${outcome.task}" (${outcome.result})${fromNode ? ` · from ${fromNode}` : ""}`;
    } else if (src) {
      source = `${who} · ${sourceLabel(src.kind)}${src.ts ? ` on ${src.ts.slice(0, 10)}` : ""}: "${src.head}"${fromNode ? ` · from ${fromNode}` : ""}`;
    } else if (fromNode) {
      source = `from ${fromNode}`;
    } else {
      source = `${who} · lesson`;
    }
    if (needle) {
      const hay = `${l.text} ${source} ${outcome?.task ?? ""} ${fromNode ?? ""} ${itemRef(l.item_id)}`.toLowerCase();
      if (!hay.includes(needle)) continue;
    }
    out.push({
      ref: itemRef(l.item_id),
      text: l.text,
      source,
      ...(l.agent_id ? { agent: l.agent_id } : {}),
      state: "open",
      since: l.valid_from,
      scope: l.scope,
      used: l.used,
      helped: l.helped,
      hurt: l.hurt,
      ...(outcome?.task ? { task: outcome.task, result: outcome.result } : {}),
      ...(fromNode ? { from_node: fromNode } : {}),
    });
    if (out.length >= limit) break;
  }
  return out;
}

/** Workflow skills (candidate / kept / retired), with matching-runs provenance and run counts. */
async function workflowRows(svc: MemoryService, q: MemoryListQuery): Promise<MemoryRow[]> {
  const limit = q.limit ?? 200;
  const needle = q.query?.toLowerCase() ?? "";
  // Asked for one agent: agentsOf checks the name. Else also the background agent and every agent that wrote or ran a skill
  let agents = agentsOf(svc, q);
  if (!q.agent) {
    const evAgents = svc.db
      .stmt("SELECT DISTINCT agent_id FROM ledger_events WHERE agent_id IS NOT NULL AND kind IN ('skill_write', 'skill_run') ORDER BY agent_id")
      .all() as Array<{ agent_id: string }>;
    agents = [...new Set([...agents, BACKGROUND_WRITER, ...evAgents.map((r) => r.agent_id).filter(isAgentName)])];
  }

  const roots = new Map<string, { dir: string; agent: string }>(); // one entry per directory, the first agent's
  const pushRoot = (dir: string, agent: string) => {
    const abs = path.resolve(dir);
    if (!roots.has(abs)) roots.set(abs, { dir, agent });
  };
  for (const agent of agents) {
    const store = await skillStore(svc, agent);
    for (const r of store.roots()) pushRoot(r, agent);
  }
  if (!q.agent) pushRoot(sharedSkillsDir(svc.opts.stateDir), BACKGROUND_WRITER);

  const out: MemoryRow[] = [];
  const seenSkills = new Set<string>();
  for (const { dir, agent } of roots.values()) {
    const usage = await readUsage(usageFile(dir)).catch(() => ({}));
    const active = (await loadSkills(dir).catch(() => ({ skills: [] as Skill[] }))).skills.map((s) => ({ skill: s, archived: false }));
    const archiveRoot = path.join(dir, ARCHIVE_DIR);
    const archived: Array<{ skill: Skill; archived: boolean }> = [];
    const entries = await fsp.readdir(archiveRoot, { withFileTypes: true }).catch(() => []);
    for (const e of entries.filter((x) => x.isDirectory()).map((x) => x.name).sort()) {
      const skill = await loadSkillDir(path.join(archiveRoot, e)).catch(() => null); // a broken archived skill is left out
      if (skill) archived.push({ skill, archived: true });
    }

    for (const { skill: s, archived: isArchived } of [...active, ...archived]) {
      const key = `${isArchived ? "archived" : "active"}:${s.name}`;
      if (seenSkills.has(key)) continue;
      const u = usage[s.name];
      const fm = (s.frontmatter ?? {}) as Record<string, unknown>;
      const meta = fm.metadata && typeof fm.metadata === "object" && !Array.isArray(fm.metadata) ? (fm.metadata as Record<string, unknown>) : {};
      const createdBy = u?.created_by ?? (typeof meta.created_by === "string" ? meta.created_by : typeof fm.created_by === "string" ? fm.created_by : undefined);
      const rawFp = meta.workflow_fingerprint ?? fm.workflow_fingerprint;
      const fp = typeof rawFp === "string" ? rawFp : typeof rawFp === "number" ? String(rawFp) : undefined;
      const isCand = u !== undefined ? u.state === "candidate" : isCandidateSkill(s);
      if (createdBy !== "workflow" && !fp && !isCand) continue;
      seenSkills.add(key);

      const h = healthRow(svc, s.name);
      const goodRuns = Number(h?.good_runs ?? 0);
      const badRuns = Number(h?.bad_runs ?? 0);
      const isRetired = isArchived || u?.state === "archived" || Number(h?.retired ?? 0) === 1 || h?.state === "retired";
      const workflowStatus = isRetired ? "retired" : isCand ? "candidate" : "kept";
      const retiredReason = isRetired && badRuns >= WORKFLOW_RETIRE_FAILS ? "failed twice" : undefined;

      let source = `${agent} · ${isRetired ? "retired workflow skill" : "workflow skill"}`;
      if (fp) {
        const seenRow = svc.db
          .stmt("SELECT first_turn, second_turn, first_agent FROM workflow_seen WHERE fingerprint = ?")
          .get(fp) as { first_turn: string; second_turn: string | null; first_agent: string | null } | undefined;
        if (seenRow) {
          const turns = [seenRow.first_turn, seenRow.second_turn].filter((t): t is string => typeof t === "string" && t.length > 0);
          const goals: string[] = [];
          for (const tId of turns) {
            const o = svc.db.stmt("SELECT goal FROM outcomes WHERE turn_id = ? LIMIT 1").get(tId) as { goal: string } | undefined;
            if (o?.goal?.trim()) goals.push(o.goal.replace(/\s+/g, " ").trim().slice(0, 100));
          }
          source = goals.length
            ? `${seenRow.first_agent ?? agent} · 2 matching runs ("${goals[0]}")`
            : `${seenRow.first_agent ?? agent} · 2 matching runs`;
        } else {
          source = `${agent} · 2 matching runs`;
        }
      }
      if (s.version) source += ` · version ${s.version}`;
      if (h?.last_run_at) source += `, last run ${String(h.last_run_at).slice(0, 10)}`;

      if (needle) {
        const hay = `${s.name} ${s.description} ${source} ${workflowStatus} ${retiredReason ?? ""}`.toLowerCase();
        if (!hay.includes(needle)) continue;
      }
      out.push({
        ref: skillRef(s.name),
        name: s.name,
        text: s.description || s.name,
        source,
        agent,
        state: isRetired ? "archived" : isCand ? "candidate" : (u?.state ?? "active"),
        workflow_status: workflowStatus,
        used_ok: goodRuns,
        keep_target: WORKFLOW_KEEP_RUNS,
        failed_runs: badRuns,
        ...(retiredReason ? { retired_reason: retiredReason } : {}),
        ...(h?.last_run_at ? { last_run_at: String(h.last_run_at) } : {}),
      });
      if (out.length >= limit) break;
    }
    if (out.length >= limit) break;
  }
  return out;
}

export function memoryReadView(svc: MemoryService): MemoryReadView {
  return {
    items: (q) => itemRows(svc, q),
    notes: (q) => noteRows(svc, q),
    skills: (q) => skillRows(svc, q),
    changes: (q) => changeRows(svc, q),
    lessons: (q) => lessonRows(svc, q),
    workflows: (q) => workflowRows(svc, q),
  };
}

// ---- aux.v1: memory.list (admin view) ----

export async function listMemory(svc: MemoryService, params: unknown): Promise<{ items: unknown[] }> {
  const m = "memory.list";
  const p = obj(params, m);
  const agent = reqStr(p, "agent", m);
  validateAgentName(agent);
  const q: Parameters<typeof listItems>[1] = { agent_id: agent, now: svc.now() };
  const query = optStr(p, "query", m);
  if (query !== undefined) q.query = query;
  const scope = optScope(p, "scope", m);
  if (scope !== undefined) q.scope = scope;
  const ic = optBool(p, "include_closed", m);
  if (ic !== undefined) q.include_closed = ic;
  // The head of each item's first source event, its agent and close reason
  const is = optBool(p, "include_source", m);
  if (is !== undefined) q.include_source = is;
  const limit = optInt(p, "limit", m, 1000);
  if (limit !== undefined) q.limit = limit;
  try {
    return { items: await listItems(svc.db, q) };
  } catch (err) {
    throw wireError(err);
  }
}
