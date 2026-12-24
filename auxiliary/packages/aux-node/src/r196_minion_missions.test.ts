// v1.1.1 D20 (R196): the wired minion page (wireMinionPages, real routes) has one chat per mission this machine got work for. The
// task.assign and the runner's lines reach machineWork the way fleet.ts feeds it on both paths (a minion's intake + workNoteSender,
// and the main machine's own selfRunner, which calls the same machineWork.assign / event), then: GET minion/missions, GET assist/talk
// in D18's shape, GET assist?mission_id= with only that mission's lines and approvals, and a reply there steers that mission's task.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import type { FleetDelivery } from "./fleet.ts";
import type { MissionsCorePort } from "./missions.ts";

class FakeCore implements MissionsCorePort {
  role = "minion";
  async hello() {
    return { role: this.role };
  }
  async call<T>(method: string, _params?: unknown): Promise<T> {
    return (method === "fleet.status" ? { state: "connected", overlord: "ov-1" } : method === "ledger.read" ? { events: [] } : {}) as T;
  }
  subscribe(_kinds: string[], _cb: (d: FleetDelivery) => void) {
    return () => {};
  }
  async ledgerAppend(events: Array<{ kind: string }>) {
    return events.map((_e, i) => ({ event_id: `ev-${i}`, seq: i + 1, hash: "h" }));
  }
  async ledgerRead() {
    return [];
  }
  async reply() {}
}

