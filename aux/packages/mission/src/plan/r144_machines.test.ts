// R144 (7 Dec, v1.0.11 live): the machines the owner picks never reached the store (the web create/update parse dropped `machines`), and a
// machine named in the text only counted by its full registry name ("trellis-m-effibit01"), so "Run it on effibit01" did not; the repair turn
// then moved every step to Ryzen. The machines here are shaped like Ryzen's fleet.status (registry name trellis-m-<host>, the overlord row's
// host:<Windows host name> capability); the HTTP routes, the real Missions store, the planner loop and the machine rules are the real ones.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LedgerAppendEventInput, LedgerAppendReceipt } from "@trellis/aux-sdk";
import { Missions } from "../store/api.ts";
import { MissionStore } from "../store/store.ts";
import { mountMissionRoutes, MissionWebError, type MissionRecord as WebMission, type MissionWebService } from "../web/index.ts";
import { missionPlan, onlineMinions, type MissionRecord } from "./parse.ts";
import { machineNames, namedOnlineMinions, pinnedMinions, planMission, planningPrompt } from "./turn.ts";

const GEV = "https://gev.test";
// Ryzen's fleet.status: the overlord's own row carries its Windows host name as host:<name> (aux-node plan_self.ts)
const status = () => ({
  nodes: [
    { node_id: "n-local", role: "overlord", state: "active", scopes: ["work"], capabilities: ["main-machine", "pane", "host:NGOM-RYZEN5800X"], pane_apps: [] },
    { node_id: "n_zdccf6cc", role: "minion", name: "trellis-m-effibit01", host: "trellis-m-effibit01", state: "active", scopes: ["work"], capabilities: ["web", "desktop"], pane_apps: [GEV] },
  ],
  health: [],
});

// ---- the web parse keeps the machines ------------------------------------------------------------------------------------------

const servers: http.Server[] = [];
afterEach(async () => {
  while (servers.length) await new Promise<void>((r) => servers.pop()!.close(() => r()));
});

async function world() {
  const dir = mkdtempSync(join(tmpdir(), "r144-machines-"));
  let i = 0;
  let seqNo = 0;
  let t = Date.parse("2026-12-07T01:30:00Z");
  const api = new Missions({
    store: new MissionStore(join(dir, "mission.db")),
    append: async (input: LedgerAppendEventInput[]): Promise<LedgerAppendReceipt[]> =>
      input.map(() => {
        const seq = ++seqNo;
        return { seq, event_id: `ev-${seq}`, hash: `h${seq}`, ts: new Date((t += 1000)).toISOString() };
      }),
    newId: () => `m-${String(++i).padStart(4, "0")}`,
    now: () => new Date((t += 1000)),
  });
  const svc: MissionWebService = {
    listMissions: () => api.list().missions as unknown as WebMission[],
    createMission: (input, actor) => api.create({ text: input.text, fields: input.fields as never, by: actor }) as unknown as Promise<{ mission: WebMission }>,
    getPlan: (id) => ({ mission: api.get({ mission_id: id }).mission as unknown as WebMission, plan: null }),
    editPlan: () => ({ revision: 1 }),
    startMission: () => ({ mission_id: "", state: "running", task_ids: [] }),
    updateMission: async (id, input, actor) => {
      try {
        return (await api.update({ mission_id: id, ...input, by: actor } as never)) as unknown as { mission: WebMission };
      } catch (err) {
        throw new MissionWebError(String((err as { code?: string }).code ?? "E_BAD_REQUEST"), (err as Error).message);
      }
    },
  };
  const server = http.createServer();
  mountMissionRoutes(server, { service: svc });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return { base, api, done: () => (api.store.close(), rmSync(dir, { recursive: true, force: true })) };
}

const send = (base: string, path: string, method: string, body: unknown) =>
  fetch(`${base}${path}`, { method, headers: { "content-type": "application/json", "Trellis-Login": "cheng" }, body: JSON.stringify(body) });

test("R144: POST and PATCH /mission/api/missions keep the machines the owner picked (an emptied list unpins)", async () => {
  const w = await world();
  try {
    const res = await send(w.base, "/mission/api/missions", "POST", { text: "Track a departure from Changi", fields: { objective: "Track a departure from Changi", systems: [GEV], machines: ["effibit01"] } });
    assert.ok(res.ok, String(res.status));
    const created = ((await res.json()) as { mission: { mission_id: string; machines?: string[] } }).mission;
    assert.deepEqual(created.machines, ["effibit01"], "the create answer shows the pin");
    assert.deepEqual(w.api.get({ mission_id: created.mission_id }).mission.machines, ["effibit01"], "the store keeps it (was [] on Ryzen)");

    const p1 = await send(w.base, `/mission/api/missions/${created.mission_id}`, "PATCH", { fields: { machines: ["NGOM-RYZEN5800X", " effibit01 "] } });
    assert.equal(p1.status, 200);
    assert.deepEqual(w.api.get({ mission_id: created.mission_id }).mission.machines, ["NGOM-RYZEN5800X", "effibit01"]);

    const p2 = await send(w.base, `/mission/api/missions/${created.mission_id}`, "PATCH", { fields: { machines: [] } });
    assert.equal(p2.status, 200);
    assert.deepEqual(w.api.get({ mission_id: created.mission_id }).mission.machines ?? [], []);

    const bad = await send(w.base, `/mission/api/missions/${created.mission_id}`, "PATCH", { fields: { machines: "effibit01" } });
    assert.equal(bad.status, 400);
  } finally {
    w.done();
  }
});

