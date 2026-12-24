// Overlord card acceptance: the review lane of a mission card (docs/v1.3.0/mission-cards-design.md 2.5 point 2,
// 8.3 "Results ride the review lane" and "from_cards is filled at send time"; item MC7 slice S4a; v1.3.2 cz1: a failed card's
// numbers are no result, docs/v1.3.2/cz0-task-level-card.md option B "What the done check becomes" point 1).
//
// A card minion ends its run in `review` with its report (runner/card_loop.ts cardResultFields). The overlord does not re-read
// the page: it trusts the minion RUNNER's check, never the agent's word. acceptCard decides; CardLane records it in the A9 queue
// (no new table, no new ledger kind, no new fleet message):
//   accept -> task_result accepted {result} then done (done promotes the children, fleet/src/queue/projection.ts result())
//   return -> task_result returned {notes} then task_assigned op assign (the re-send; the notes ride in owner_notes at send time)
//   ask    -> one owner question in the mission chat (Retry / Accept / Stop), the task stays in review ("Needs you" on the board)
//   block  -> task_blocked gate_unmet (Supervisor asks nobody)
// CardBook keeps the accepted results and the return notes the dispatcher's bodyFor puts into a card right before task.assign;
// the queue's stored body is never rewritten. Both are rebuilt from the overlord's own ledger after a restart.
// v1.4.7 nc3 (docs/v1.4.7/README.md): the book also keeps the step each task is on. A mission task that goes out again because its
// machine dropped out starts at that step; a card gets the same warning as a note. The queue itself says that it was a drop: the task is
// ready again and its last run ended blocked (reclaim.ts; a returned card's last run ended in review).

import { BARE_STOP_RE } from "../chat/api.ts";
import { dropBodyOf, isDropEvent, stepAfterLine, type StepPlace } from "../plan/resume.ts";
import { BLOCK_GATE_UNMET } from "../runner/card_loop.ts";
import { dropWords } from "../runner/turn_text.ts";
import { asRecord, strList } from "../util/coerce.ts";
import { clip } from "../util/text.ts";
import type { CardReport, CardReportGate, MissionCard } from "./types.ts";

export type AcceptTo = "accept" | "return" | "ask" | "block";

/** One required check the report did not pass: a gate id, or a `returns` field name. */
export interface GateMiss {
  id: string;
  says: string;
  evidence: string;
}

export interface AcceptDecision {
  to: AcceptTo;
  failed: GateMiss[];
  /**
   * k62n: required gates the runner could not tell (met=unsure, its evidence says why). They do not stop the card: with no `failed`
   * the card is accepted and the owner's line says "not fully checked" and why (design point D: a doubt never stops a mission alone).
   */
  unchecked: GateMiss[];
  /** One plain line for the owner. */
  line: string;
  block_reason?: typeof BLOCK_GATE_UNMET;
}

// The same kinds the minion runner checks an `answer` gate with (runner/card_loop.ts checkAnswer; not exported there).
const KIND_OK: Record<string, (v: unknown) => boolean> = {
  number: (v) => typeof v === "number" && Number.isFinite(v),
  string: (v) => typeof v === "string",
  boolean: (v) => typeof v === "boolean",
  array: Array.isArray,
  object: (v) => asRecord(v) !== undefined && !Array.isArray(v),
};

const absent = (v: unknown): boolean => v === undefined || v === null || (typeof v === "string" && v.trim() === "");

/** The answer fields against `returns`: present unless the kind ends in "?", and of that kind. */
function returnMisses(card: MissionCard, result: Record<string, unknown>): GateMiss[] {
  const out: GateMiss[] = [];
  for (const [name, said] of Object.entries(card.returns)) {
    const kind = said.trim().toLowerCase();
    const optional = kind.endsWith("?");
    const bare = kind.replace(/\?$/, "");
    const v = result[name];
    if (absent(v)) {
      if (!optional) out.push({ id: name, says: `The report gives ${name}`, evidence: `${name} is missing from the report` });
    } else if (KIND_OK[bare] && !KIND_OK[bare](v)) {
      out.push({ id: name, says: `The report gives ${name}`, evidence: `${name} should be a ${bare}, the report says ${clip(JSON.stringify(v) ?? "", 60)}` });
    }
  }
  return out;
}

/**
 * One required gate: a miss (the runner did not check it, only the agent says so, a proven no, no evidence), `unchecked` (the runner
 * could not tell and says why, k62n), or neither (yes with evidence).
 */
