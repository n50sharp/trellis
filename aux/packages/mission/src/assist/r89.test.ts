// R89: overlord Agent Chat Talk-to additive fields (overlord machine/agent, machine agent_name/machine_name, chat/agents agent_name/machine_name).
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { createAssist } from "./assist.ts";
import { handleAssist } from "./api.ts";
import { Alerts, memoryNotifications } from "../chat/alerts.ts";
import { MissionChat, type ChatTask } from "../chat/api.ts";

test("R89: GET /assist/talk includes overlord machine/agent and additive machine_name/agent_name on targets and offline", async () => {
  const assist = createAssist({
    machineName: () => "ryzen",
    agentName: () => "",
    machines: () => [
      { node: "n_eff", name: "effibit01", online: true },
      { node: "n_mn", name: "mn", online: false, agent_name: "Scout" },
    ],
  });
  const srv = http.createServer(async (req, res) => {
    const ok = await handleAssist(req, res, { assist, owner: () => "human:owner" });
    if (!ok) { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  try {
    const port = (srv.address() as AddressInfo).port;
    const res = await fetch(`http://127.0.0.1:${port}/mission/api/assist/talk?mission_id=m1`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      overlord?: { machine_name: string; agent_name?: string };
      targets: Array<{ to: string; kind: string; machine_name?: string; agent_name?: string }>;
      offline: Array<{ to: string; kind: string; machine_name?: string; agent_name?: string }>;
    };
    assert.deepEqual(body.overlord, { machine_name: "ryzen" });
    const mission = body.targets.find((t) => t.kind === "mission");
    assert.equal(mission?.machine_name, "ryzen");
    const eff = body.targets.find((t) => t.to === "machine:n_eff");
    assert.equal(eff?.machine_name, "effibit01");
    assert.equal(eff?.agent_name, undefined);
    const mn = body.offline.find((t) => t.to === "machine:n_mn");
    assert.equal(mn?.machine_name, "mn");
    assert.equal(mn?.agent_name, "Scout");
  } finally {
    srv.close();
  }
});

test("R89: GET /assist/talk includes overlord agent_name when configured", async () => {
  const assist = createAssist({
    machineName: () => "ryzen",
    agentName: () => "Trellis",
    machines: () => [],
  });
  assert.deepEqual(assist.overlordInfo?.(), { machine_name: "ryzen", agent_name: "Trellis" });
});

test("R89: MissionChat.agents adds agent_name and machine_name without renaming existing fields", () => {
  const tasks: Record<string, ChatTask> = {
    t1: { task_id: "t1", mission_id: "m1", assignee: "minion:n_eff", state: "running", agent_name: "Checker" },
    t2: { task_id: "t2", mission_id: "m1", assignee: "minion:self1", state: "running" },
  };
  const chat = new MissionChat({
    append: async () => [],
    fleet: { send: async () => ({}) },
    tasks: {
      get: (id) => tasks[id] ?? null,
      list: (mid) => Object.values(tasks).filter((t) => t.mission_id === mid),
      create: async () => ({ task: { task_id: "x" } }),
    },
    approvals: { decide: async () => ({}) },
    alerts: new Alerts({ notifications: memoryNotifications() }),
    selfNode: () => "self1",
    selfName: () => "ryzen",
    machineName: (node) => (node === "n_eff" ? "effibit01" : undefined),
  });
  const agents = chat.agents("m1");
  assert.equal(agents.length, 2);
  const a1 = agents.find((a) => a.task_id === "t1")!;
  assert.equal(a1.name, "n_eff");
  assert.equal(a1.agent_name, "Checker");
  assert.equal(a1.machine_name, "effibit01");
  const a2 = agents.find((a) => a.task_id === "t2")!;
  assert.equal(a2.name, "main machine");
  assert.equal(a2.machine_name, "ryzen");
  assert.equal(a2.agent_name, undefined);
});
