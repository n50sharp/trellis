// T110 step 3: the mission chat API (E36-S05).
// Specification references:
// - specs/009-missions/tasks.md O10a: GET /mission/api/<id>/chat?minion=<id>&after=<msg_id> -> [msg];
//   POST /mission/api/<id>/chat {text, to?}; POST /mission/api/<id>/chat/<msg_id>/<approve|deny|redirect|ask|dismiss>
//   {note?}; SSE /mission/api/stream event chat carrying the mission id
// - specs/009-missions/spec.md design decisions 3 (mission_msg, fleet kind task.steer applied as the E28 steer),
//   6 (chat is the main interaction) and 8 (approve forwards to the pending sprint-8 approval; redirect cancels and
//   re-issues under the mission with the owner's note; ask is a follow-up task to the same minion; every action is
//   audited, actor human:<login>), scenario 5
//
// Ledger first: a posted message is appended as mission_msg through the core, then applied with its receipt. Every
// action also appends a mission_msg from the actor (the audit line) after its side effect. Nothing new is invented:
// approve/deny call the existing approval decide, redirect/ask create ordinary E31 tasks under the mission.

import type http from "node:http";
import { CoreError, type ErrorCode, type LedgerAppendEventInput } from "@trellis/aux-sdk";

import type { AppendFn } from "../store/api.ts";
import { ulid } from "../store/api.ts";
import type { Alerts } from "./alerts.ts";
import { runApprovals, type RunApproval } from "../trust/run_approvals.ts";
import { isChatKind, projectChat, taskPicture, type ChatActionName, type ChatContext, type ChatEvent, type ChatMessage, type ChatTaskInfo } from "./project.ts";
import { isOwnerQuestion } from "../findings/consume.ts";
import { missionWordOf, missionWordReply, type MissionWord } from "../assist/mission_words.ts";

/** An E31 task as the chat needs it. */
export interface ChatTask extends ChatTaskInfo {
  app?: Record<string, unknown> | null;
  /** R89: the agent profile name that answers for this task, when known. */
  agent_name?: string;
  /** R89: the friendly machine name this task runs on, when known. */
  machine_name?: string;
}

/** The E31 queue (FleetTasks from @trellis/fleet/queue, adapted). */
export interface ChatTasksPort {
  get(task_id: string): ChatTask | null;
  list(mission_id: string): ChatTask[];
  create(p: {
    idempotency_key: string;
    title: string;
    body?: string;
    assignee: string;
    mission_id?: string;
    app?: Record<string, unknown>;
  }): Promise<{ task: { task_id: string } }>;
}

/** The core fleet channel (FleetSendPort from @trellis/fleet fits). */
export interface ChatFleetPort {
  send(msg: { kind: string; to: string; payload: Record<string, unknown> }): Promise<unknown>;
}

/** The existing sprint-8 approval decide (POST /canvas/approvals/<id>). */
export interface ChatApprovalsPort {
  decide(request_id: string, p: { decision: "approve" | "deny"; note?: string; by: string }): Promise<unknown>;
}

export interface MissionChatOptions {
  append: AppendFn;
  fleet: ChatFleetPort;
  tasks: ChatTasksPort;
  approvals: ChatApprovalsPort;
  alerts: Alerts;
  /** SSE fan-out on /mission/api/stream (event chat). */
  publish?: (ev: { event: "chat"; mission_id: string; msg_id?: string }) => void;
  now?: () => Date;
  newMsgId?: () => string;
  /** This machine's node id (R45): a task assigned/claimed as minion:<this id> runs on the main machine. */
  selfNode?: () => string | undefined;
  /** R89: friendly name of the overlord/main machine, when known. */
  selfName?: () => string | undefined;
  /** R89: look up a friendly machine name for a minion node id. */
  machineName?: (node: string) => string | undefined;
  /** R89: look up the agent profile name for a task, when known. */
  agentName?: (task: ChatTask) => string | undefined;
  /** R45: steer a task running on the main machine (its own runner; the core cannot send to itself). */
  localSteer?: (p: { task_id: string; text: string; by: string }) => Promise<unknown>;
  /**
   * R113m: "stop mission" in chat. Ends every running step of the mission on every machine at once (the owner's attached tabs and
   * opened apps stay) and returns the plain line to say back. Throws a plain E_CONFLICT when the mission is not running.
   */
  stopMission?: (mission_id: string, by: string) => Promise<{ said: string }>;
  /**
   * R155: the owner's bare "Stop" in the mission chat also ends the mission itself (every step on every machine is cancelled; the mission fails as
   * "stopped"). Resolves null when the mission is neither running nor blocked (nothing to end); throws a plain message when it cannot be stopped.
   */
  stopIfOpen?: (mission_id: string, by: string) => Promise<{ said: string } | null>;
  /**
   * v1.1.1 D14 (R194): the task of the mission's CURRENT run whose step waits for the owner's Retry / Skip / Stop (missions.ts: the mission's
   * block of kind "question"), with the step it waits on. Missing: the newest running or claimed task whose last line is that question.
   */
  waitingTask?: (mission_id: string) => { task_id: string; step?: number } | undefined;
  /**
   * v1.1.1 D18 (R193, 10 Dec bug "15 Talk-to entries per old run"): whether the task belongs to the mission's CURRENT run (missions.ts
   * ofCurrentRun). GET chat/agents lists only those. Missing: every task of the mission counts.
   */
  currentRun?: (mission_id: string, task_id: string) => boolean;
  /**
   * v1.2.0 M10 (R206): whether the mission is still open. With it, `trim()` drops every ended mission not touched in the last `keepMs` (24 h) from
   * memory (and cuts an ended one that stays to its last `keepLines` (200) events). Missing: nothing is ever dropped (tests, minions).
   */
  isOpen?: (mission_id: string) => boolean;
  /** v1.2.0 M10: every chat event of one mission from the ledger (own and replicated), for a mission that left memory; `ensure()` calls it. */
  load?: (mission_id: string) => Promise<ChatEvent[]>;
  keepMs?: number;
  keepLines?: number;
}