function gateCheck(id: string, says: string, g: CardReportGate | undefined): { miss?: GateMiss; unchecked?: GateMiss } {
  if (!g) return { miss: { id, says, evidence: "the minion's runner did not check it" } };
  if (g.by !== "runner") return { miss: { id, says, evidence: `only the agent says so${g.evidence.trim() ? `: ${clip(g.evidence, 120)}` : ""}` } };
  if (g.met === "no") return { miss: { id, says, evidence: g.evidence.trim() ? clip(g.evidence, 200) : "the runner's check says no" } };
  if (!g.evidence.trim()) return { miss: { id, says, evidence: "the runner's check gave no evidence" } };
  return g.met === "yes" ? {} : { unchecked: { id, says, evidence: clip(g.evidence, 200) } };
}

const cardName = (card: MissionCard): string => `Card ${card.card_no} of ${card.cards}`;
const missWords = (failed: GateMiss[]): string => clip(failed.map((f) => `${f.id} (${clip(f.says, 80)}): ${f.evidence}`).join("; "), 400);

/**
 * The overlord's check of a card report (design 2.5 point 2). Accept when every required gate is `yes` by the runner with
 * evidence (or `unsure` with evidence: accepted as "not fully checked", k62n) and the answer fields match `returns`; a proven `no`
 * still counts as a miss; a report with status `failed` is an honest no and is accepted (the mission judge decides). `tries` counts this card's reports so far, this one included: the first miss returns the card, the second
 * asks the owner (Advisor, Operator) or blocks it gate_unmet (Supervisor).
 */
export function acceptCard(card: MissionCard, report: CardReport | null | undefined, tries: number): AcceptDecision {
  const failed: GateMiss[] = [];
  const unchecked: GateMiss[] = [];
  if (!report) {
    failed.push({ id: "report", says: "The card sends its report", evidence: "no card report reached the main machine" });
  } else if (report.status === "failed") {
    const why = report.summary.trim() || card.title;
    return { to: "accept", failed, unchecked, line: `${cardName(card)} found an honest no: ${clip(why, 200)}. The mission check decides what it means.` };
  } else if (report.status !== "done") {
    failed.push({ id: "status", says: "The card is done", evidence: `the card ended ${report.status}` });
  } else {
    for (const gate of card.gates) {
      if (!gate.required) continue;
      const c = gateCheck(gate.id, gate.says, report.gates.find((g) => g.id === gate.id));
      if (c.miss) failed.push(c.miss);
      if (c.unchecked) unchecked.push(c.unchecked);
    }
    failed.push(...returnMisses(card, report.result));
  }
  if (failed.length === 0 && unchecked.length > 0) {
    return { to: "accept", failed, unchecked, line: `${cardName(card)} is accepted but not fully checked: ${clip(card.title, 160)}. Not fully checked: ${missWords(unchecked)}. Going on; say Stop to end the mission.` };
  }
  if (failed.length === 0) return { to: "accept", failed, unchecked, line: `${cardName(card)} passed its checks: ${clip(card.title, 160)}.` };
  if (tries <= 1) {
    return { to: "return", failed, unchecked: [], line: `${cardName(card)} did not pass its checks: ${missWords(failed)}. Sending it once more with what was missing.` };
  }
  if (card.mode === "supervisor") {
    return { to: "block", failed, unchecked: [], block_reason: BLOCK_GATE_UNMET, line: `${cardName(card)} did not pass its checks twice: ${missWords(failed)}. It stops here.` };
  }
  return {
    to: "ask",
    failed,
    unchecked: [],
    line: `I stopped at card ${card.card_no} of ${card.cards}: "${clip(card.title, 100)}". It did not pass its checks twice: ${missWords(failed)}. Nothing else of this card runs. Reply Retry (send this card once more), Accept (take it as it is) or Stop (end the mission).`,
  };
}

/** What a returned card carries on its next send, one line per miss ("last try: G1 not met: <evidence>"). */
export function returnNotes(d: AcceptDecision): string[] {
  return d.failed.map((f) => `last try: ${f.id} not met: ${f.evidence}`);
}

/** The card in a task body (fan-out: `{mission_id, ..., card}`), or undefined for any other task. */
export function cardOfBody(body: string): { body: Record<string, unknown>; card: MissionCard } | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return undefined;
  }
  const rec = asRecord(parsed);
  const card = asRecord(rec?.card);
  if (!rec || !card || typeof card.card_no !== "number") return undefined;
  return { body: rec, card: card as unknown as MissionCard };
}

