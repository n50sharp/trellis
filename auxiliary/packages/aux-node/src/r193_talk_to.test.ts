// v1.1.1 D18 (R193, Cheng 10 Dec verbatim: "the agent chat should have overlord, the mission chats (one for each mission that not yet
// achieve or deleted), the other machine agents chat."; 10 Dec bug: "15 Talk-to entries per old run, every step line labelled Chat agent").
// On the real overlord wiring (missions.ts startMissions -> wire_ui_overlord.ts) with a fake fleet at the core ports: mission A on effibit01
// (n-eff) has 15 old runs and a 16th running. GET /mission/api/assist/talk lists Overlord, A once, the other open missions, and the other
// machines by name; an achieved, an archived and a deleted mission are absent; no entry text holds an id. GET chat/agents lists only the
// current run. Every step line of A in Agent Chat is named '<machine> · run <n>'.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { FleetTasks, TaskStore } from "../../fleet/src/queue/index.ts";
import { startMissions, type MissionsCorePort, type MissionsHandle } from "./missions.ts";

process.env["KHEIRA_STEP_PAUSE_MS"] = "0";

const MAP = "https://map.example.test";

interface Ev {
  seq: number;
  event_id: string;
  kind: string;
  ts: string;
  payload: Record<string, unknown>;
}

class FakeFleet implements MissionsCorePort {
  ledger: Ev[] = [];
  subs: Array<{ kinds: string[]; cb: (d: never) => void }> = [];
  readonly role = "overlord";
  readonly nodeId = "n-local";
  async hello() {
    return { role: this.role, node_id: this.nodeId };
  }
  async call<T>(method: string, params?: unknown): Promise<T> {
    if (method === "fleet.status") {
      return {
        node_id: this.nodeId,
        nodes: [
          { node_id: "n-eff", name: "effibit01", state: "active", scopes: ["work"], capabilities: ["web"], pane_apps: [MAP] },
          { node_id: "n-linux", name: "trellis-demo-mn", state: "active", scopes: ["work"], capabilities: ["web"], pane_apps: [MAP] },
        ],
      } as T;
    }
    if (method === "fleet.send") return { msg_id: `m-${this.ledger.length}` } as T;
    if (method === "ledger.append") return (await this.ledgerAppend((params as { events: Array<{ kind: string; payload?: unknown }> }).events)) as T;
    throw new Error(`unexpected ${method}`);
  }
  subscribe(kinds: string[], cb: (d: never) => void) {
    const s = { kinds, cb };
    this.subs.push(s);
    return () => {
      this.subs = this.subs.filter((x) => x !== s);
    };
  }
  hello_from(node: string) {
    for (const s of this.subs) if (s.kinds.includes("hello")) s.cb({ from: node, envelope: { kind: "hello", sender: node, payload: {} } } as never);
  }
  async ledgerAppend(events: Array<{ kind: string; payload?: unknown }>) {
    return events.map((e) => {
      const seq = this.ledger.length + 1;
      const ev: Ev = { seq, event_id: `ev-${seq}`, kind: e.kind, ts: new Date(Date.parse("2026-12-10T09:00:00Z") + seq * 1000).toISOString(), payload: (e.payload ?? {}) as Record<string, unknown> };
      this.ledger.push(ev);
      return { event_id: ev.event_id, seq, hash: "h" };
    });
  }
  async ledgerRead(from: number, limit: number) {
    return this.ledger.filter((e) => e.seq >= from).slice(0, limit);
  }
}

type Web = any;

const ID_RE = /\bn-(eff|linux|local)\b|\bmachine:|\btask:|\bmission:/i;

