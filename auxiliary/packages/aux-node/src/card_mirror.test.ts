// Card asks in the mission's overlord chat (card t_9ae0d5fa). A mission card on a minion asks the owner (Apprentice card ask,
// needs_info); the ask becomes a chat approval on the minion, rides the minion_approval forward (fleet.ts terminal.out) to the
// overlord, shows only in that mission's chat (assist/api.ts approvalsForChat), and a decision there goes back as task.steer.
// End to end: an overlord startFleet and a minion startFleet joined by a fake link, a REAL mission runner on the minion
// (patterns: fleet.test.ts fake core, mission runner/card_loop.test.ts harness).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { onTask } from "../../fleet/src/minion/index.ts";
import { approvalsForChat } from "../../mission/src/assist/api.ts";
import { createChatApprovals, type ChatApproval, type ChatApprovals, type ChatApprovalMessage } from "../../mission/src/assist/approvals.ts";
import { CardBook } from "../../mission/src/card/accept.ts";
import { createMissionRunner, type MissionRunner } from "../../mission/src/runner/index.ts";
import type { MissionAgentPort, MissionTurnOutcome, MissionTurnRequest, TaskSteer } from "../../mission/src/runner/types.ts";
import { ledgerFirstSender, startFleet, workNoteSender, type FleetCorePort, type FleetDelivery, type FleetHandle } from "./fleet.ts";