/** A card report as it rides a task_result payload (parsed on the minion; read loosely here, never trusted for more). */
export function reportOf(raw: unknown): CardReport | null {
  const r = asRecord(raw);
  if (!r || typeof r.status !== "string") return null;
  const gates: CardReportGate[] = [];
  for (const g of Array.isArray(r.gates) ? r.gates : []) {
    const x = asRecord(g);
    if (!x || typeof x.id !== "string") continue;
    gates.push({
      id: x.id,
      met: x.met === "yes" || x.met === "no" ? x.met : "unsure",
      by: x.by === "runner" ? "runner" : "agent",
      evidence: typeof x.evidence === "string" ? x.evidence : "",
    });
  }
  return {
    card_id: typeof r.card_id === "string" ? r.card_id : "",
    status: r.status as CardReport["status"],
    summary: typeof r.summary === "string" ? r.summary : "",
    result: asRecord(r.result) ?? {},
    gates,
  };
}

/**
 * The queue a task.result is recorded through (dispatch/consume.ts consumeTaskEvent): a card's report rides the overlord's own
 * task_result event, so the lane reads it from this node's ledger for a minion's card and for the main machine's own alike.
 */
export function cardReportQueue<Q extends { store: unknown; record(kind: string, payload: Record<string, unknown>): Promise<unknown> }>(queue: Q, payload: unknown): Q {
  const report = asRecord(asRecord(payload)?.report);
  if (!report) return queue;
  return { ...queue, store: queue.store, record: (kind: string, rec: Record<string, unknown>) => queue.record(kind, kind === "task_result" ? { ...rec, report } : rec) };
}

type TaskRow = { task_id: string; body: string; state: string; mission_id: string | null };

/**
 * The accepted results of card tasks and the notes of a returned card, for the dispatcher's bodyFor (fleet/src/dispatch/send.ts).
 * After a restart the node calls expect() before its first ledger read and primed() after it: until then a card task waits in
 * ready instead of going out without its parents' results.
 */
export class CardBook {
  private readonly results = new Map<string, Record<string, unknown>>();
  private readonly notes = new Map<string, string[]>();
  private readonly steps = new Map<string, StepPlace>();
  private loading = false;

  accepted(task_id: string, result: Record<string, unknown>): void {
    this.results.set(task_id, result);
    this.notes.delete(task_id);
  }

  returned(task_id: string, notes: string[]): void {
    this.notes.set(task_id, notes);
  }

  /** nc3: the step a task is on (undefined: the task ended). */
  onStep(task_id: string, at: StepPlace | undefined): void {
    if (at) this.steps.set(task_id, at);
    else this.steps.delete(task_id);
  }

  stepOf(task_id: string): StepPlace | undefined {
    return this.steps.get(task_id);
  }

  /** Whether the ledger was read (always, when nobody called expect()). */
  ready(): boolean {
    return !this.loading;
  }

  expect(): void {
    this.loading = true;
  }

  primed(): void {
    this.loading = false;
  }

  /**
   * The body a ready task goes out with: undefined = the stored body as it is (not a card, nothing to add), null = wait (the
   * ledger is not read yet), else the card with `information.from_cards` filled from the parents' accepted results
   * ("c<n>.<field>") and this card's return notes added to `owner_notes`. nc3: after a drop, a mission task with no card goes on from
   * its step, but only on the machine that did the steps before it (another machine has none of that work: it gets the stored body).
   */
  bodyFor(store: {
    get(task_id: string): Pick<TaskRow, "body"> | null;
    parents(task_id: string): string[];
    runs(task_id: string): Array<{ claimed_by: string; outcome: string | null }>;
  }): (task: Pick<TaskRow, "task_id" | "body" | "mission_id">, node_id: string) => string | null | undefined {
    return (task, node_id) => {
      const own = cardOfBody(task.body);
      const last = store.runs(task.task_id).at(-1);
      const dropped = last?.outcome === "blocked";
      if (this.loading && (own || dropped)) return null;
      if (!own) return dropped && task.mission_id && last.claimed_by === node_id ? dropBodyOf(task.body, this.steps.get(task.task_id)) : undefined;
      const from: Record<string, unknown> = {};
      for (const parent of store.parents(task.task_id)) {
        const result = this.results.get(parent);
        const no = result ? cardOfBody(store.get(parent)?.body ?? "")?.card.card_no : undefined;
        if (!result || no === undefined) continue;
        for (const [k, v] of Object.entries(result)) from[`c${no}.${k}`] = v;
      }
      const notes = [...(this.notes.get(task.task_id) ?? []), ...(dropped ? [dropWords("this job")] : [])];
      if (Object.keys(from).length === 0 && notes.length === 0) return undefined;
      const info = asRecord(own.card.information) ?? {};
      const information = {
        ...info,
        from_cards: { ...(asRecord(info.from_cards) ?? {}), ...from },
        owner_notes: [...strList(info.owner_notes), ...notes],
      };
      return JSON.stringify({ ...own.body, card: { ...own.card, information } });
    };
  }
}

