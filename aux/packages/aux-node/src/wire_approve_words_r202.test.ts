// R202 (Cheng 11 Dec, docs/e2e-effibit01/2026-12-11/r202-approve-by-words.md section 5): "approve" / "yes" typed or said while one approval
// waits presses that card, through the REAL wirings: the overlord's Agent Chat, the minion page's own chat and its mission chats.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createChatApprovals } from "../../mission/src/assist/approvals.ts";
import { machineWork } from "../../mission/src/chat/task_context.ts";
import { setLocalSteer } from "../../mission/src/chat/minion_agents.ts";
import { runApprovals } from "../../mission/src/trust/run_approvals.ts";
import { createAgentControl } from "./agent_control.ts";
import type { FleetDelivery } from "./fleet.ts";
import { createMinionChat, wireMinionPages } from "./wire_ui_minion.ts";
import { wireUiOverlord } from "./wire_ui_overlord.ts";

class Core {
  role: string;
  constructor(role = "overlord") {
    this.role = role;
  }
  async hello() {
    return { role: this.role };
  }
  async call<T>(method: string, _params?: unknown): Promise<T> {
    if (method === "core.hello") return { node_id: "ov.example.test" } as T;
    if (method === "fleet.status") return { node_id: "ov.example.test", state: "connected", overlord: "ov-1", nodes: [], health: [] } as T;
    if (method === "ledger.read") return { events: [] } as T;
    return {} as T;
  }
  subscribe(_kinds: string[], _cb: (d: FleetDelivery) => void) {
    return () => {};
  }
  async ledgerAppend(events: Array<{ kind: string }>) {
    return events.map((_e, i) => ({ event_id: `e${i}`, seq: i + 1, hash: "h" }));
  }
  async ledgerRead() {
    return [];
  }
  async ledgerReadImported() {
    return [];
  }
  async reply() {}
}

const onePlan = (mission_id: string) => ({ mission_id, revision: 1, steps: [{ step_no: 1, instruction: "open Live Flights", assignee: "overlord" }] });