const dirs: string[] = [];
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "card-mirror-"));
  dirs.push(d);
  return d;
};
test.after(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

const nap = (ms: number): Promise<void> => new Promise((res) => void setTimeout(res, ms));
async function until(what: string, ok: () => boolean, tries = 300): Promise<void> {
  for (let i = 0; i < tries; i++) {
    if (ok()) return;
    await nap(10);
  }
  assert.fail(`never happened: ${what}`);
}

type Sent = { kind: string; to?: string; payload: Record<string, unknown> };
/** What crosses the fake link: the forwarded approvals (minion -> overlord) and the owner's answers (overlord -> minion). */
const LINK = new Set(["terminal.out", "task.steer"]);

class LinkCore implements FleetCorePort {
  sent: Sent[] = [];
  events: Array<{ kind: string; payload?: unknown }> = [];
  subs: Array<{ kinds: string[]; cb: (d: FleetDelivery) => void }> = [];
  peer: LinkCore | null = null;
  failSend = false;
  readonly role: string;
  readonly nodeId: string;
  status: unknown;
  constructor(role: string, nodeId: string, status: unknown = {}) {
    this.role = role;
    this.nodeId = nodeId;
    this.status = status;
  }
  async hello() {
    return { role: this.role, node_id: this.nodeId };
  }
  async call<T>(method: string, params?: unknown): Promise<T> {
    if (method === "fleet.status") return this.status as T;
    if (method === "ledger.read") return { events: [] } as T;
    if (method === "fleet.send") {
      if (this.failSend) throw new Error("fleet.send: the link is down");
      const m = params as Sent;
      this.sent.push(m);
      const peer = this.peer;
      if (peer && LINK.has(m.kind) && (m.to === undefined || m.to === peer.nodeId)) setImmediate(() => peer.deliver(m.kind, this.nodeId, m.payload));
      return { msg_id: `msg-${this.sent.length}` } as T;
    }
    throw new Error(`unexpected ${method}`);
  }
  subscribe(kinds: string[], cb: (d: FleetDelivery) => void) {
    const s = { kinds, cb };
    this.subs.push(s);
    return () => void (this.subs = this.subs.filter((x) => x !== s));
  }
  async ledgerAppend(events: Array<{ kind: string; payload?: unknown }>) {
    this.events.push(...events);
    return events.map((_, i) => ({ event_id: `ev-${this.events.length}-${i}`, seq: this.events.length, hash: "h" }));
  }
  async reply() {}
  deliver(kind: string, from: string, payload: unknown) {
    for (const s of [...this.subs]) if (s.kinds.includes(kind)) s.cb({ from, envelope: { kind, sender: from, payload } });
  }
}

const EFF = "n_eff";
const online = () => ({ node_id: "n-local", nodes: [{ node_id: EFF, name: "effibit01", state: "active" }], health: [{ node_id: EFF, state: "healthy" }] });
const offline = () => ({ node_id: "n-local", nodes: [{ node_id: EFF, name: "effibit01", state: "active" }], health: [{ node_id: EFF, state: "offline" }] });

const origin = "http://127.0.0.1:42003";
const app = { app_id: "app-1", source: "web", origin, name: "OSIRIS" };
const card = (task: string) => ({
  card_version: 1,
  card_id: "mis-1/c1",
  mission_id: "mis-1",
  mission_name: "MBS to Sentosa route",
  card_no: 1,
  cards: 2,
  title: "Route Marina Bay Sands to Sentosa in OSIRIS",
  objective: `Find the driving route from Marina Bay Sands to Sentosa (${task}).`,
  apps: [{ ...app, where: "attached_tab", owner_tab_rules: true }],
  constraints: [],
  limits: { wall_s: 420, idle_s: 150, soft_requests: 30 },
  information: { inputs: {}, from_cards: {}, skills_hint: [], learned: [], owner_notes: [] },
  gates: [{ id: "G1", says: "A route to Sentosa is shown", check: "page", expect: ["Sentosa", "18 min"], required: true }],
  returns: { route_minutes: "number" },
  watch: null,
  mode: "supervisor",
  plan_approved: true,
});
const bodyOf = (task: string): string => JSON.stringify({ mission_id: "mis-1", app_origin: origin, instruction: "route it", card: card(task), mode: "advisor" });
const ROUTE = ['page "OSIRIS"', 'heading "Marina Bay Sands to Sentosa"', 'text "18 min"'];
const said = (report: Record<string, unknown>): MissionTurnOutcome => ({ stop_reason: "end", text: `Done.\n\`\`\`card-report\n${JSON.stringify(report)}\n\`\`\`` });
const DONE = { card_id: "mis-1/c1", status: "done", summary: "18 minutes.", result: { route_minutes: 18 }, gates: [{ id: "G1", met: "yes", evidence: "seen" }] };
const ASKS = { card_id: "mis-1/c1", status: "needs_info", question: { ask: "Which Sentosa?", choices: ["Sentosa Island", "Sentosa Cove"] } };
type Agent = (req: MissionTurnRequest) => Promise<MissionTurnOutcome>;
const plainAgents = (name: string) => ({ listAgents: async () => [{ agent: name }], runTurn: async () => ({ stop_reason: "end", text: "plain" }), cancelTurn: async () => {} });

function missionRunner(sender: { send(kind: string, payload: Record<string, unknown>): Promise<unknown> }, agent: Agent, turns: MissionTurnRequest[]): MissionRunner {
  const port: MissionAgentPort = { runTurn: async (req) => (turns.push(req), agent(req)) };
  return createMissionRunner({
    stepPauseMs: 0,
    node: "effibit01",
    host: { open: async () => ({ pane_id: "pane-1" }), close: async () => undefined, closeMission: async () => [] },
    agent: port,
    allowOrigin: () => true,
    storeBlob: async () => `sha256:${"a".repeat(64)}`, // the overlord queue takes only a real-shaped ref
    sender,
    steps: { look: async () => ROUTE },
    pauseWaitMs: 5000,
  });
}

const pendingOf = (a: ChatApprovals, kind: string): ChatApproval[] => a.messages().map((m) => m.approval).filter((x) => x.state === "pending" && x.kind === kind);
const approvalOf = (a: ChatApprovals, id: string): ChatApproval | undefined => a.messages().find((m) => m.approval.request_id === id)?.approval;
const ids = (list: ChatApprovalMessage[]): string[] => list.map((m) => m.approval.request_id).sort();
const CHOICES = ["approve", "change", "skip", "deny"];

/** An overlord and a minion (n_eff) joined by a fake link; the minion runs mission cards on a real mission runner. */
async function link(o: { agent?: Agent } = {}) {
  const ocore = new LinkCore("overlord", "n-local", online());
  const mcore = new LinkCore("minion", EFF);
  ocore.peer = mcore;
  mcore.peer = ocore;
  const errors: unknown[] = [];
  const onError = (e: unknown): void => void errors.push(e);
  const oa = createChatApprovals({ runApprovals: null, decide: async () => undefined });
  const ma = createChatApprovals({ runApprovals: null, decide: async () => undefined });
  const turns: MissionTurnRequest[] = [];
  // the sender missions.ts gives the mission runner on a minion
  const mr = missionRunner(workNoteSender(ledgerFirstSender(mcore, onError)), o.agent ?? (async () => said(DONE)), turns);
  const oh = (await startFleet({ core: null, fleetCore: ocore, stateDir: tmp(), configDir: tmp(), tickMs: 3_600_000, cardBook: new CardBook(), chatApprovals: oa, onError })) as FleetHandle;
  const mh = (await startFleet({ core: null, fleetCore: mcore, stateDir: tmp(), configDir: tmp(), tickMs: 3_600_000, agents: plainAgents("m1"), missionRunner: mr, chatApprovals: ma, onError })) as FleetHandle;
  const unhook = mr.install(mh.runner!);
  // missions.ts startMinion: a task.steer from the overlord goes to the mission runner
  let steersIn = 0;
  const unsteer = mcore.subscribe(["task.steer"], (d) => {
    steersIn++;
    void mr.steer(d.envelope.payload as TaskSteer).catch(onError);
  });
  const tasks: string[] = [];
  const of = (kind: string, task_id: string) => mcore.sent.find((s) => s.kind === kind && s.payload["task_id"] === task_id)?.payload;
  const isEnded = (task_id: string): boolean => !!(of("task.result", task_id) || of("task.blocked", task_id));
  return {
    ocore,
    mcore,
    oa,
    ma,
    mr,
    turns,
    errors,
    steersIn: () => steersIn,
    cardTurns: () => turns.filter((t) => !t.text.includes("The owner is talking to you")),
    of,
    assign(task_id: string): void {
      tasks.push(task_id);
      mcore.deliver("task.assign", "n-local", { task_id, run_id: `run-${task_id}`, mission_id: "mis-1", app_id: "app-1", app, body: bodyOf(task_id) });
    },
    /** The pending ask of this kind in the overlord's chat (askPaused listens from just after its line is sent). */
    async asked(kind: string): Promise<ChatApproval> {
      await until(`the ${kind} ask in the overlord's chat`, () => pendingOf(oa, kind).length > 0);
      await nap(50);
      return pendingOf(oa, kind)[0]!;
    },
    async ended(task_id: string): Promise<void> {
      await until(`the end of ${task_id}`, () => isEnded(task_id));
      await mh.runner!.idle();
    },
    async close(): Promise<void> {
      for (const t of tasks) if (!isEnded(t)) await mr.steer({ task_id: t, text: "Stop", by: "test" }).catch(() => undefined);
      for (let i = 0; i < 300 && tasks.some((t) => !isEnded(t)); i++) await nap(10);
      unsteer();
      unhook();
      await mh.close();
      await oh.close();
    },
  };
}

test("card mirror: an Apprentice card ask on the minion shows once in the overlord's chat, only in that mission's chat, with Approve / Change / Skip / Stop", async () => {
  const L = await link();
  try {
    L.assign("t-cm1");
    const a = await L.asked("card");
    assert.equal(pendingOf(L.oa, "card").length, 1, "exactly one pending card approval");
    assert.ok(a.request_id.startsWith("run:card:"), a.request_id);
    assert.equal(a.mission_id, "mis-1");
    assert.deepEqual(a.choices, CHOICES);
    assert.equal(a.node, EFF, "decided on the overlord, answered on that minion");
    assert.match(a.summary, /Route Marina Bay Sands to Sentosa in OSIRIS/);
    assert.doesNotMatch(a.summary, /Reply Retry/);
    const scope = { approvals: L.oa };
    assert.deepEqual(ids(approvalsForChat(scope, "mis-1")), [a.request_id], "the mission's chat shows it once");
    assert.deepEqual(ids(approvalsForChat(scope, undefined)), [], "never in the General / machine chat");
    assert.deepEqual(ids(approvalsForChat(scope, "mis-other")), [], "never in another mission's chat");
    assert.equal(L.cardTurns().length, 0, "the card waits for the owner");
    // the minion page's own copy: Stop there ends the card and closes the overlord's copy
    assert.equal(pendingOf(L.ma, "card").length, 1, "the minion's chat has it too");
    await L.ma.decide(a.request_id, "deny", "human:cheng");
    await L.ended("t-cm1");
    assert.equal(L.of("task.blocked", "t-cm1")?.["block_reason"], "owner_stopped");
    assert.equal(L.cardTurns().length, 0);
    await until("the overlord's copy closed", () => approvalOf(L.oa, a.request_id)?.state !== "pending");
    await nap(50);
    assert.equal(approvalOf(L.oa, a.request_id)?.state, "denied");
  } finally {
    await L.close();
  }
});

test("card mirror: Approve on the overlord steers the minion runner and the card's agent turn starts; nothing ran before the click", async () => {
  const L = await link();
  try {
    L.assign("t-cm2");
    const a = await L.asked("card");
    await nap(100);
    assert.equal(L.turns.length, 0, "no agent turn before the click");
    const r = await L.oa.decide(a.request_id, "approve", "human:cheng");
    assert.equal(r.state, "approved");
    const steers = L.ocore.sent.filter((m) => m.kind === "task.steer");
    assert.equal(steers.length, 1, JSON.stringify(L.ocore.sent));
    assert.equal(steers[0]!.to, EFF);
    assert.deepEqual(steers[0]!.payload, { task_id: "t-cm2", text: "Approve", by: "human:cheng" });
    await L.ended("t-cm2");
    assert.equal(L.cardTurns().length, 1, "the card's turn ran");
    assert.equal(L.of("task.result", "t-cm2")?.["outcome"], "review");
    await nap(50);
    assert.equal(approvalOf(L.oa, a.request_id)?.state, "approved", "the minion's later close does not change the decided copy");
  } finally {
    await L.close();
  }
});

test("card mirror: Change with words on the overlord puts the owner's words into the card's turn; 'skip tolls' neither skips nor stops it", async () => {
  const L = await link();
  try {
    L.assign("t-cm3");
    const a = await L.asked("card");
    const r = await L.oa.decide(a.request_id, "change", "human:cheng", "skip tolls");
    assert.equal(r.state, "changed");
    assert.equal(approvalOf(L.oa, a.request_id)?.edited_text, "skip tolls");
    await L.ended("t-cm3");
    assert.equal(L.cardTurns().length, 1);
    assert.match(L.cardTurns()[0]!.text, /skip tolls/);
    assert.equal(L.of("task.blocked", "t-cm3"), undefined, "not stopped");
    const res = L.of("task.result", "t-cm3");
    assert.equal(res?.["outcome"], "review");
    assert.notEqual((res?.["report"] as { status?: string } | undefined)?.status, "stopped", "not skipped");
  } finally {
    await L.close();
  }
});

test("card mirror: a needs_info ask is mirrored; Change 'bus stop' reaches the agent's next turn and the mission is not stopped", async () => {
  const L = await link({ agent: async (req) => (req.text.includes("Which Sentosa?") ? said(DONE) : said(ASKS)) });
  try {
    L.assign("t-cm4");
    const first = await L.asked("card");
    await L.oa.decide(first.request_id, "approve", "human:cheng");
    const q = await L.asked("card_info");
    assert.notEqual(q.request_id, first.request_id);
    assert.ok(q.request_id.startsWith("run:card:"), q.request_id);
    assert.equal(q.mission_id, "mis-1");
    assert.deepEqual(q.choices, CHOICES);
    assert.match(q.summary, /Which Sentosa\?/);
    assert.doesNotMatch(q.summary, /Reply Retry/);
    assert.equal(L.cardTurns().length, 1);
    await L.oa.decide(q.request_id, "change", "human:cheng", "bus stop");
    await L.ended("t-cm4");
    const turns = L.cardTurns();
    assert.equal(turns.length, 2);
    assert.match(turns[1]!.text, /bus stop/);
    assert.equal(L.of("task.blocked", "t-cm4"), undefined, "the mission is not stopped");
    assert.equal(L.of("task.result", "t-cm4")?.["outcome"], "review");
  } finally {
    await L.close();
  }
});

test("card mirror: link down (minion offline, then fleet.send failing): decide rejects, the ask stays pending, nothing runs; later it can still be approved", async () => {
  const L = await link();
  try {
    L.assign("t-cm5");
    const a = await L.asked("card");
    L.ocore.status = offline();
    await assert.rejects(L.oa.decide(a.request_id, "approve", "human:cheng"));
    assert.equal(approvalOf(L.oa, a.request_id)?.state, "pending", "offline: still pending");
    assert.ok(!L.ocore.sent.some((m) => m.kind === "task.steer"), "offline: no task.steer sent");
    L.ocore.status = online();
    L.ocore.failSend = true;
    await assert.rejects(L.oa.decide(a.request_id, "approve", "human:cheng"));
    assert.equal(approvalOf(L.oa, a.request_id)?.state, "pending", "send failed: still pending");
    await nap(100);
    assert.equal(L.steersIn(), 0, "no task.steer reached the minion");
    assert.equal(L.turns.length, 0, "no agent turn ran");
    assert.equal(L.of("task.result", "t-cm5") ?? L.of("task.blocked", "t-cm5"), undefined);
    L.ocore.failSend = false;
    assert.equal((await L.oa.decide(a.request_id, "approve", "human:cheng")).state, "approved");
    await L.ended("t-cm5");
    assert.equal(L.cardTurns().length, 1);
  } finally {
    await L.close();
  }
});

test("card mirror: self path (the overlord's own minion n-local): the ask shows in the overlord's chat and Approve reaches missionRunner.steer, no fleet.send", async () => {
  const ocore = new LinkCore("overlord", "n-local", { node_id: "n-local", nodes: [], health: [] });
  const errors: unknown[] = [];
  const oa = createChatApprovals({ runApprovals: null, decide: async () => undefined });
  const turns: MissionTurnRequest[] = [];
  let selfOut: { send(kind: string, payload: Record<string, unknown>): Promise<unknown> } | null = null;
  const mr = missionRunner({ send: async (k, p) => (selfOut ? selfOut.send(k, p) : { msg_id: "self" }) }, async () => said(DONE), turns);
  // as missions.ts: keep the inner sender fleet.ts gives the self runner (selfSender) for the runner's progress
  const wrap = mr.sender.bind(mr);
  const selfSent: string[] = [];
  mr.sender = (inner) => {
    selfOut = { send: (k, p) => (selfSent.push(`${k} ${JSON.stringify(p).slice(0, 300)}`), inner.send(k as never, p)) };
    return wrap(selfOut as never);
  };
  const steers: TaskSteer[] = [];
  const steer = mr.steer.bind(mr);
  mr.steer = (p) => (steers.push(p), steer(p));
  const unhook = mr.install({ onTask });
  const h = (await startFleet({ core: null, fleetCore: ocore, stateDir: tmp(), configDir: tmp(), tickMs: 3_600_000, cardBook: new CardBook(), agents: plainAgents("overlord"), paneController: {}, missionRunner: mr, chatApprovals: oa, onError: (e) => void errors.push(e) })) as FleetHandle;
  let task_id = "";
  const stateOf = async () => ((await h.handlers["fleet.tasks.get"]!({ task_id })) as { task: { state: string } }).task.state;
  try {
    const created = (await h.handlers["fleet.tasks.create"]!({ idempotency_key: "cm-self", title: "Route", body: bodyOf("t-self"), mission_id: "mis-1", assignee: "minion:n-local", app: { origin } })) as { task: { task_id: string } };
    task_id = created.task.task_id;
    await h.tick();
    await until("the self card ask in the overlord's chat", () => pendingOf(oa, "card").length > 0);
    await nap(50);
    const a = pendingOf(oa, "card")[0]!;
    assert.equal(a.node, undefined, "this machine's own ask names no node");
    assert.equal(a.mission_id, "mis-1");
    assert.deepEqual(a.choices, CHOICES);
    assert.deepEqual(ids(approvalsForChat({ approvals: oa }, undefined)), []);
    assert.equal(turns.length, 0);
    assert.equal((await oa.decide(a.request_id, "approve", "human:cheng")).state, "approved");
    assert.deepEqual(steers, [{ task_id, text: "Approve", by: "human:cheng" }]);
    assert.ok(!ocore.sent.some((m) => m.kind === "task.steer"), "no fleet.send for the main machine");
    await until("the card's turn", () => turns.length > 0);
    for (let i = 0; i < 300 && (await stateOf()) !== "review"; i++) await nap(10);
    assert.equal(await stateOf(), "review", JSON.stringify({ errors: errors.map((e) => String((e as Error)?.stack ?? e).slice(0, 400)), turns: turns.length, turnText: turns.map((t) => t.text.slice(0, 160)), selfSent: selfSent.slice(-8), ledger: ocore.events.slice(-6).map((e) => `${e.kind} ${JSON.stringify(e.payload).slice(0, 200)}`) }, null, 1));
  } finally {
    if (task_id && (await stateOf()) !== "review") await mr.steer({ task_id, text: "Stop", by: "test" }).catch(() => undefined);
    await nap(50);
    unhook();
    await h.close();
  }
});

test("card mirror: answered another way (words steered straight to the minion runner): once the card moves on, the overlord's copy is no longer pending", async () => {
  const L = await link();
  try {
    L.assign("t-cm7");
    const a = await L.asked("card");
    await L.mr.steer({ task_id: "t-cm7", text: "Approve", by: "owner" });
    await L.ended("t-cm7");
    assert.equal(L.cardTurns().length, 1);
    await until("the overlord's copy closed", () => approvalOf(L.oa, a.request_id)?.state !== "pending");
    assert.equal(approvalOf(L.oa, a.request_id)?.state, "cancelled");
    assert.notEqual(approvalOf(L.ma, a.request_id)?.state, "pending", "the minion's copy closed too");
    assert.equal(L.ocore.sent.filter((m) => m.kind === "task.steer").length, 0, "the overlord sent nothing");
  } finally {
    await L.close();
  }
});