const RETRY_RE = /^\W*(?:please\s+)?(?:retry|try(?:\s+(?:it|this|this card|the card))?\s+again)(?:\s+please)?\W*$/i;
const ACCEPT_RE = /^\W*(?:please\s+)?(?:accept|skip|take it as it is)(?:\s+(?:it|this|this card|the card))?(?:\s+as\s+it\s+is)?(?:\s+please)?\W*$/i;

/** The owner's words in a mission chat that answer a card's question: Retry, Accept (or Skip: take it as it is), or a bare Stop. */
export function cardAnswerWord(text: unknown): "retry" | "accept" | "stop" | null {
  if (typeof text !== "string") return null;
  if (RETRY_RE.test(text)) return "retry";
  if (ACCEPT_RE.test(text)) return "accept";
  return BARE_STOP_RE.test(text) ? "stop" : null;
}

/** The fixed id of the owner question of one card run (its mission chat line): asked once, also after a restart. */
export const cardAskId = (task_id: string, run_id: string): string => `card-ask:${task_id}:${run_id}`;

export interface CardAsk {
  mission_id: string;
  task_id: string;
  run_id: string;
  msg_id: string;
  text: string;
}

export interface CardLaneDeps {
  store: {
    get(task_id: string): TaskRow | null;
    runs(task_id: string): Array<{ run_id: string; outcome: string | null }>;
  };
  /** The A9 queue's record (FleetTasks.record): ledger first, then the projection. */
  record(kind: "task_result" | "task_assigned" | "task_blocked", payload: Record<string, unknown>): Promise<unknown>;
  book: CardBook;
  /** Posts the owner question in that mission's chat with msg_id (a mission_msg on the ledger, so a replay knows it was asked). */
  ask(q: CardAsk): Promise<void>;
  onError(err: unknown): void;
}

interface Pending {
  run_id: string;
  report: CardReport | null;
}

/**
 * The overlord's review lane for card tasks, fed by this node's own ledger (apply) and acting once per task and run (settle).
 * The queue's state is the authority: a run is decided only while its task is in review and that run is the task's last one,
 * so a replayed review (twice in one read, or the whole ledger after a restart) never acts twice.
 */
export class CardLane {
  private readonly pending = new Map<string, Pending>();
  private readonly asked = new Set<string>();

  private readonly d: CardLaneDeps;

  constructor(d: CardLaneDeps) {
    this.d = d;
  }

  /** One event of the overlord's own ledger (never a minion's replicated copy). */
  apply(ev: { kind: string; payload?: unknown }): void {
    const p = asRecord(ev.payload);
    if (!p) return;
    if (ev.kind === "mission_msg") {
      if (typeof p.msg_id === "string" && p.msg_id.startsWith("card-ask:")) this.asked.add(p.msg_id);
      return;
    }
    const task_id = typeof p.task_id === "string" ? p.task_id : "";
    if (!task_id) return;
    if (ev.kind === "task_progress") {
      const at = p.op === undefined ? stepAfterLine(p.text) : undefined;
      if (at) this.d.book.onStep(task_id, at);
      return;
    }
    if (ev.kind === "task_blocked") {
      this.pending.delete(task_id);
      if (!isDropEvent(ev)) this.d.book.onStep(task_id, undefined);
      return;
    }
    if (ev.kind !== "task_result") return;
    this.d.book.onStep(task_id, undefined);
    if (p.outcome === "review" && typeof p.run_id === "string") {
      this.pending.set(task_id, { run_id: p.run_id, report: reportOf(p.report) });
      return;
    }
    this.pending.delete(task_id);
    const result = asRecord(p.result);
    if (p.outcome === "accepted" && result) this.d.book.accepted(task_id, result);
    if (p.outcome === "returned" && Array.isArray(p.notes)) this.d.book.returned(task_id, strList(p.notes));
  }

