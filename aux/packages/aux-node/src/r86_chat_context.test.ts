// R86 (v0.11.2): every Agent Chat turn that ends in a machine's agent carries the short, fresh note of that machine's mission work
// in front of the owner's words: the overlord's "talk to machine" (agent_turn at the minion), the minion page's own Agent Chat,
// and the overlord's own machine (agent_chat_route self path). Real runner records and prompts; no network, no remote machine.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createTaskContext, createWorkRecorder, TASK_CONTEXT_HEAD, type WorkTask } from "../../mission/src/chat/task_context.ts";
import { PLAIN_REPLY } from "../../mission/src/chat/plain_reply.ts";
import { assignPayload } from "../../fleet/src/dispatch/index.ts";
import { createAgentTurnRouter, setSelfTaskContext } from "./agent_chat_route.ts";
import { startFleet, type FleetCorePort, type FleetDelivery, type FleetHandle } from "./fleet.ts";
import { createMinionChat, minionWorkTasks, wireUiMinion } from "./wire_ui_minion.ts";

const NOW = Date.parse("2026-12-01T12:00:00Z");
const STEPS = ["Open the portal", "Fill in the booking form", "Pick a date", "Pay the deposit", "Send the receipt"];

/** A blocked wall_cap task on step 2 of 5, as the runner's records say it. */
function recorderWithBlockedTask() {
  const r = createWorkRecorder({ now: () => NOW - 12 * 60_000 });
  r.assign({ task_id: "t1", mission_id: "m1", body: { title: "Book the venue", objective: "Book a venue for the 14th", steps: STEPS } });
  r.event("task.claim", { task_id: "t1" });
  r.event("task.progress", { task_id: "t1", text: "Step 2: filling in the booking form" });
  r.event("task.blocked", { task_id: "t1", block_reason: "wall_cap", detail: "Ran out of time on step 2 of 5 (Fill in the booking form) after 10 minutes", step: 2, steps: 5 });
  return r;
}
const sourceOf = (r: ReturnType<typeof createWorkRecorder>) => createTaskContext({ tasks: () => r.tasks(), now: () => NOW });
const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms));

function checkPrompt(prompt: string | undefined, words: string): void {
  assert.ok(prompt, "a prompt reached the agent");
  assert.ok(prompt.startsWith(TASK_CONTEXT_HEAD), `starts with the note: ${prompt.slice(0, 80)}`);
  assert.ok(prompt.endsWith(words), "ends with the owner's words, unchanged");
  assert.match(prompt, /Ran out of time on step 2 of 5/);
  assert.match(prompt, /2\. Fill in the booking form +<- on this step/);
  assert.equal(prompt.split(TASK_CONTEXT_HEAD).length - 1, 1, "the note is there once");
}

test("agent_turn at the minion (the overlord's talk to machine): note in front, owner's words last", async () => {
  const handlers: Array<(d: FleetDelivery) => void> = [];
  const sent: Array<{ kind: string; payload: any }> = [];
  const port = {
    call: async (method: string, params: any) => { if (method === "fleet.send") sent.push(params); return {}; },
    subscribe: (_k: string[], cb: (d: FleetDelivery) => void) => { handlers.push(cb); return () => {}; },
  } as unknown as FleetCorePort;
  const seen: string[] = [];
  const un = wireUiMinion({
    port, agent: async () => "effi", onError: (e) => { throw e; },
    chatTurn: async (r) => { seen.push(r.prompt); return "I ran out of time on step 2."; },
    taskContext: sourceOf(recorderWithBlockedTask()),
  });
  for (const h of handlers) h({ from: "overlord", envelope: { kind: "terminal.run", payload: { request_id: "r1", command: "agent_turn", approved_by: "human:owner", agent_turn: { prompt: "Why are you blocked?", session_id: "chat-1" } } } });
  await settle();
  assert.equal(seen.length, 1);
  checkPrompt(seen[0], "Why are you blocked?");
  assert.equal(seen[0]!.split(PLAIN_REPLY).length - 1, 1, "the plain-reply rule rides once");
  const out = sent.find((s) => s.kind === "terminal.out");
  assert.ok(out, "the answer went back");
  assert.equal(out.payload.agent_turn_result.text, "I ran out of time on step 2.");
  await un();
});