/** One mission's chat events in memory (v1.2.0 M10). */
interface ChatRec {
  events: ChatEvent[];
  seen: Set<string>;
  /** Newest event time (ms): an ended mission stays while this is inside keepMs. */
  lastMs: number;
  /** The mission left memory earlier: only the events since are here; `ensure()` reads the rest from the ledger. */
  partial: boolean;
  /** An ended mission cut to its last lines: `ensure()` reads the rest from the ledger. */
  capped: boolean;
  /** A page asked for this mission: it stays until then (ms). */
  holdUntil: number;
  /** Events added through `events.push` below (recommendations, pane acts, replicated approvals): their ids leave `compatIndex` with the record. */
  compat?: Set<string>;
}

const KEEP_MS = 24 * 3600 * 1000;
const KEEP_LINES = 200;
const HOLD_MS = 10 * 60 * 1000;

/** R113m: the owner asks to stop the whole mission ("stop mission", "please stop the mission now"). A bare "stop" is not it: it may mean one step. */
/**
 * v1.0.12 review (R146a): the owner's bare "Stop" typed in the mission chat with the Talk-to picker on its default (no `to`). It goes
 * to every running or claimed task of the mission (the main machine's own runner and each minion), where the runner ends the run at
 * any step (runner/run.ts BARE_STOP_RE takes the same words).
 */
export const BARE_STOP_RE = /^\s*(?:stop|stop it)\s*[.!]*\s*$/i;
export const STOP_MISSION_RE = /^\s*(?:please\s+)?(?:stop|end|cancel|abort)\s+(?:the\s+|this\s+|my\s+)?(?:whole\s+)?mission(?:\s+now)?\s*[.!]?\s*$/i;

/** One agent the owner can talk to (R45): a task of the mission, on the main machine or a minion. */
export interface ChatAgent {
  /** The `to` of POST chat: task:<task_id>. */
  to: string;
  /** Plain name: the minion's id, or "main machine". */
  name: string;
  machine: "main" | "minion";
  node: string | null;
  task_id: string;
  title: string;
  state: string;
  running: boolean;
  /** R89: the agent profile name that answers for this task, when known. */
  agent_name?: string;
  /** R89: the friendly machine name this task runs on, when known. */
  machine_name?: string;
}

export const CHAT_ACTIONS: readonly ChatActionName[] = ["approve", "deny", "redirect", "ask", "dismiss"];

function fail(code: ErrorCode, message: string): CoreError {
  return new CoreError({ code, message });
}

function minionNode(who: string | undefined): string | null {
  return who && who.startsWith("minion:") ? who.slice("minion:".length) : null;
}

function taskMinion(t: ChatTask): string | undefined {
  return t.minion ?? (t.assignee.startsWith("minion:") ? t.assignee : undefined);
}

