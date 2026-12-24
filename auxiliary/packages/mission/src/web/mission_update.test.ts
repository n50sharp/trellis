// PATCH /mission/api/missions/<id> saves a draft or planned mission's setup edits, through the real
// routes, the real Missions store and the real projection (the service only forwards, as aux-node does).
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import type { LedgerAppendEventInput, LedgerAppendReceipt } from "@trellis/aux-sdk";
import { Missions } from "../store/api.ts";
import { MissionStore } from "../store/store.ts";
import { mountMissionRoutes, MissionWebError, type MissionRecord, type MissionWebService } from "./index.ts";

const servers: http.Server[] = [];
afterEach(async () => {
  while (servers.length) await new Promise<void>((r) => servers.pop()!.close(() => r()));
});

async function world() {
  const dir = mkdtempSync(join(tmpdir(), "mission-update-http-"));
  const events: Array<{ seq: number; kind: string; payload: unknown }> = [];
  let i = 0;
  let t = Date.parse("2026-11-29T10:00:00Z");
  const api = new Missions({
    store: new MissionStore(join(dir, "fleet.db")),
    append: async (input: LedgerAppendEventInput[]): Promise<LedgerAppendReceipt[]> =>
      input.map((e) => {
        const seq = events.length + 1;
        const ts = new Date((t += 1000)).toISOString();
        events.push({ seq, kind: e.kind, payload: structuredClone(e.payload) });
        return { seq, event_id: `ev-${seq}`, hash: `h${seq}`, ts };
      }),
    newId: () => `m-${String(++i).padStart(4, "0")}`,
    now: () => new Date((t += 1000)),
  });
  const svc: MissionWebService = {
    listMissions: () => api.list().missions as unknown as MissionRecord[],
    createMission: (input, actor) => api.create({ text: input.text, fields: input.fields as never, by: actor }) as unknown as Promise<{ mission: MissionRecord }>,
    getPlan: (id) => {
      try {
        return { mission: api.get({ mission_id: id }).mission as unknown as MissionRecord, plan: null };
      } catch {
        return null;
      }
    },
    editPlan: () => ({ revision: 1 }),
    startMission: () => ({ mission_id: "", state: "running", task_ids: [] }),
    updateMission: async (id, input, actor) => {
      try {
        return (await api.update({ mission_id: id, ...input, by: actor } as never)) as unknown as { mission: MissionRecord };
      } catch (err) {
        throw new MissionWebError(String((err as { code?: string }).code ?? "E_BAD_REQUEST"), (err as Error).message);
      }
    },
  };
  const server = http.createServer();
  mountMissionRoutes(server, { service: svc });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  servers.push(server);
  return { base: `http://127.0.0.1:${(server.address() as { port: number }).port}`, api, events, done: () => (api.store.close(), rmSync(dir, { recursive: true, force: true })) };
}

const patch = (base: string, id: string, body: unknown) =>
  fetch(`${base}/mission/api/missions/${id}`, { method: "PATCH", headers: { "content-type": "application/json", "Trellis-Login": "cheng" }, body: JSON.stringify(body) });

test("PATCH saves every setup field of a draft; GET returns it for the setup page", async () => {
  const w = await world();
  try {
    const { mission } = await w.api.create({ text: "watch", fields: { objective: "old", systems: ["https://a.example.test"] } });
    const res = await patch(w.base, mission.mission_id, {
      name: "Harbour",
      fields: {
        objective: "new objective", success_criteria: ["done when quiet"], sub_objectives: ["one", "two"], roles: [{ name: "owner", does: "decides" }],
        systems: ["https://b.example.test"], constraints: ["read only"], interests: ["ships"], scope: "pier", time_window: { from: "2026-12-01", to: "2026-12-03", tz: "UTC" },
      },
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { mission: MissionRecord };
    assert.equal(body.mission.name, "Harbour");
    assert.equal(body.mission.objective, "new objective");
    assert.deepEqual(body.mission.apps, ["https://b.example.test"], "systems replace the apps");
    assert.deepEqual((body.mission as { sub_objectives?: string[] }).sub_objectives, ["one", "two"]);
    const ev = w.events.at(-1)!;
    assert.equal(ev.kind, "mission_updated");
    assert.equal((ev.payload as { by: string }).by, "human:cheng");

    const got = (await (await fetch(`${w.base}/mission/api/missions/${mission.mission_id}`)).json()) as { mission: MissionRecord };
    assert.equal(got.mission.objective, "new objective");
    assert.equal((await fetch(`${w.base}/mission/api/missions/m-9999`)).status, 404);
  } finally {
    w.done();
  }
});

test("PATCH on a planned mission sends it back to draft; a running mission is refused with 409 and nothing is appended", async () => {
  const w = await world();
  try {
    const { mission } = await w.api.create({ text: "t", fields: { objective: "t", systems: ["https://a.example.test"] } });
    const id = mission.mission_id;
    await w.api.record("mission_planned", { mission_id: id, revision: 1, steps: [{ step_no: 1, instruction: "go", assignee: "capability:web", app_origin: "https://a.example.test" }] });
    await w.api.transition({ mission_id: id, to: "planned" });
    const r1 = await patch(w.base, id, { fields: { objective: "changed" } });
    assert.equal(r1.status, 200);
    assert.equal(((await r1.json()) as { mission: MissionRecord }).mission.state, "draft");

    await w.api.transition({ mission_id: id, to: "planned" });
    await w.api.transition({ mission_id: id, to: "running" });
    const n = w.events.length;
    const r2 = await patch(w.base, id, { fields: { objective: "too late" } });
    assert.equal(r2.status, 409);
    assert.match(((await r2.json()) as { error?: { message?: string }; message?: string }).error?.message ?? "", /cannot edit a running mission/);
    assert.equal(w.events.length, n);
  } finally {
    w.done();
  }
});

test("PATCH rejects an empty body, a wrong type, a too-long name, and PUT", async () => {
  const w = await world();
  try {
    const { mission } = await w.api.create({ text: "t" });
    assert.equal((await patch(w.base, mission.mission_id, {})).status, 400);
    assert.equal((await patch(w.base, mission.mission_id, { fields: { success_criteria: "no" } })).status, 400);
    assert.equal((await patch(w.base, mission.mission_id, { name: "x".repeat(81) })).status, 400);
    assert.equal((await fetch(`${w.base}/mission/api/missions/${mission.mission_id}`, { method: "PUT", body: "{}" })).status, 405);
  } finally {
    w.done();
  }
});

test("PATCH saves plan_style (in fields and top level) and refuses an unknown one without appending", async () => {
  const w = await world();
  try {
    const { mission } = await w.api.create({ text: "t" });
    const id = mission.mission_id;
    const style = () => (w.api.get({ mission_id: id }).mission as { plan_style?: string }).plan_style;
    assert.equal((await patch(w.base, id, { fields: { plan_style: "cards" } })).status, 200);
    assert.equal(style(), "cards");

    assert.equal((await patch(w.base, id, { plan_style: "steps" })).status, 200);
    const ev = w.events.at(-1)!;
    assert.equal(ev.kind, "mission_updated");
    assert.equal((ev.payload as { plan_style?: string }).plan_style, "steps");
    assert.notEqual(style(), "cards");

    const n = w.events.length;
    const bad = await patch(w.base, id, { fields: { plan_style: "banana" } });
    assert.equal(bad.status, 400);
    assert.equal(((await bad.json()) as { error?: { message?: string } }).error?.message, "plan_style must be steps or cards");
    assert.equal(w.events.length, n);
  } finally {
    w.done();
  }
});
