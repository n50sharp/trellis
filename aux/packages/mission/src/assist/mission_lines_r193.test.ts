// v1.1.1 D18 (R193, Cheng 10 Dec verbatim: "the agent chat should have overlord, the mission chats (one for each mission that not yet
// achieve or deleted), the other machine agents chat."; 10 Dec bug: "15 Talk-to entries per old run, every step line labelled Chat agent").
// GET /mission/api/assist/talk answers `talk`: Overlord, one entry per open mission (named by the mission), one per other machine (named
// by the machine); no ids in a name. missionLinesOf names each step line '<machine> · run <n>'. MissionChat.agents lists the current run only.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import { createAssist, isOpenMission, type TalkEntry } from "./assist.ts";
import { handleAssist } from "./api.ts";
import { missionLinesOf, type MissionFeedLine } from "./mission_lines.ts";
import { Alerts, memoryNotifications } from "../chat/alerts.ts";
import { MissionChat, type ChatTask } from "../chat/api.ts";

const ID_RE = /\bn_[a-z0-9]{8,}\b|\bn-[a-z]+\b|\bm-\d+\b|\bt-\d+\b|machine:|task:/i;

async function talkOf(assist: ReturnType<typeof createAssist>): Promise<{ talk?: TalkEntry[] }> {
  const srv = http.createServer(async (req, res) => {
    const ok = await handleAssist(req, res, { assist, owner: () => "human:owner" });
    if (!ok) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  try {
    const res = await fetch(`http://127.0.0.1:${(srv.address() as AddressInfo).port}/mission/api/assist/talk?mission_id=m-1`);
    assert.equal(res.status, 200);
    return (await res.json()) as { talk?: TalkEntry[] };
  } finally {
    srv.close();
  }
}

test("R193: an open mission is one not achieved and not deleted or archived; failed, blocked, draft ones stay", () => {
  assert.equal(isOpenMission({ state: "running" }), true);
  assert.equal(isOpenMission({ state: "blocked" }), true);
  assert.equal(isOpenMission({ state: "failed" }), true, "a failed mission is not achieved: the owner may run it again");
  assert.equal(isOpenMission({ state: "draft" }), true);
  assert.equal(isOpenMission({ state: "done" }), false, "achieved");
  assert.equal(isOpenMission({ state: "failed", archived: true }), false, "archived (deleted from the list)");
});

test("R193: GET assist/talk `talk` = Overlord + one per open mission + one per OTHER machine, three kinds, no id in any name", async () => {
  const assist = createAssist({
    machineName: () => "ryzen",
    agentName: () => "Kheira",
    machines: () => [
      { node: "n-local", name: "ryzen", online: true },
      { node: "n_zdccf6cctgfx3lto5fz4dih5q", name: "effibit01", online: true },
      { node: "n-linux", name: "trellis-demo-mn", online: false },
      { node: "n_abcdefgh12345678", online: true },
    ],
    isOwnMachine: (node) => node === "n-local" || node === "overlord",
    openMissions: () => [
      { mission_id: "m-1", name: "Changi departures", state: "running" },
      { mission_id: "m-2", name: "Bravo orders", state: "failed" },
      // a mission with no plain name is never shown by its id
      { mission_id: "m-3", name: "m-3", state: "draft" },
    ],
  });
  const body = await talkOf(assist);
  const talk = body.talk!;
  assert.ok(Array.isArray(talk), JSON.stringify(body));
  assert.deepEqual(new Set(talk.map((t) => t.kind)), new Set(["overlord", "mission", "machine"]));
  assert.deepEqual(talk.map((t) => [t.kind, t.name]), [
    ["overlord", "Overlord"],
    ["mission", "Changi departures"],
    ["mission", "Bravo orders"],
    ["mission", "Unnamed mission"],
    ["machine", "effibit01"],
    ["machine", "trellis-demo-mn"],
    ["machine", "Machine (unnamed)"],
  ]);
  for (const t of talk) assert.doesNotMatch(t.name, ID_RE, `no id in "${t.name}"`);
  // routing stays in fields the panel never shows
  assert.equal(talk[1]!.mission_id, "m-1");
  assert.equal(talk[4]!.to, "machine:n_zdccf6cctgfx3lto5fz4dih5q");
  assert.equal(talk[4]!.online, true);
  assert.equal(talk[5]!.online, false);
});

test("R193: a node with no open-missions source (a minion) answers no `talk` list (its page keeps its own picker until D20)", async () => {
  const assist = createAssist({ machineName: () => "effibit01", agentName: () => "", machines: () => [] });
  const body = await talkOf(assist);
  assert.equal(body.talk, undefined);
});

test("R193: every agent step line of a mission is named '<machine> · run <n>' from its sender and its task's run", () => {
  const runs: Record<string, number> = { "t-old": 15, "t-now": 16, "t-self": 16 };
  const names = {
    machine: (from: string) => (from === "minion:n_zdccf6cctgfx3lto5fz4dih5q" ? "effibit01" : from === "minion:n-local" || from === "overlord" ? "ryzen" : undefined),
    run: (task_id?: string) => (task_id ? runs[task_id] : 16),
  };
  const feed: MissionFeedLine[] = [
    { msg_id: "e1", from: "overlord", type: "progress", text: "Plan of run 15 approved", at: "2026-12-10T09:00:00Z", refs: {} },
    { msg_id: "e2", from: "minion:n_zdccf6cctgfx3lto5fz4dih5q", type: "progress", text: "Step 1 of 3: Open the map", at: "2026-12-10T09:00:01Z", refs: { task_id: "t-old" } },
    { msg_id: "e3", from: "human:cheng", type: "text", text: "try again", at: "2026-12-10T09:00:02Z", refs: {} },
    { msg_id: "e4", from: "minion:n_zdccf6cctgfx3lto5fz4dih5q", type: "progress", text: "Step 1 of 3: Open the map", at: "2026-12-10T10:00:01Z", refs: { task_id: "t-now" } },
    // the main machine's own runner (Ryzen's n-local)
    { msg_id: "e5", from: "minion:n-local", type: "progress", text: "Step 2 of 3 · clicked Live -> ok", at: "2026-12-10T10:00:02Z", refs: { task_id: "t-self" } },
  ];
  const { lines } = missionLinesOf(feed, [], Date.parse("2026-12-10T10:00:03Z"), names);
  const agentLines = lines.filter((l) => l.role === "agent");
  assert.equal(agentLines.length, 4);
  for (const l of agentLines) assert.match(String(l.agentName), /^\S.* · run \d+$/, JSON.stringify(l));
  assert.deepEqual(agentLines.map((l) => l.agentName), ["ryzen · run 15", "effibit01 · run 15", "effibit01 · run 16", "ryzen · run 16"]);
  assert.ok(!lines.some((l) => l.agentName === "Chat agent"));
  // the owner's own line stays the owner's
  assert.equal(lines.find((l) => l.msg_id === "agent:e3")?.role, "owner");
  assert.equal(lines.find((l) => l.msg_id === "agent:e3")?.agentName, undefined);
});

test("R193: MissionChat.agents lists only the current run's tasks (15 old runs and 1 running give one agent)", () => {
  const tasks: ChatTask[] = Array.from({ length: 16 }, (_, i) => ({
    task_id: `t-${i + 1}`,
    mission_id: "m-1",
    assignee: "minion:n_zdccf6cctgfx3lto5fz4dih5q",
    state: i === 15 ? "running" : "failed",
    instruction: "Open the map",
  })) as never;
  const chat = new MissionChat({
    append: async () => [],
    fleet: { send: async () => ({}) },
    tasks: { get: (id) => tasks.find((t) => t.task_id === id) ?? null, list: () => tasks, create: async () => ({ task: { task_id: "x" } }) },
    approvals: { decide: async () => ({}) },
    alerts: new Alerts({ notifications: memoryNotifications() }),
    selfNode: () => "n-local",
    selfName: () => "ryzen",
    machineName: (node) => (node === "n_zdccf6cctgfx3lto5fz4dih5q" ? "effibit01" : undefined),
    currentRun: (_mission_id, task_id) => task_id === "t-16",
  });
  const agents = chat.agents("m-1");
  assert.deepEqual(agents.map((a) => a.task_id), ["t-16"]);
  assert.equal(agents[0]!.machine_name, "effibit01");
});