export class MissionChat {
  private readonly o: MissionChatOptions;
  /** v1.2.0 M10 (R206): per mission, so an ended mission can leave memory (before: one array and one id set for every mission since the ledger began). */
  private readonly recs = new Map<string, ChatRec>();
  /** Missions that left memory (ids only): a new line for one of them starts a partial record that `ensure()` completes from the ledger. */
  private readonly gone = new Set<string>();
  private readonly loading = new Map<string, Promise<void>>();
  /**
   * wire_trust_overlord.ts keeps recommendations, pane acts and replicated approvals "on the chat's event list" through `events.push` and
   * `seen.has/add` (the old flat fields). Same two calls, now routed per mission; an event with no mission (a minion's approval, request_id only)
   * goes to `loose`, which every mission's projection reads and `trim()` ages out.
   */
  private readonly loose: ChatEvent[] = [];
  private readonly compatIndex = new Map<string, string>();
  private readonly pendingSeen = new Set<string>();
  readonly events = { push: (ev: ChatEvent): number => (this.keepCompat(ev), 1) };
  readonly seen = {
    has: (id: string): boolean => this.compatIndex.has(id) || this.pendingSeen.has(id),
    add: (id: string): void => void this.pendingSeen.add(id),
  };
  private readonly now: () => Date;
  private readonly newMsgId: () => string;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(opts: MissionChatOptions) {
    this.o = opts;
    this.now = opts.now ?? (() => new Date());
    this.newMsgId = opts.newMsgId ?? (() => `c-${ulid(this.now().getTime())}`);
  }

  private context(): ChatContext {
    return { task: (id) => this.o.tasks.get(id), ...this.o.alerts.context() };
  }

  /** The mission an event belongs to (its mission_id, else its task's mission), null when none. The ledger loader of M10 uses the same rule. */
  missionOf(ev: ChatEvent): string | null {
    const p = (ev.payload ?? {}) as Record<string, unknown>;
    if (typeof p.mission_id === "string") return p.mission_id;
    if (typeof p.task_id === "string") return this.o.tasks.get(p.task_id)?.mission_id ?? null;
    return null;
  }

  /** Feed one ledger event (any kind; only chat kinds are kept). Raises its alert row and publishes chat. */
  async apply(ev: ChatEvent): Promise<boolean> {
    if (!isChatKind(ev.kind)) return false;
    const mission_id = this.missionOf(ev);
    if (!mission_id) return false;
    if (this.recs.get(mission_id)?.seen.has(ev.event_id)) return false;
    this.store(mission_id, ev);
    await this.o.alerts.observe(ev, mission_id);
    this.o.publish?.({ event: "chat", mission_id });
    return true;
  }

  private store(mission_id: string, ev: ChatEvent): ChatRec {
    let rec = this.recs.get(mission_id);
    if (!rec) this.recs.set(mission_id, (rec = { events: [], seen: new Set(), lastMs: 0, partial: this.gone.has(mission_id), capped: false, holdUntil: 0 }));
    rec.seen.add(ev.event_id);
    rec.events.push(ev);
    rec.lastMs = Math.max(rec.lastMs, this.eventMs(ev));
    return rec;
  }

  private keepCompat(ev: ChatEvent): void {
    this.pendingSeen.delete(ev.event_id);
    const m = (ev.payload as { mission_id?: unknown } | undefined)?.mission_id;
    if (typeof m === "string") {
      const rec = this.store(m, ev);
      (rec.compat ??= new Set()).add(ev.event_id);
      this.compatIndex.set(ev.event_id, m);
    } else {
      this.loose.push(ev);
      this.compatIndex.set(ev.event_id, "");
    }
  }

  private eventMs(ev: ChatEvent): number {
    const p = (ev.payload ?? {}) as Record<string, unknown>;
    const t = Date.parse(ev.ts ?? (typeof p.at === "string" ? p.at : ""));
    return Number.isFinite(t) ? t : this.now().getTime();
  }

  private eventsOf(mission_id: string): ChatEvent[] {
    const own = this.recs.get(mission_id)?.events ?? [];
    return this.loose.length > 0 ? [...own, ...this.loose] : own;
  }

  /** v1.2.0 M10: something happens in this mission now (a line posted, a report): it stays held for the next 24 h. */
  touch(mission_id: string): void {
    const rec = this.recs.get(mission_id);
    if (rec) rec.lastMs = Math.max(rec.lastMs, this.now().getTime());
  }

  /** Mission ids whose chat events are in memory. */
  held(): string[] {
    return [...this.recs.keys()];
  }

  /** How many chat events of the mission are in memory. */
  lines(mission_id: string): number {
    return this.recs.get(mission_id)?.events.length ?? 0;
  }