test("R193: Talk to = Overlord + one entry per open mission (15 old runs + 1 running = one) + other machines; no achieved, archived or deleted mission, no id; lines '<machine> · run <n>'", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r193-"));
  const core = new FakeFleet();
  const runTurn = async (req: unknown) => {
    const bravo = JSON.stringify(req ?? "").includes("Bravo");
    return { text: JSON.stringify({ steps: [{ instruction: bravo ? "Open the order list" : "Open the map and go to Changi", assignee: bravo ? "minion:n-linux" : "minion:n-eff", app_origin: MAP }] }) };
  };
  const h = (await startMissions({ core: null, missionsCore: core, stateDir: dir, configDir: dir, pollMs: 60_000, abilitiesTimeoutMs: 20, runTurn: runTurn as never, onError: () => {} })) as MissionsHandle;
  const web = h.web as Web;
  const queue = new FleetTasks({ store: new TaskStore(path.join(dir, "fleet.db")), append: (evs) => core.ledgerAppend(evs as never) as never });
  const server = http.createServer((req, res) => void h.http!(req, res).then((ok: boolean) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mission/api`;
  const H = { "Trellis-Login": "cheng" };
  const planned = async (id: string) => {
    for (let i = 0; i < 200; i++) {
      if (web.getPlan(id)?.mission.state === "planned") return;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`mission ${id} was never planned`);
  };
  const create = async (text: string, machine: string): Promise<string> => {
    const created = await web.createMission({ text, objective: text, fields: { machines: [machine], systems: [MAP] } }, "human:cheng");
    return created.mission.mission_id as string;
  };
  /** starts the planned mission; its task is claimed on n-eff and says one step line */
  const runOnce = async (id: string, n: number): Promise<string> => {
    await planned(id);
    await web.startMission(id, "human:cheng");
    const t = String(core.ledger.filter((e) => e.kind === "task_assigned" && e.payload.mission_id === id).at(-1)!.payload.task_id);
    await queue.record("task_claimed", { task_id: t, run_id: `r${n}`, claimed_by: "n-eff", lease_expires: "2026-12-10T23:05:00Z" });
    await queue.record("task_progress", { task_id: t, run_id: `r${n}`, text: `Step 1 of 1: Open the map (run ${n})` });
    await h.poll();
    return t;
  };
  try {
    core.hello_from("n-eff");
    core.hello_from("n-linux");
    const A = await create("Changi departures", "effibit01");
    const tasks: string[] = [];
    for (let n = 1; n <= 15; n++) {
      tasks.push(await runOnce(A, n));
      await web.stopMission(A, "human:cheng");
      await h.poll();
      assert.equal(web.getPlan(A).mission.state, "failed", `run ${n} stopped`);
      await web.rerunMission(A, "human:cheng");
    }
    const current = await runOnce(A, 16);
    tasks.push(current);
    assert.equal(new Set(tasks).size, 16, "16 runs, 16 tasks");

    // an open mission that is not running (failed) stays an entry; an archived one and a deleted one go
    const B = await create("Bravo orders", "trellis-demo-mn");
    await planned(B);
    const Arch = await create("Archived check", "effibit01");
    await planned(Arch);
    await web.archiveMission(Arch, "human:cheng");
    const Del = await create("Deleted check", "effibit01");
    await planned(Del);
    await web.deleteMission(Del, "human:cheng");
    // an achieved one: its watch job ends, the mission waits in judging, the owner confirms: done
    const Done = await create("Achieved check", "effibit01");
    const w = await web.takeWork({ mission_id: Done, node: "n-eff", machine_name: "effibit01", request: { instruction: "Monitor the load", watch: { every_minutes: 5 } } });
    await queue.record("task_claimed", { task_id: w.task_id, run_id: "rw", mission_id: Done, claimed_by: "n-eff", lease_expires: "2026-12-10T23:05:00Z" });
    await h.poll();
    await web.cancelWorkTask(w.task_id, "n-eff");
    await h.poll();
    if (web.getPlan(Done).mission.state === "judging") await (h as any).judge.confirm(Done, {}, "human:cheng");
    await h.poll();
    assert.equal(web.getPlan(Done).mission.state, "done", "the achieved mission is done");

    const body = (await (await fetch(`${base}/assist/talk?mission_id=${A}`, { headers: H })).json()) as { talk?: Array<{ kind: string; name: string; mission_id?: string; to?: string; online?: boolean }> };
    const talk = body.talk!;
    assert.ok(Array.isArray(talk), JSON.stringify(body));
    assert.deepEqual([...new Set(talk.map((t) => t.kind))].sort(), ["machine", "mission", "overlord"]);
    assert.equal(talk[0]!.kind, "overlord");
    assert.equal(talk.filter((t) => t.kind === "overlord").length, 1);
    const missionEntries = talk.filter((t) => t.kind === "mission");
    assert.equal(missionEntries.filter((t) => t.mission_id === A).length, 1, "15 old runs and 1 running: one entry");
    assert.equal(missionEntries.find((t) => t.mission_id === A)!.name, "Changi departures");
    assert.ok(missionEntries.some((t) => t.mission_id === B && t.name === "Bravo orders"));
    for (const gone of [Arch, Del, Done]) assert.ok(!missionEntries.some((t) => t.mission_id === gone), `${gone} is not an entry`);
    assert.equal(missionEntries.length, 2, JSON.stringify(missionEntries));
    const machines = talk.filter((t) => t.kind === "machine");
    assert.ok(machines.some((t) => t.name === "effibit01" && t.to === "machine:n-eff"), JSON.stringify(machines));
    assert.ok(machines.some((t) => t.name === "trellis-demo-mn"), JSON.stringify(machines));
    assert.ok(!machines.some((t) => t.to === "machine:n-local" || t.to === "machine:overlord"), "the overlord's own machine is the Overlord entry, not another machine");
    const ids = [A, B, Arch, Del, Done, ...tasks];
    for (const t of talk) {
      assert.doesNotMatch(t.name, ID_RE, `no id in "${t.name}"`);
      for (const id of ids) assert.ok(!t.name.includes(id), `"${t.name}" holds the id ${id}`);
      assert.ok(!/Chat agent|Task agent|run \d/.test(t.name), t.name);
    }

    // the task agents of the mission: the current run's only
    const agents = (await (await fetch(`${base}/${A}/chat/agents`, { headers: H })).json()) as { agents: Array<{ task_id: string }> };
    assert.deepEqual(agents.agents.map((a) => a.task_id), [current]);

    // every step line of A in Agent Chat: '<machine> · run <n>'
    const chat = (await (await fetch(`${base}/assist?screen=operate&mission_id=${A}`, { headers: H })).json()) as { messages: Array<{ role: string; text: string; mission_line?: boolean; agentName?: string }> };
    const lines = chat.messages.filter((m) => m.mission_line && m.role === "agent");
    assert.ok(lines.length >= 16, JSON.stringify(chat.messages.map((m) => m.text)));
    for (const l of lines) assert.match(String(l.agentName), /^\S.* · run \d+$/, JSON.stringify(l));
    const named = (n: number) => lines.find((l) => l.text.includes(`(run ${n})`))?.agentName;
    assert.equal(named(1), "effibit01 · run 1");
    assert.equal(named(15), "effibit01 · run 15");
    assert.equal(named(16), "effibit01 · run 16");
    // the main machine's own runner (Ryzen's n-local) is named by this computer's name
    assert.equal(web.missionLineNames(A).machine("minion:n-local"), os.hostname());
  } finally {
    server.close();
    await h.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
