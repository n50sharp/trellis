// T198 (spec 015 decision 6): sub objectives, roles and systems reach the store, the projection and the planner.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { LedgerAppendEventInput, LedgerAppendReceipt } from "@trellis/aux-sdk";
import { Missions } from "./api.ts";
import { MissionStore } from "./store.ts";
import type { MissionEvent } from "./projection.ts";
import { systemsToApps } from "./ui_fields.ts";
import { missionPlan, planMission, planningPrompt, type PlanContext } from "../plan/index.ts";

async function withApi(fn: (api: Missions, events: MissionEvent[]) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "mission-uif-"));
  const events: MissionEvent[] = [];
  let i = 0;
  const api = new Missions({
    store: new MissionStore(join(dir, "fleet.db")),
    append: async (input: LedgerAppendEventInput[]): Promise<LedgerAppendReceipt[]> =>
      input.map((e) => {
        const seq = events.length + 1;
        events.push({ seq, event_id: `ev-${seq}`, kind: e.kind, ts: new Date(0).toISOString(), payload: structuredClone(e.payload) } as MissionEvent);
        return { seq, event_id: `ev-${seq}`, hash: `h${seq}`, ts: new Date(0).toISOString() };
      }),
    newId: () => `m-${String(++i).padStart(26, "0")}`,
  });
  try {
    await fn(api, events);
  } finally {
    api.store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const SUBS = ["collect the invoices", "file the report"];
const ROLES = [{ name: "Clerk", does: "enters the invoices" }];

test("systemsToApps: url, path and name", () => {
  assert.deepEqual(systemsToApps(["https://app.example.test"]), ["https://app.example.test"]);
  assert.deepEqual(systemsToApps(["https://app.example.test/login?x=1"]), ["https://app.example.test"]);
  assert.deepEqual(systemsToApps(["/srv/docs/Q3 files"]), [
    { app_id: "srv-docs-q3-files", name: "/srv/docs/Q3 files", source: "desktop", command: "/srv/docs/Q3 files" },
  ]);
  assert.deepEqual(systemsToApps(["Ledger Pro"]), [{ app_id: "ledger-pro", name: "Ledger Pro", source: "desktop", command: "Ledger Pro" }]);
});

test("create with the new fields reads them back, systems append to apps", async () => {
  await withApi(async (api, events) => {
    const { mission } = await api.create({
      text: "close the month",
      fields: { objective: "close", sub_objectives: SUBS, roles: ROLES, apps: ["http://a.example.test"], systems: ["https://b.example.test", "Ledger Pro"] },
    });
    assert.deepEqual(mission.sub_objectives, SUBS);
    assert.deepEqual(mission.roles, ROLES);
    assert.equal(mission.apps.length, 3);
    assert.equal(mission.apps[1], "https://b.example.test");
    assert.equal((mission.apps[2] as { source: string }).source, "desktop");
    assert.deepEqual(events[0]!.payload.sub_objectives, SUBS);
    assert.equal("systems" in events[0]!.payload, false);
    assert.deepEqual(api.list().missions[0]!.sub_objectives, SUBS);
  });
});

function ctx(sub: string[], roles: { name: string; does: string }[]): PlanContext {
  return {
    mission: { mission_id: "m-1", objective: "o", success_criteria: [], scope: null, apps: [], time_window: null, constraints: [], interests: [], sub_objectives: sub, roles, state: "draft", plan_revision: 0 },
    allowed_apps: [],
    minions: [],
  };
}

test("planner prompt has both blocks and omits them when empty", () => {
  const p = planningPrompt(ctx(SUBS, ROLES));
  assert.match(p, /Sub objectives \(each needs at least one step, in this order\):\n {2}1\. collect the invoices\n {2}2\. file the report/);
  assert.match(p, /Roles \(who is involved, for context\):\n {2}Clerk: enters the invoices/);
  const q = planningPrompt(ctx([], []));
  assert.doesNotMatch(q, /Sub objectives/);
  assert.doesNotMatch(q, /Roles \(/);
});

test("a scripted plan covering both sub objectives leaves the mission planned", async () => {
  await withApi(async (api) => {
    const { mission } = await api.create({ text: "close", fields: { objective: "close", sub_objectives: SUBS, roles: ROLES, apps: ["https://app.example.test"] } });
    const status = async () => ({
      nodes: [{ node_id: "n1", state: "active", scopes: ["view", "work"], capabilities: ["web"], pane_apps: ["https://app.example.test"] }],
      health: [{ node_id: "n1", state: "online", info: {} }],
    });
    const deps = { missions: api as never, fleetStatus: status as never };
    assert.deepEqual((await missionPlan(deps, { mission_id: mission.mission_id })).mission.sub_objectives, SUBS);
    const prompts: string[] = [];
    const reply = JSON.stringify({
      steps: [
        { instruction: "collect the invoices", assignee: "minion:n1", app_origin: "https://app.example.test", criterion_refs: [] },
        { instruction: "file the report", assignee: "minion:n1", app_origin: "https://app.example.test", criterion_refs: [] },
      ],
    });
    const out = await planMission({ ...deps, runTurn: async (r: { prompt: string }) => (prompts.push(r.prompt), { text: reply }) } as never, mission.mission_id);
    assert.equal(out.state, "planned", JSON.stringify(out));
    assert.match(prompts[0]!, /Sub objectives/);
    assert.equal(api.get({ mission_id: mission.mission_id }).mission.state, "planned");
    assert.equal(api.get({ mission_id: mission.mission_id }).tasks.length, 2);
  });
});