  /**
   * v1.2.0 M10 (R206): drop every ended mission not touched in the last 24 h from memory, and cut an ended one that stays to its last 200 events
   * (open missions are never cut). A dropped mission is read from the ledger again by `ensure()`. Returns how many missions left.
   */
  trim(): number {
    const isOpen = this.o.isOpen;
    if (!isOpen) return 0;
    const now = this.now().getTime();
    const keepMs = this.o.keepMs ?? KEEP_MS;
    const keepLines = this.o.keepLines ?? KEEP_LINES;
    let dropped = 0;
    for (const [m, rec] of this.recs) {
      if (isOpen(m) || now - rec.lastMs < keepMs || now < rec.holdUntil) {
        if (!isOpen(m) && now >= rec.holdUntil && rec.events.length > keepLines) {
          rec.events = rec.events.slice(-keepLines);
          rec.seen = new Set(rec.events.map((e) => e.event_id));
          rec.capped = true;
        }
        continue;
      }
      for (const id of rec.compat ?? []) this.compatIndex.delete(id);
      this.recs.delete(m);
      this.gone.add(m);
      dropped++;
    }
    if (this.loose.length > 0) {
      const keep = this.loose.filter((e) => now - this.eventMs(e) < keepMs);
      for (const e of this.loose) if (!keep.includes(e)) this.compatIndex.delete(e.event_id);
      this.loose.splice(0, this.loose.length, ...keep);
    }
    return dropped;
  }

  /**
   * v1.2.0 M10: make `list(mission_id)` whole again for a mission that left memory (or was cut): its events are read from the ledger once and kept
   * for ten minutes. A mission that never left memory costs nothing here.
   */
  async ensure(mission_id: string): Promise<void> {
    const rec = this.recs.get(mission_id);
    if (!(rec ? rec.partial || rec.capped : this.gone.has(mission_id)) || !this.o.load) return;
    let p = this.loading.get(mission_id);
    if (!p) this.loading.set(mission_id, (p = this.hydrate(mission_id).finally(() => this.loading.delete(mission_id))));
    await p;
  }

  private async hydrate(mission_id: string): Promise<void> {
    const loaded = await this.o.load!(mission_id);
    const rec = this.recs.get(mission_id);
    const byId = new Map<string, ChatEvent>();
    for (const e of loaded) if (isChatKind(e.kind)) byId.set(e.event_id, e);
    for (const e of rec?.events ?? []) byId.set(e.event_id, e);
    const events = [...byId.values()]; // the loader answers in arrival order; projectChat sorts by seq itself
    this.recs.set(mission_id, {
      events,
      seen: new Set(byId.keys()),
      lastMs: Math.max(rec?.lastMs ?? 0, ...events.map((e) => this.eventMs(e))),
      partial: false,
      capped: false,
      holdUntil: this.now().getTime() + HOLD_MS,
    });
    this.gone.delete(mission_id);
  }

  /** GET /mission/api/<id>/chat */
  list(mission_id: string, q: { minion?: string; after?: string } = {}): ChatMessage[] {
    const { after, ...rest } = q;
    const base = projectChat(this.eventsOf(mission_id), this.context(), { mission_id, ...rest });
    // R73 Apprentice: a task of this machine waits for the owner's OK; it shows here with Approve / Deny and never times out.
    const last = base.length > 0 ? base[base.length - 1]!.seq : 0;
    const waiting = q.minion ? [] : runApprovals.list(mission_id).map((a, i) => runApprovalMessage(a, last + 1 + i));
    const all = [...base, ...waiting];
    if (!after) return all;
    const i = all.findIndex((m) => m.msg_id === after);
    return i >= 0 ? all.slice(i + 1) : all;
  }

  /** The task runs on this (main) machine: its claimed/assigned minion id is this node's own id. Real plans assign it as minion:<own node id>. */
  private isMain(t: ChatTask): boolean {
    const node = minionNode(taskMinion(t));
    if (!node) return false;
    const self = this.o.selfNode?.();
    return node === "overlord" || (!!self && node === self);
  }

  private agentOf(t: ChatTask): ChatAgent {
    const main = this.isMain(t);
    const node = main ? null : minionNode(taskMinion(t));
    const agentName = (t.agent_name ?? this.o.agentName?.(t) ?? "").trim();
    const machineName = main
      ? (this.o.selfName?.() ?? "").trim()
      : (t.machine_name ?? (node ? this.o.machineName?.(node) : undefined) ?? node ?? "").trim();
    return {
      to: `task:${t.task_id}`,
      // capability:<c> with no minion that claimed it yet: no machine is running it, so none is named
      name: main ? "main machine" : (node ?? "not started yet"),
      machine: main ? "main" : "minion",
      node,
      task_id: t.task_id,
      title: t.instruction ?? t.task_id,
      state: t.state,
      running: t.state === "running",
      ...(agentName ? { agent_name: agentName } : {}),
      ...(machineName ? { machine_name: machineName } : {}),
    };
  }