test("R202 overlord wiring: 'approved' in m1's chat presses m1's plan card once, no agent turn", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r202-ov-"));
  const port = new Core();
  const approvals = createChatApprovals({ runApprovals: null, decide: async () => undefined });
  let turns = 0;
  const ui = wireUiOverlord({
    port: port as never, append: async () => [], router: {}, ledger: port as never, fleetStatus: () => port.call("fleet.status", {}),
    config: {}, onError: (e: unknown) => { throw e; }, configDir: dir, stateDir: dir, approvals,
    runTurn: async () => { turns++; return { text: "Live Flights clicked" }; },
  } as never);
  const plans: string[] = [];
  approvals.setPlanHandler(async (p) => void plans.push(`${p.mission_id}:${p.decision}`));
  approvals.postPlan(onePlan("m1"));
  const server = http.createServer((req, res) => void ui.http(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api/assist`, {
      method: "POST", headers: { "content-type": "application/json", "Trellis-Login": "cheng" }, body: JSON.stringify({ screen: "operate", mission_id: "m1", text: "approved" }),
    });
    const body = (await res.json()) as { say?: string };
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(approvals.messages().find((m) => m.approval.request_id === "plan:m1:r1")?.approval.state, "approved", `the card still waits; the chat said: ${body.say}`);
    assert.deepEqual(plans, ["m1:approve"]);
    assert.equal(turns, 0, "an agent turn ran");
    assert.match(body.say ?? "", /^Approved: /);
  } finally {
    server.closeAllConnections();
    server.close();
    await ui();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function ownChat() {
  const decided: string[] = [];
  const approvals = createChatApprovals({ runApprovals: null, decide: async (id, d) => void decided.push(`${id}:${d}`) });
  const prompts: string[] = [];
  const chat = createMinionChat({
    turns: async () => ({ turn: async (_agent: string, prompt: string) => { prompts.push(prompt); return { stop_reason: "end", text: "the agent answered" }; } }) as never,
    agent: async () => "worker",
    approvals,
  });
  return { chat, approvals, decided, prompts };
}

test("R202 minion page, own chat: 'yes' presses the one waiting pane approval, no agent turn, both lines in the history", async () => {
  const { chat, approvals, decided, prompts } = ownChat();
  approvals.notice({ request_id: "ap-pane", state: "pending", pane_id: "p1", step: 1, kind: "click", label: "Send", summary: "click Send", wait_ms: 900_000, deadline: Date.now() + 900_000 });
  const said = await chat.ask("yes");
  assert.deepEqual(decided, ["ap-pane:approve"], `the card still waits; the chat said: ${said}`);
  assert.deepEqual(prompts, [], "an agent turn ran");
  assert.match(said, /^Approved: /);
  const lines = chat.history().filter((m) => !m.approval);
  assert.deepEqual(lines.map((m) => [m.role, m.text]), [["owner", "yes"], ["agent", said]]);
});

test("R202 / R194 minion page, own chat: a mission's plan card is not decided here; 'yes' goes to the agent", async () => {
  const { chat, approvals, prompts } = ownChat();
  const plans: string[] = [];
  approvals.setPlanHandler(async (p) => void plans.push(p.decision));
  approvals.postPlan(onePlan("m1"));
  await chat.ask("yes");
  assert.deepEqual(plans, []);
  assert.equal(approvals.messages()[0]?.approval.state, "pending");
  assert.equal(prompts.length, 1);
});

test("R202 minion page, mission chat: 'approve' presses that mission's run approval and steers nothing; another mission's chat does not", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r202-mn-"));
  const configDir = path.join(dir, "config");
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, "aux.toml"), "[minion_pages]\nport = 0\n");
  const steered: unknown[] = [];
  setLocalSteer(async (p) => void steered.push(p));
  let turns = 0;
  const w = await wireMinionPages({
    port: new Core("minion"),
    runner: null,
    turns: async () => ({ turn: async () => { turns++; return { stop_reason: "end", text: "ok" }; }, listAgents: async () => ["worker"] }),
    control: createAgentControl(),
    stateDir: path.join(dir, "state"),
    configDir,
    onError: (e: unknown) => { throw e; },
  } as never);
  assert.ok(w);
  const url = `http://127.0.0.1:${w.handle.port}/mission/api/assist`;
  const post = async (mission_id: string, text: string) => {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ screen: "operate", mission_id, text }) });
    return { status: res.status, body: (await res.json()) as { say?: string } };
  };
  try {
    machineWork.assign({ task_id: "t1", mission_id: "m1", body: JSON.stringify({ mission_id: "m1", mission_name: "Find flights", instruction: "Open the map" }) });
    machineWork.event("task.claim", { task_id: "t1" });
    const { approval } = runApprovals.request({ mission_id: "m1", task_id: "t1", minion: "here", what: "click Search" });

    // R194: mission m2's chat never answers m1's ask (the ordinary steer way: m2 has no task here, so a 409 is fine)
    const other = await post("m2", "approve");
    assert.ok(other.status === 200 || other.status === 409, JSON.stringify(other.body));
    assert.equal(runApprovals.get(approval.id)?.state, "pending");

    const mine = await post("m1", "approve");
    assert.equal(mine.status, 200, JSON.stringify(mine.body));
    assert.equal(runApprovals.get(approval.id)?.state, "approved", `the ask still waits; the chat said: ${mine.body.say}`);
    assert.match(mine.body.say ?? "", /^Approved: /);
    assert.deepEqual(steered, [], "the words were steered to the runner");
    assert.equal(turns, 0, "an agent turn ran");
    const shown = (await (await fetch(`${url}?screen=operate&mission_id=m1`)).json()) as { messages: Array<{ text: string }> };
    assert.ok(shown.messages.some((m) => m.text.includes("Approved: ")), JSON.stringify(shown.messages));
  } finally {
    setLocalSteer(null);
    for (const r of runApprovals.pending()) runApprovals.cancelTask(r.task_id);
    await w.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