  /** Decides every review read so far that is still open in the queue. Answers how many it acted on. */
  async settle(): Promise<number> {
    let n = 0;
    for (const [task_id, pend] of [...this.pending]) {
      const open = this.open(task_id, pend);
      if (!open) {
        this.pending.delete(task_id);
        continue;
      }
      const tries = this.d.store.runs(task_id).filter((r) => r.outcome === "review").length;
      const decision = acceptCard(open.card, pend.report, tries);
      try {
        if (await this.act(open.task, pend, decision)) n++;
      } catch (err) {
        this.pending.delete(task_id); // one try per run: a refused record is not retried every poll
        this.d.onError(err);
      }
    }
    return n;
  }

  /** The card task of this mission that waits on the owner's answer to its question, if any. */
  waiting(mission_id: string): { task_id: string; card_no: number } | undefined {
    for (const [task_id, pend] of this.pending) {
      if (!this.asked.has(cardAskId(task_id, pend.run_id))) continue;
      const open = this.open(task_id, pend);
      if (open && open.task.mission_id === mission_id) return { task_id, card_no: open.card.card_no };
    }
    return undefined;
  }

  /**
   * The owner's answer to the question of this mission's waiting card: Retry sends it once more with the notes, Accept takes the
   * report as it is. The plain line to say back, or null when no card of this mission waits.
   */
  async answer(mission_id: string, word: "retry" | "accept", by: string): Promise<string | null> {
    const w = this.waiting(mission_id);
    const pend = w ? this.pending.get(w.task_id) : undefined;
    const open = w && pend ? this.open(w.task_id, pend) : undefined;
    if (!w || !pend || !open) return null;
    this.pending.delete(w.task_id);
    const name = `card ${open.card.card_no} of ${open.card.cards}`;
    if (word === "accept") {
      await this.accept(open.task, pend, `Taken as it is by ${by}.`, by);
      return `Taking ${name} as it is.`;
    }
    const notes = returnNotes(acceptCard(open.card, pend.report, 1));
    await this.returnCard(open.task, notes, `Sent once more: ${by} said Retry.`, by);
    return `Sending ${name} once more.`;
  }

  private open(task_id: string, pend: Pending): { task: TaskRow; card: MissionCard } | undefined {
    const task = this.d.store.get(task_id);
    if (!task || task.state !== "review") return undefined;
    if (this.d.store.runs(task_id).at(-1)?.run_id !== pend.run_id) return undefined;
    const own = cardOfBody(task.body);
    return own ? { task, card: own.card } : undefined;
  }

  private async act(task: TaskRow, pend: Pending, d: AcceptDecision): Promise<boolean> {
    const mission = task.mission_id ? { mission_id: task.mission_id } : {};
    switch (d.to) {
      case "accept":
        this.pending.delete(task.task_id);
        await this.accept(task, pend, d.line, "overlord");
        return true;
      case "return":
        this.pending.delete(task.task_id);
        await this.returnCard(task, returnNotes(d), d.line, "overlord");
        return true;
      case "block":
        this.pending.delete(task.task_id);
        await this.d.record("task_blocked", { task_id: task.task_id, ...mission, block_reason: d.block_reason ?? BLOCK_GATE_UNMET, detail: clip(d.line, 500) });
        return true;
      case "ask": {
        const msg_id = cardAskId(task.task_id, pend.run_id);
        if (this.asked.has(msg_id) || !task.mission_id) return false;
        this.asked.add(msg_id);
        await this.d.ask({ mission_id: task.mission_id, task_id: task.task_id, run_id: pend.run_id, msg_id, text: d.line });
        return true;
      }
    }
  }

  private async accept(task: TaskRow, pend: Pending, line: string, by: string): Promise<void> {
    const mission = task.mission_id ? { mission_id: task.mission_id } : {};
    // a failed card is an honest no with no result: its numbers (what the agent saw last, cz0 evidence 15) never reach a later card's
    // from_cards, also when an older minion still sends them
    const result = pend.report && pend.report.status !== "failed" ? pend.report.result : {};
    // the book first: `done` promotes the children at once and the dispatcher may send them before the next ledger read
    this.d.book.accepted(task.task_id, result);
    await this.d.record("task_result", { task_id: task.task_id, ...mission, outcome: "accepted", result, text: line, by });
    await this.d.record("task_result", { task_id: task.task_id, ...mission, outcome: "done" });
  }

  private async returnCard(task: TaskRow, notes: string[], line: string, by: string): Promise<void> {
    const mission = task.mission_id ? { mission_id: task.mission_id } : {};
    this.d.book.returned(task.task_id, notes);
    await this.d.record("task_result", { task_id: task.task_id, ...mission, outcome: "returned", notes, text: line, by });
    await this.d.record("task_assigned", { op: "assign", task_id: task.task_id, ...mission });
  }
}