  /** GET /mission/api/<id>/chat/agents: the task agents of the mission's current run (R193: never an old run's), running ones first. */
  agents(mission_id: string): ChatAgent[] {
    const now = this.o.currentRun;
    const all = this.o.tasks
      .list(mission_id)
      .filter((t) => !now || now(mission_id, t.task_id))
      .map((t) => this.agentOf(t));
    return [...all.filter((a) => a.running), ...all.filter((a) => !a.running)];
  }

  /** R86: every task of the mission with the picture its events give (title, steps, step reached, block line, last note, updated at), oldest task first. */
  machineTasks(mission_id: string): ChatTaskInfo[] {
    return this.o.tasks.list(mission_id).map((t) => taskPicture(t, this.eventsOf(mission_id)));
  }

  /** The task a `to` names: task:<id>, minion:<id> (its running task, else its latest) or main. */
  private target(mission_id: string, to: string): { task?: ChatTask; name: string; assignee?: string } {
    const list = this.o.tasks.list(mission_id);
    if (to.startsWith("task:")) {
      const task = list.find((t) => t.task_id === to.slice(5));
      if (!task) throw fail("E_NOT_FOUND", `${to} is not a task of mission ${mission_id}`);
      return { task, name: this.agentOf(task).name };
    }
    if (to === "main") {
      const mains = list.filter((t) => this.isMain(t));
      const task = mains.find((t) => t.state === "running") ?? mains.find((t) => t.state === "claimed") ?? mains.at(-1);
      const self = this.o.selfNode?.();
      return { ...(task ? { task } : {}), name: "main machine", ...(self ? { assignee: `minion:${self}` } : {}) };
    }
    if (!minionNode(to)) throw fail("E_BAD_REQUEST", "to must be minion:<id>, task:<id> or main");
    const mine = list.filter((t) => taskMinion(t) === to);
    const task = mine.find((t) => t.state === "running") ?? mine.find((t) => t.state === "claimed") ?? mine.at(-1);
    return { ...(task ? { task } : {}), name: to, assignee: to };
  }

  private async steerTask(task: ChatTask, text: string, by: string): Promise<void> {
    const payload = { task_id: task.task_id, text, by };
    if (this.isMain(task)) {
      // the core cannot send to itself: the main machine's own runner takes the steer
      if (!this.o.localSteer) throw fail("E_UNAVAILABLE", "the main machine cannot take instructions for its task right now");
      await this.o.localSteer(payload);
      return;
    }
    const node = minionNode(taskMinion(task));
    if (!node) throw fail("E_CONFLICT", `no machine has started "${task.instruction ?? task.task_id}" yet`);
    await this.o.fleet.send({ kind: "task.steer", to: node, payload });
  }

  /** D14: the task of the mission whose step waits for the owner's Retry / Skip / Stop now, with that step; undefined when none waits. */
  private waiting(mission_id: string): { task: ChatTask; step?: number } | undefined {
    const live = (t: ChatTask | null | undefined): t is ChatTask => !!t && (t.state === "running" || t.state === "claimed");
    if (this.o.waitingTask) {
      const w = this.o.waitingTask(mission_id);
      const task = w ? this.o.tasks.get(w.task_id) : null;
      return live(task) && task.mission_id === mission_id ? { task, ...(w!.step !== undefined ? { step: w!.step } : {}) } : undefined;
    }
    const asking = this.o.tasks
      .list(mission_id)
      .filter(live)
      .map((t) => ({ task: t, pic: taskPicture(t, this.eventsOf(mission_id)) }))
      .filter((x) => isOwnerQuestion(x.pic.last_note))
      .at(-1);
    if (!asking) return undefined;
    const at = /\bstep (\d+) of \d+/i.exec(asking.pic.last_note ?? "");
    return { task: asking.task, ...(at ? { step: Number(at[1]) } : {}) };
  }

  /**
   * v1.1.1 D14 (R194, design decision 8): the owner's words in this mission's chat that answer the step waiting for Retry / Skip / Stop
   * (assist/mission_words.ts, the runner's own word list) go to that task the steer way (task.steer -> runner, or the main machine's own
   * runner), never to a model. Answers the plain line to say back ("Retrying step 4 on effibit01."), or null: the words are no answer, or
   * no step of this mission waits. `record` also writes that line into the mission's chat (the mission chat POST; Agent Chat keeps its own).
   */
  answerWaiting(mission_id: string, text: string, by: string, opts: { record?: boolean } = {}): Promise<{ said: string; word: MissionWord; task_id: string } | null> {
    return this.serial(() => this.answerWaitingNow(mission_id, text, by, opts));
  }