test("agent_turn with no task on this machine: the prompt is the plain one, no note", async () => {
  const handlers: Array<(d: FleetDelivery) => void> = [];
  const port = { call: async () => ({}), subscribe: (_k: string[], cb: (d: FleetDelivery) => void) => { handlers.push(cb); return () => {}; } } as unknown as FleetCorePort;
  const seen: string[] = [];
  wireUiMinion({ port, agent: async () => "effi", onError: (e) => { throw e; }, chatTurn: async (r) => (seen.push(r.prompt), "ok"), taskContext: sourceOf(createWorkRecorder()) });
  for (const h of handlers) h({ from: "overlord", envelope: { kind: "terminal.run", payload: { request_id: "r2", command: "agent_turn", approved_by: "human:owner", agent_turn: { prompt: "hello", session_id: "chat-2" } } } });
  await settle();
  assert.equal(seen.length, 1);
  assert.ok(!seen[0]!.includes(TASK_CONTEXT_HEAD));
  assert.ok(seen[0]!.endsWith("hello"));
});

test("a note that cannot be built never stops the owner's turn", async () => {
  const handlers: Array<(d: FleetDelivery) => void> = [];
  const port = { call: async () => ({}), subscribe: (_k: string[], cb: (d: FleetDelivery) => void) => { handlers.push(cb); return () => {}; } } as unknown as FleetCorePort;
  const seen: string[] = [];
  wireUiMinion({ port, agent: async () => "effi", onError: (e) => { throw e; }, chatTurn: async (r) => (seen.push(r.prompt), "ok"), taskContext: async () => { throw new Error("records unreadable"); } });
  for (const h of handlers) h({ from: "overlord", envelope: { kind: "terminal.run", payload: { request_id: "r3", command: "agent_turn", approved_by: "human:owner", agent_turn: { prompt: "still there?", session_id: "chat-3" } } } });
  await settle();
  assert.equal(seen.length, 1);
  assert.ok(seen[0]!.endsWith("still there?"));
});

test("the minion page's own Agent Chat: note in front, the shown history keeps the owner's words", async () => {
  const turns: Array<{ agent: string; text: string }> = [];
  const chat = createMinionChat({
    turns: async () => ({ turn: async (agent: string, text: string) => (turns.push({ agent, text }), { text: "I ran out of time.", stop_reason: "end" }) }) as never,
    agent: async () => "effi",
    taskContext: sourceOf(recorderWithBlockedTask()),
  });
  await chat.ask("What happened on your mission?");
  assert.equal(turns.length, 1);
  checkPrompt(turns[0]!.text, "What happened on your mission?");
  assert.equal(chat.history()[0]!.text, "What happened on your mission?", "the chat shows what the owner typed, not the note");
});

test("the overlord's own machine (self path): note in front; another machine's turn is left to that machine", async () => {
  const note = await sourceOf(recorderWithBlockedTask())();
  const locals: string[] = [];
  const remotes: string[] = [];
  const route = createAgentTurnRouter({
    isSelf: (n) => n === "main",
    local: async (req) => (locals.push(req.prompt), "ok"),
    remote: async (_n, req) => (remotes.push(req.prompt), { text: "ok" }),
    context: async () => note,
  });
  await route("main", "Why are you blocked?", "chat-9");
  checkPrompt(locals[0], "Why are you blocked?");
  await route("effibit01", "Why are you blocked?", "chat-9");
  assert.deepEqual(remotes, ["Why are you blocked?"], "a minion adds its own note; the overlord sends the words as they are");
  await route("main", '{"check":1}', "work:j1");
  assert.equal(locals[1], '{"check":1}', "a watch check is not a chat turn");
});

test("self path default: the node's own source (setSelfTaskContext) is used when the router is given none", async () => {
  const note = await sourceOf(recorderWithBlockedTask())();
  setSelfTaskContext(async () => note);
  try {
    const locals: string[] = [];
    const route = createAgentTurnRouter({ isSelf: () => true, local: async (req) => (locals.push(req.prompt), "ok"), remote: async () => ({ text: "x" }) });
    await route("main", "Why are you blocked?", "chat-10");
    checkPrompt(locals[0], "Why are you blocked?");
  } finally {
    setSelfTaskContext(null);
  }
  const locals: string[] = [];
  await createAgentTurnRouter({ isSelf: () => true, local: async (req) => (locals.push(req.prompt), "ok"), remote: async () => ({ text: "x" }) })("main", "plain", "chat-11");
  assert.deepEqual(locals, ["plain"]);
});