// ---- a machine answers to its short name and its Windows host name ---------------------------------------------------------------

const ctxWith = (m: Partial<MissionRecord>) =>
  missionPlan(
    { missions: { get: () => ({ mission: { mission_id: "m-1", objective: "x", success_criteria: [], apps: [GEV], constraints: [], state: "draft", plan_revision: 0, ...m }, tasks: [] }) } as never, fleetStatus: async () => status() },
    { mission_id: "m-1" },
  );

test("R144: a machine answers to its full name, its short name (no trellis-m-), its Windows host name and its id, any case", async () => {
  const [ryzen, eff] = onlineMinions(status());
  assert.deepEqual(machineNames(eff!).sort(), ["effibit01", "n_zdccf6cc", "trellis-m-effibit01"]);
  assert.deepEqual(machineNames(ryzen!).sort(), ["n-local", "ngom-ryzen5800x"]);
  for (const want of ["effibit01", "EFFIBIT01", "trellis-m-effibit01", "n_zdccf6cc"]) {
    assert.deepEqual(pinnedMinions(await ctxWith({ machines: [want] })).map((n) => n.node_id), ["n_zdccf6cc"], want);
  }
  assert.deepEqual(pinnedMinions(await ctxWith({ machines: ["NGOM-RYZEN5800X"] })).map((n) => n.node_id), ["n-local"]);
  assert.deepEqual(pinnedMinions(await ctxWith({ machines: ["effibit02"] })), []);
  // the name in the text: "Run it on effibit01" names trellis-m-effibit01; a word that only contains it does not
  assert.deepEqual(namedOnlineMinions(await ctxWith({ objective: "Track a departure", sub_objectives: ["Run it on effibit01, in the attached app."] })).map((n) => n.node_id), ["n_zdccf6cc"]);
  assert.deepEqual(namedOnlineMinions(await ctxWith({ objective: "Run it on xeffibit01x" })), []);
  // the planner is told the short name too
  assert.match(planningPrompt(await ctxWith({})), /minion:n_zdccf6cc name=trellis-m-effibit01 capabilities=\[web, desktop\] pane_apps=\[https:\/\/gev\.test\] also called effibit01/);
});

// ---- the pin holds through the repair turn ------------------------------------------------------------------------------------------

function harness(m: Partial<MissionRecord>) {
  const recorded: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const mission = { mission_id: "m-1", objective: "Find any aircraft leaving the airport and track it for 10 minutes", success_criteria: ["tracking started"], apps: [GEV], constraints: [], state: "draft", plan_revision: 0, ...m };
  const api = {
    get: () => ({ mission, tasks: [] }),
    transition: async () => ({}),
    record: async (kind: string, payload: Record<string, unknown>) => void recorded.push({ kind, payload }),
    say: async () => {},
  };
  return { recorded, api };
}
const reply = (...assignees: string[]) => JSON.stringify({ steps: assignees.map((a, i) => ({ instruction: `Step ${i + 1} on the app`, assignee: a, app_origin: GEV })) });

test("R144: pinned by its short name, a repair turn that moves every step to Ryzen is moved back to effibit01", async () => {
  for (const m of [{ machines: ["effibit01"] }, { sub_objectives: ["Run it on effibit01."] }]) {
    const h = harness(m);
    // the first answer is refused (a step with no app), the repair puts everything on the overlord (Ryzen), as on 7 Dec 02:11
    const bad = JSON.stringify({ steps: [{ instruction: "Step 1 on the app", assignee: "minion:n_zdccf6cc" }] });
    const replies = [bad, reply("minion:n-local", "minion:n-local", "capability:web")];
    const prompts: string[] = [];
    const out = await planMission({ missions: h.api as never, fleetStatus: async () => status(), log: () => {}, runTurn: async (r) => (prompts.push(r.prompt), { text: replies.shift()! }) }, "m-1");
    assert.equal(out.state, "planned", JSON.stringify(m));
    assert.equal(prompts.length, 2);
    const steps = h.recorded.find((r) => r.kind === "mission_planned")!.payload.steps as Array<{ assignee: string }>;
    assert.deepEqual(steps.map((s) => s.assignee), ["minion:n_zdccf6cc", "minion:n_zdccf6cc", "minion:n_zdccf6cc"], JSON.stringify(m));
    if (m.machines) assert.match(prompts[1]!, /The owner picked this machine for the whole mission: minion:n_zdccf6cc \(trellis-m-effibit01\)/, "the repair prompt repeats the pin");
    assert.match(prompts[1]!, /keep every step on the machine it had/);
  }
});