test("R196: two missions on one minion -> two mission chats on its page, each with only its own lines and approvals; a reply steers the right task", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r196-wmp-"));
  const { wireMinionPages } = await import("./wire_ui_minion.ts");
  const { workNoteSender } = await import("./fleet.ts");
  const { machineWork } = await import("../../mission/src/chat/task_context.ts");
  const { setLocalSteer } = await import("../../mission/src/chat/minion_agents.ts");
  const { runApprovals } = await import("../../mission/src/trust/run_approvals.ts");
  const configDir = path.join(dir, "config");
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, "aux.toml"), "[minion_pages]\nport = 0\n");
  const steered: unknown[] = [];
  setLocalSteer(async (p) => void steered.push(p));
  const w = await wireMinionPages({
    port: new FakeCore(),
    runner: null,
    turns: async () => ({ turn: async () => ({ stop_reason: "end", text: "ok" }), listAgents: async () => ["worker"] }),
    stateDir: path.join(dir, "state"),
    configDir,
    onError: (e: unknown) => {
      throw e;
    },
  } as never);
  assert.ok(w);
  const base = `http://127.0.0.1:${w.handle.port}/mission/api`;
  const get = async (p: string) => {
    const res = await fetch(`${base}${p}`);
    assert.equal(res.status, 200, await res.clone().text());
    return (await res.json()) as any;
  };
  try {
    // mission A arrives the minion way (intake records the assign; the runner's lines go through workNoteSender)
    const sent: string[] = [];
    const sender = workNoteSender({ send: async (kind: string) => void sent.push(kind) });
    machineWork.assign({ task_id: "ta", mission_id: "m-a", body: JSON.stringify({ mission_id: "m-a", mission_name: "Find flights", instruction: "Open the map", steps: ["Open the map"] }) });
    await sender.send("task.claim", { task_id: "ta" });
    await sender.send("task.progress", { task_id: "ta", text: "Step 1 of 1: Open the map" });
    // mission B the main machine's own way (fleet.ts selfSend / selfSender call machineWork directly)
    machineWork.assign({ task_id: "tb", mission_id: "m-b", body: JSON.stringify({ mission_id: "m-b", mission_name: "Order paper", instruction: "Open the order list" }) });
    machineWork.event("task.claim", { task_id: "tb" });
    machineWork.event("task.progress", { task_id: "tb", text: "Step 1 of 1: Open the order list" });
    const runA = runApprovals.request({ mission_id: "m-a", task_id: "ta", minion: "here", what: "click Search" });
    const runB = runApprovals.request({ mission_id: "m-b", task_id: "tb", minion: "here", what: "type the amount" });

    const missions = (await get("/minion/missions")).missions as any[];
    assert.deepEqual(missions.map((m) => m.name).sort(), ["Find flights", "Order paper"]);
    const talk = (await get("/assist/talk")).talk as any[];
    assert.deepEqual(talk.map((e) => e.kind), ["overlord", "mission", "mission"]);

    const a = (await get("/assist?screen=operate&mission_id=m-a")).messages as any[];
    const b = (await get("/assist?screen=operate&mission_id=m-b")).messages as any[];
    assert.match(a.map((m) => m.text).join("\n"), /The overlord sent a task: Open the map[\s\S]*Step 1 of 1: Open the map/);
    assert.doesNotMatch(a.map((m) => m.text).join("\n"), /order list/);
    assert.match(b.map((m) => m.text).join("\n"), /Step 1 of 1: Open the order list/);
    assert.doesNotMatch(b.map((m) => m.text).join("\n"), /map/);
    assert.deepEqual(a.filter((m) => m.approval).map((m) => m.approval.request_id), [runA.approval.id]);
    assert.deepEqual(b.filter((m) => m.approval).map((m) => m.approval.request_id), [runB.approval.id]);
    const own = (await get("/assist?screen=operate")).messages as any[];
    assert.deepEqual(own.filter((m) => m.approval || m.mission_line), [], "R194: this machine's own chat shows neither mission's lines nor approvals");

    // a new step line shows on the next poll
    await sender.send("task.progress", { task_id: "ta", text: "Step 1 of 1 confirmed" });
    assert.equal(((await get("/assist?screen=operate&mission_id=m-a")).messages as any[]).filter((m) => !m.approval).at(-1).text, "Step 1 of 1 confirmed");

    // a reply in mission A's chat steers A's task through this machine's runner steer
    const res = await fetch(`${base}/assist`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ screen: "operate", mission_id: "m-a", text: "search for Changi" }) });
    assert.equal(res.status, 200, await res.clone().text());
    assert.deepEqual(steered, [{ task_id: "ta", text: "search for Changi", by: "human:owner" }]);
  } finally {
    setLocalSteer(null);
    for (const r of runApprovals.pending()) runApprovals.cancelTask(r.task_id);
    await w.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("R203-B: a task built through real fanout (missionStart) without hand-written mission_name lists 'Mission Run 3' on minion Talk to", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r203b-wmp-"));
  const { wireMinionPages } = await import("./wire_ui_minion.ts");
  const { machineWork } = await import("../../mission/src/chat/task_context.ts");
  const { missionStart } = await import("../../mission/src/plan/fanout.ts");
  const configDir = path.join(dir, "config");
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, "aux.toml"), "[minion_pages]\nport = 0\n");
  const w = await wireMinionPages({
    port: new FakeCore(),
    runner: null,
    turns: async () => ({ turn: async () => ({ stop_reason: "end", text: "ok" }), listAgents: async () => ["worker"] }),
    stateDir: path.join(dir, "state"),
    configDir,
    onError: (e: unknown) => {
      throw e;
    },
  } as never);
  assert.ok(w);
  const base = `http://127.0.0.1:${w.handle.port}/mission/api`;
  const get = async (p: string) => {
    const res = await fetch(`${base}${p}`);
    assert.equal(res.status, 200, await res.clone().text());
    return (await res.json()) as any;
  };
  try {
    const dispatched: Array<{ body?: string; mission_id?: string }> = [];
    await missionStart(
      {
        missions: {
          get: () => ({
            mission: { mission_id: "m-run3", state: "planned", name: "Mission Run 3", objective: null, plan_revision: 1, apps: [] },
            tasks: [{ step_no: 1, instruction: "Check the status", assignee: "minion:n1", criterion_refs: [] }],
          }),
          record: async () => {},
          transition: async () => {},
        },
        tasks: {
          create: async (t: { body?: string; mission_id?: string }) => {
            dispatched.push(t);
            return { task: { task_id: "t-r203b" }, created: true };
          },
        },
        fleetStatus: async () => ({ nodes: [] }),
      } as never,
      { mission_id: "m-run3" },
    );
    assert.equal(dispatched.length, 1);
    machineWork.assign({ task_id: "t-r203b", mission_id: "m-run3", body: dispatched[0]!.body! });

    const missions = (await get("/minion/missions")).missions as any[];
    assert.ok(missions.some((m) => m.mission_id === "m-run3" && m.name === "Mission Run 3"), `expected Mission Run 3 in ${JSON.stringify(missions)}`);
    const talk = (await get("/assist/talk")).talk as any[];
    assert.ok(talk.some((e) => e.mission_id === "m-run3" && e.name === "Mission Run 3"), `expected Mission Run 3 in ${JSON.stringify(talk)}`);
  } finally {
    await w.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** R205-C: a core whose ledger really keeps and filters events. */
class LedgerCore extends FakeCore {
  rows: Array<{ seq: number; kind: string; ts: string; session_id?: string; payload: Record<string, unknown> }> = [];
  override async call<T>(method: string, params?: unknown): Promise<T> {
    const p = (params ?? {}) as { events?: Array<{ kind: string; session_id?: string; payload: Record<string, unknown> }>; from_seq?: number; limit?: number; filter?: { kinds?: string[]; session_id?: string } };
    if (method === "ledger.append") {
      return (p.events ?? []).map((e) => {
        const seq = this.rows.length + 1;
        this.rows.push({ ...e, seq, ts: new Date().toISOString() });
        return { event_id: `ev-${seq}`, seq, hash: "h" };
      }) as T;
    }
    if (method === "ledger.read") {
      const events = this.rows.filter((r) => r.seq >= (p.from_seq ?? 0) && (!p.filter?.kinds || p.filter.kinds.includes(r.kind)) && (!p.filter?.session_id || r.session_id === p.filter.session_id));
      return { events: events.slice(0, p.limit ?? events.length) } as T;
    }
    return super.call<T>(method, params);
  }
}

test("R205-C: the wired mission chat is read from the core's ledger: the owner's words and the approve line survive a page server restart", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r205c-wmp-"));
  const { wireMinionPages } = await import("./wire_ui_minion.ts");
  const { createAgentControl } = await import("./agent_control.ts");
  const { machineWork } = await import("../../mission/src/chat/task_context.ts");
  const { setLocalSteer } = await import("../../mission/src/chat/minion_agents.ts");
  const { runApprovals } = await import("../../mission/src/trust/run_approvals.ts");
  const configDir = path.join(dir, "config");
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, "aux.toml"), "[minion_pages]\nport = 0\n");
  const steered: unknown[] = [];
  setLocalSteer(async (p) => void steered.push(p));
  const core = new LedgerCore();
  const wire = async () => {
    const w = await wireMinionPages({
      port: core,
      runner: null,
      turns: async () => ({ turn: async () => ({ stop_reason: "end", text: "ok" }), listAgents: async () => ["worker"] }),
      control: createAgentControl(),
      stateDir: path.join(dir, "state"),
      configDir,
      onError: (e: unknown) => {
        throw e;
      },
    } as never);
    assert.ok(w);
    return w;
  };
  let w = await wire();
  const url = () => `http://127.0.0.1:${w.handle.port}/mission/api/assist`;
  const post = async (text: string) => {
    const res = await fetch(url(), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ screen: "operate", mission_id: "m-r205c", text }) });
    assert.equal(res.status, 200, await res.clone().text());
    return (await res.json()) as { say: string };
  };
  const shown = async () => ((await (await fetch(`${url()}?screen=operate&mission_id=m-r205c`)).json()) as { messages: Array<{ role: string; text: string }> }).messages;
  const check = async (when: string) => {
    const msgs = await shown();
    const dump = `${when}: ${JSON.stringify(msgs.map((m) => [m.role, m.text]))}`;
    assert.equal(msgs.filter((m) => m.role === "owner" && m.text === "search for Changi").length, 1, dump);
    assert.equal(msgs.filter((m) => String(m.text).startsWith('You said "approve". Approved: ')).length, 1, dump);
  };
  try {
    machineWork.assign({ task_id: "t-r205c", mission_id: "m-r205c", body: JSON.stringify({ mission_id: "m-r205c", mission_name: "Find gates", instruction: "Open the map" }) });
    machineWork.event("task.claim", { task_id: "t-r205c" });
    await post("search for Changi");
    assert.deepEqual(steered, [{ task_id: "t-r205c", text: "search for Changi", by: "human:owner" }]);
    const { approval } = runApprovals.request({ mission_id: "m-r205c", task_id: "t-r205c", minion: "here", what: "click Search" });
    assert.match((await post("approve")).say, /^Approved: /);
    assert.equal(runApprovals.get(approval.id)?.state, "approved");
    await check("before the restart");
    await w.close();
    w = await wire();
    await check("after the restart");
  } finally {
    setLocalSteer(null);
    for (const r of runApprovals.pending()) runApprovals.cancelTask(r.task_id);
    await w.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