  private async answerWaitingNow(mission_id: string, text: string, by: string, opts: { record?: boolean } = {}): Promise<{ said: string; word: MissionWord; task_id: string } | null> {
    const word = missionWordOf(text);
    if (!word) return null;
    const w = this.waiting(mission_id);
    if (!w) return null;
    await this.steerTask(w.task, text.trim(), by);
    const machine = this.agentOf(w.task).machine_name || this.agentOf(w.task).name;
    const said = missionWordReply(word, { ...(w.step !== undefined ? { step: w.step } : {}), machine });
    if (opts.record) await this.say(mission_id, "mission", said);
    return { said, word, task_id: w.task.task_id };
  }

  /**
   * POST /mission/api/<id>/chat {text, to?, resume?}: appends mission_msg; to a running task (task:<id>, minion:<id> or main)
   * also steers it. A task that is not running says so (E_CONFLICT); with resume the text starts it again as a new task.
   */
  post(mission_id: string, body: { text: string; to?: string; resume?: boolean }, by: string): Promise<ChatMessage> {
    return this.serial(async () => {
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (!text) throw fail("E_BAD_REQUEST", "text must be a non-empty string");
      const to = typeof body.to === "string" && body.to !== "" ? body.to : undefined;
      let steer: ChatTask | undefined;
      let restart: { assignee: string; app?: Record<string, unknown> | null } | undefined;
      if (to) {
        const t = this.target(mission_id, to);
        // R145: a claimed task is on its machine already (its first step line may not have come yet): it takes the words, Stop too
        if (t.task?.state === "running" || t.task?.state === "claimed") steer = t.task;
        else if (body.resume === true) {
          const assignee = t.task?.assignee ?? t.assignee;
          if (!assignee) throw fail("E_CONFLICT", `${t.name} has no task in mission ${mission_id} to start again`);
          restart = { assignee, app: t.task?.app ?? null };
        } else if (BARE_STOP_RE.test(text) && this.o.stopIfOpen) {
          // R155: Stop to a step that already stopped (blocked, nothing running to steer) still ends the mission, below
        } else {
          const what = t.task ? ` (its task "${t.task.instruction ?? t.task.task_id}" is ${t.task.state})` : "";
          throw fail("E_CONFLICT", `${t.name} has no running task in mission ${mission_id}${what}. Start it again to send this.`);
        }
      }
      const msg_id = await this.say(mission_id, by, text, to);
      if (!to && STOP_MISSION_RE.test(text) && this.o.stopMission) {
        let said: string;
        try {
          said = (await this.o.stopMission(mission_id, by)).said;
        } catch (err) {
          said = err instanceof Error && err.message ? err.message : "I could not stop the mission.";
        }
        await this.say(mission_id, "overlord", said);
        return this.list(mission_id).find((m) => m.msg_id === msg_id)!;
      }
      if (steer) await this.steerTask(steer, text, by);
      // v1.1.1 D14: "retry", "try again", "skip" with the Talk-to picker on its default answer the step that waits for them (the bare Stop
      // words keep their own way below: every running step hears them and the mission ends)
      if (!to && !BARE_STOP_RE.test(text) && !STOP_MISSION_RE.test(text) && missionWordOf(text)) {
        try {
          await this.answerWaitingNow(mission_id, text, by, { record: true });
        } catch (err) {
          await this.say(mission_id, "mission", `I could not pass that on: ${err instanceof Error && err.message ? err.message : String(err)}`);
        }
      }
      let reached = steer ? 1 : 0; // R155: how many running steps heard the Stop (each ends its own run, owner_stopped, and the mission follows)
      if (!to && BARE_STOP_RE.test(text)) {
        // v1.0.12 review: before, a bare Stop with no `to` was only a chat line: nothing was steered and the run went on
        const live = this.o.tasks.list(mission_id).filter((t) => t.state === "running" || t.state === "claimed");
        const missed: string[] = [];
        for (const t of live) {
          try {
            await this.steerTask(t, text, by);
          } catch (err) {
            missed.push(err instanceof Error && err.message ? err.message : String(err));
          }
        }
        reached += live.length - missed.length;
        if (missed.length > 0) await this.say(mission_id, "overlord", `I could not pass your Stop on: ${missed.join("; ")}`);
      }
      if (BARE_STOP_RE.test(text) && this.o.stopIfOpen && reached === 0) {
        // R155: no running step heard the Stop (its machine did not answer, or the step already stopped: blocked on a cap or an error): the
        // mission is ended here instead of staying running/blocked until it is archived. A step that heard it ends its own run (owner_stopped).
        let said: string | null;
        try {
          said = (await this.o.stopIfOpen(mission_id, by))?.said ?? null;
        } catch (err) {
          said = err instanceof Error && err.message ? err.message : "I could not stop the mission.";
        }
        if (said) await this.say(mission_id, "overlord", said);
      }
      if (restart) {
        const created = await this.newTask(mission_id, `resume/${msg_id}`, restart.assignee, text, restart.app);
        await this.say(mission_id, by, `start again ${created}: ${text}`);
      }
      return this.list(mission_id).find((m) => m.msg_id === msg_id)!;
    });
  }