class FakeCore implements FleetCorePort {
  sent: Array<{ kind: string; to?: string; payload: Record<string, unknown> }> = [];
  subs: Array<{ kinds: string[]; cb: (d: FleetDelivery) => void }> = [];
  async hello() { return { role: "minion" }; }
  async call<T>(method: string, params?: unknown): Promise<T> {
    if (method === "fleet.status") return {} as T;
    if (method === "fleet.send") { this.sent.push(params as never); return { msg_id: "m" } as T; }
    if (method === "ledger.read") return { events: [] } as T;
    throw new Error(`unexpected ${method}`);
  }
  subscribe(kinds: string[], cb: (d: FleetDelivery) => void) {
    const s = { kinds, cb };
    this.subs.push(s);
    return () => { this.subs = this.subs.filter((x) => x !== s); };
  }
  async ledgerAppend(events: Array<{ kind: string }>) { return events.map((_e, i) => ({ event_id: `ev-${i}`, seq: i + 1, hash: "h" })); }
  async reply() {}
  deliver(kind: string, from: string, payload: unknown) {
    for (const s of this.subs) if (s.kinds.includes(kind)) s.cb({ from, envelope: { kind, sender: from, payload } });
  }
}

test("startFleet minion: a task the runner stopped is in the note the next chat turn carries", async () => {
  const core = new FakeCore();
  const prompts: Array<{ session: string; text: string }> = [];
  const agents = {
    listAgents: async () => [{ agent: "worker" }],
    runTurn: async (req: { session_id: string; text: string }) => {
      prompts.push({ session: req.session_id, text: req.text });
      return req.session_id.startsWith("chat-") ? { stop_reason: "end", text: "It stopped." } : { stop_reason: "turn_cap", text: "" };
    },
    cancelTurn: async () => {},
  };
  const h = (await startFleet({ core: null, fleetCore: core, agents })) as FleetHandle;
  try {
    const body = JSON.stringify({ title: "Check the price", objective: "Find the price of the plan", steps: ["Open the price page", "Read the price"] });
    core.deliver("task.assign", "overlord", assignPayload({ task_id: "t77", title: "x", body, assignee: "minion:me", state: "ready", priority: 0, model: null, skills: [], mission_id: "m-7", app: null, failures: 0, block_reason: null, created_seq: 1 }, "r77", "q77"));
    await settle();
    await h.runner!.idle();
    core.deliver("terminal.run", "overlord", { request_id: "c1", command: "agent_turn", approved_by: "human:owner", agent_turn: { prompt: "Why did you stop?", session_id: "chat-77" } });
    await settle();
    const chat = prompts.find((p) => p.session === "chat-77");
    assert.ok(chat, JSON.stringify(prompts));
    assert.ok(chat.text.startsWith(TASK_CONTEXT_HEAD));
    assert.ok(chat.text.endsWith("Why did you stop?"));
    assert.match(chat.text, /Check the price/);
    assert.match(chat.text, /Find the price of the plan/);
    assert.match(chat.text, /Used all its model calls/);
    assert.match(chat.text, /1\. Open the price page +<- on this step/);
  } finally {
    await h.close();
  }
});

test("note data shape: WorkTask list from the recorder", () => {
  const t: WorkTask[] = recorderWithBlockedTask().tasks();
  assert.equal(t.length, 1);
  assert.equal(t[0]!.step, 2);
  assert.equal(t[0]!.state, "blocked");
});

test("minion page source: the page's task list and the runner's live state win; tool steps fill in when there are no progress notes", async () => {
  const rec = createWorkRecorder({ now: () => NOW });
  rec.assign({ task_id: "t1", body: { title: "Check the price", steps: ["Open it", "Read it"] } });
  const tasks = await minionWorkTasks(rec, { tasks: async () => [{ task_id: "t1", title: "ignored", state: "queued" }, { task_id: "t2", title: "Older task from the page list", state: "done", assigned_at: "2026-12-01T09:00:00Z" }] }, { state: (id) => (id === "t1" ? "running" : undefined) });
  assert.equal(tasks.find((t) => t.task_id === "t1")!.state, "running");
  assert.equal(tasks.find((t) => t.task_id === "t1")!.title, "Check the price");
  assert.ok(tasks.some((t) => t.task_id === "t2"));
  const note = await createTaskContext({ tasks: () => tasks, tools: () => ["pane_snapshot pane_1 (ok)", "pane_act click Submit (failed)"], findings: () => ["The price is 40 euro"], now: () => NOW })();
  assert.match(note, /Task 1 \(working on it now\): Check the price/);
  assert.match(note, /pane_act click Submit \(failed\)/);
  assert.match(note, /The price is 40 euro/);
  assert.match(note, /Older task from the page list/);
});