  /** POST /mission/api/<id>/chat/<msg_id>/<action> {note?} */
  act(mission_id: string, msg_id: string, action: string, body: { note?: string }, by: string): Promise<{ ok: true; msg: ChatMessage }> {
    return this.serial(async () => {
      if (!(CHAT_ACTIONS as readonly string[]).includes(action)) throw fail("E_BAD_REQUEST", `unknown chat action ${action}`);
      await this.ensure(mission_id);
      const msg = this.list(mission_id).find((m) => m.msg_id === msg_id);
      if (!msg) throw fail("E_NOT_FOUND", `message ${msg_id} not found in mission ${mission_id}`);
      const offered = msg.actions.find((a) => a.action === action);
      if (!offered) throw fail("E_BAD_REQUEST", `${action} is not an action of a ${msg.type} message`);
      if (offered.done) throw fail("E_CONFLICT", `${action} on ${msg_id} is closed: ${offered.done}`);
      const note = typeof body.note === "string" && body.note.trim() !== "" ? body.note.trim() : undefined;
      if (msg_id.startsWith("run:")) {
        if (action !== "approve" && action !== "deny") throw fail("E_BAD_REQUEST", `${action} is not an action of a run approval`);
        if (!runApprovals.decide(msg_id, action, by)) throw fail("E_CONFLICT", `${msg_id} is not waiting any more`);
        await this.say(mission_id, by, `${action} ${msg_id}`);
        return { ok: true as const, msg: this.list(mission_id).find((m) => m.msg_id === msg_id)! };
      }
      const key = this.o.alerts.hit(this.eventOf(msg, mission_id)!, mission_id)?.key;
      const task = msg.refs.task_id ? this.o.tasks.get(msg.refs.task_id) : null;
      let audit: string;
      switch (action as ChatActionName) {
        case "approve":
        case "deny":
          await this.o.approvals.decide(msg.refs.request_id!, { decision: action as "approve" | "deny", ...(note ? { note } : {}), by });
          audit = `${action} ${msg.refs.request_id}`;
          break;
        case "redirect": {
          if (!task) throw fail("E_CONFLICT", `message ${msg_id} names no task to redirect`);
          if (!note) throw fail("E_BAD_REQUEST", "redirect needs a note");
          const node = minionNode(taskMinion(task));
          if (node) await this.o.fleet.send({ kind: "task.cancel", to: node, payload: { task_id: task.task_id, reason: `redirected by ${by}` } });
          const created = await this.newTask(mission_id, `redirect/${msg_id}`, task.assignee, note, task.app);
          audit = `redirect ${task.task_id} -> ${created}: ${note}`;
          break;
        }
        case "ask": {
          if (!task) throw fail("E_CONFLICT", `message ${msg_id} names no task to ask about`);
          const what = msg.refs.finding_id ? `finding ${msg.refs.finding_id}` : `task ${task.task_id}`;
          const instruction = `explain ${what}: ${note ?? ""}`.trim();
          const created = await this.newTask(mission_id, `ask/${msg_id}`, taskMinion(task) ?? task.assignee, instruction, task.app);
          audit = `ask ${created}: ${instruction}`;
          break;
        }
        case "dismiss":
          audit = `dismiss ${msg_id}${note ? `: ${note}` : ""}`;
          break;
      }
      if (key && (action === "redirect" || action === "ask" || action === "dismiss")) {
        await this.o.alerts.close(key, action === "dismiss" ? "dismissed" : action === "ask" ? "asked" : "redirected", by);
      }
      await this.say(mission_id, by, audit);
      return { ok: true as const, msg: this.list(mission_id).find((m) => m.msg_id === msg_id)! };
    });
  }

  private eventOf(msg: ChatMessage, mission_id: string): ChatEvent | undefined {
    return this.eventsOf(mission_id).find((e) => (e.kind === "mission_msg" ? (e.payload as { msg_id?: string })?.msg_id : `ev:${e.event_id}`) === msg.msg_id);
  }

  private async newTask(mission_id: string, key: string, assignee: string, instruction: string, app?: Record<string, unknown> | null): Promise<string> {
    const res = await this.o.tasks.create({
      idempotency_key: `${mission_id}/${key}`,
      title: `${mission_id}: ${instruction.slice(0, 80)}`,
      body: JSON.stringify({ mission_id, instruction, ...(app && typeof app.origin === "string" ? { app_origin: app.origin } : {}) }),
      assignee,
      mission_id,
      ...(app ? { app } : {}),
    });
    return res.task.task_id;
  }

  /** Append one mission_msg and apply it with the receipt. */
  private async say(mission_id: string, from: string, text: string, to?: string): Promise<string> {
    const msg_id = this.newMsgId();
    const payload = { mission_id, msg_id, from, ...(to ? { to } : {}), text, at: this.now().toISOString() };
    const ev: LedgerAppendEventInput = { kind: "mission_msg" as LedgerAppendEventInput["kind"], payload, sensitivity: "internal" };
    const [r] = await this.o.append([ev]);
    if (!r) throw fail("E_INTERNAL", "ledger.append returned no receipt");
    await this.apply({ seq: r.seq, event_id: r.event_id, kind: "mission_msg", ...(r.ts ? { ts: r.ts } : {}), payload });
    this.touch(mission_id);
    return msg_id;
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }
}

// --- HTTP: mounted ahead of the /mission/ routes by the wiring card (web/routes.ts is not this card's file). ---

const STATUS: Record<string, number> = { E_BAD_REQUEST: 400, E_UNAUTHENTICATED: 401, E_NOT_FOUND: 404, E_CONFLICT: 409, E_UNAVAILABLE: 503 };

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

async function body(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    throw fail("E_BAD_REQUEST", "invalid JSON body");
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) throw fail("E_BAD_REQUEST", "JSON body must be an object");
  return v as Record<string, unknown>;
}

const AGENTS_RE = /^\/mission\/api\/([^/]+)\/chat\/agents$/;
const CHAT_RE = /^\/mission\/api\/([^/]+)\/chat(?:\/([^/]+)\/([^/]+))?$/;

/** Serve the chat routes; false when the path is not a chat route. Actor human:<login> from Trellis-Login. */
const RUN_DONE: Record<string, string> = { approved: "Approved", denied: "Denied", cancelled: "Cancelled" };

/** An Apprentice run approval as an approval message of the mission chat (msg_id = request_id = run:<n>). */
export function runApprovalMessage(a: RunApproval, seq: number): ChatMessage {
  const done = RUN_DONE[a.state];
  const text = a.state === "cancelled" && a.reason ? `Cancelled: ${a.reason}` : `Waiting for your approval (Apprentice): ${a.what}`;
  return {
    msg_id: a.id,
    mission_id: a.mission_id,
    from: a.minion === "overlord" ? "overlord" : `minion:${a.minion}`,
    type: "approval",
    refs: { request_id: a.id, task_id: a.task_id },
    text,
    actions: [
      { action: "approve", label: "Approve", ...(done ? { done } : {}) },
      { action: "deny", label: "Deny", ...(done ? { done } : {}) },
    ],
    seq,
    at: a.requested_at,
  };
}

export async function handleChatHttp(chat: MissionChat, req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
  const url = new URL(req.url || "/", "http://mission.local");
  const am = req.method === "GET" ? AGENTS_RE.exec(url.pathname) : null;
  if (am) {
    json(res, 200, { agents: chat.agents(decodeURIComponent(am[1]!)) });
    return true;
  }
  const m = CHAT_RE.exec(url.pathname);
  if (!m) return false;
  try {
    const mission_id = decodeURIComponent(m[1]!);
    const login = req.headers["trellis-login"];
    const by = typeof login === "string" && login.trim() !== "" ? `human:${login.trim()}` : null;
    if (!m[2] && req.method === "GET") {
      const q: { minion?: string; after?: string } = {};
      const minion = url.searchParams.get("minion");
      const after = url.searchParams.get("after");
      if (minion) q.minion = minion;
      if (after) q.after = after;
      await chat.ensure(mission_id); // v1.2.0 M10: a mission that left memory is read from the ledger first
      json(res, 200, chat.list(mission_id, q));
      return true;
    }
    if (req.method !== "POST") throw fail("E_BAD_REQUEST", "method not allowed");
    if (!by) throw fail("E_UNAUTHENTICATED", "no owner login");
    const b = await body(req);
    if (!m[2]) {
      json(res, 201, await chat.post(mission_id, { text: b.text as string, ...(typeof b.to === "string" ? { to: b.to } : {}), ...(b.resume === true ? { resume: true } : {}) }, by));
      return true;
    }
    const note = typeof b.note === "string" ? { note: b.note } : {};
    json(res, 200, await chat.act(mission_id, decodeURIComponent(m[2]), decodeURIComponent(m[3]!), note, by));
    return true;
  } catch (err) {
    const code = err && typeof err === "object" && "code" in err && typeof err.code === "string" ? err.code : "E_INTERNAL";
    json(res, STATUS[code] ?? 500, { error: { code, message: err instanceof Error ? err.message : code, retryable: false } });
    return true;
  }
}
