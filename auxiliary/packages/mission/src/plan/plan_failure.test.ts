// A failed plan keeps the mission draft and says why in the mission chat. Store side: edits.
// Real wiring: the real Missions + MissionStore (SQLite in a temp dir) + planMission + the chat projection.
// No fake that skips the state machine: draft -> blocked is really refused by the store, as on ryzen.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LedgerAppendEventInput, LedgerAppendReceipt } from "@trellis/aux-sdk";
import { MissionStore } from "../store/store.ts";
import { Missions } from "../store/api.ts";
import { projectChat, type ChatEvent } from "../chat/project.ts";
import { addressesIn, plainPlanFailure, planMission } from "./turn.ts";

const APP = "https://effibit01.example.test";

async function withWorld(fn: (w: { api: Missions; ledger: ChatEvent[]; dir: string }) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "plan-failure-"));
  const ledger: ChatEvent[] = [];
  let i = 0;
  let t = Date.parse("2026-11-29T10:00:00Z");
  const api = new Missions({
    store: new MissionStore(join(dir, "fleet.db")),
    append: async (input: LedgerAppendEventInput[]): Promise<LedgerAppendReceipt[]> =>
      input.map((e) => {
        const seq = ledger.length + 1;
        ledger.push({ seq, event_id: `ev-${seq}`, kind: e.kind, ts: new Date(0).toISOString(), payload: structuredClone(e.payload) });
        return { seq, event_id: `ev-${seq}`, hash: `h${seq}`, ts: new Date(0).toISOString() };
      }),
    newId: () => `m-${String(++i).padStart(26, "0")}`,
    now: () => new Date((t += 1000)),
  });
  try {
    await fn({ api, ledger, dir });
  } finally {
    api.store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const status = async () => ({ nodes: [{ node_id: "n1", state: "active", capabilities: ["web"], pane_apps: [] }], health: [] });
const chatCtx = { task: () => null };
const chatOf = (ledger: ChatEvent[], id: string) => projectChat(ledger, chatCtx, { mission_id: id });
const plan = (app: string) => JSON.stringify({ steps: [{ instruction: "open it", assignee: "minion:n1", app_origin: app, criterion_refs: [] }] });

test("D28: every step names an app the mission lacks -> mission stays draft, the chat says why, the mission keeps the reason", async () => {
  await withWorld(async ({ api, ledger }) => {
    // an app that is in the mission, so the address-in-text rule does not apply; the planner keeps naming another one
    const { mission } = await api.create({ text: "check the site", fields: { objective: "check the site", systems: ["https://known.example.test"] } });
    const id = mission.mission_id;
    const replies = [plan("https://foreign.example.test"), plan("https://foreign.example.test")];
    const out = await planMission({ missions: api as never, fleetStatus: status, runTurn: async () => ({ text: replies.shift()! }) }, id);

    assert.equal(out.state, "draft");
    assert.equal(api.get({ mission_id: id }).mission.state, "draft", "no illegal draft->blocked move, so no error and no state change");
    assert.ok(!ledger.some((e) => e.kind === "mission_state_change"));

    const line = chatOf(ledger, id).filter((m) => m.from === "overlord").at(-1)!;
    assert.match(line.text, /^I could not plan this mission: step 1 uses https:\/\/foreign\.example\.test which is not in the mission's apps\./);
    assert.ok(!line.text.includes("\n") && line.text.split(". ").length === 1, "R69: one short plain line");
    assert.equal(api.get({ mission_id: id }).mission.plan_error, line.text, "the mission view shows the same reason");
  });
});

test("D28: a cap hit is a failure in plain words too, still draft", async () => {
  await withWorld(async ({ api, ledger }) => {
    const { mission } = await api.create({ text: "x", fields: { objective: "x", systems: [APP] } });
    const err = Object.assign(new Error("E_CAP_REACHED tool_calls cap (20) reached"), { code: "E_CAP_REACHED" });
    const out = await planMission({ missions: api as never, fleetStatus: status, runTurn: async () => { throw err; } }, mission.mission_id);
    assert.equal(out.state, "draft");
    assert.equal(api.get({ mission_id: mission.mission_id }).mission.state, "draft");
    assert.match(chatOf(ledger, mission.mission_id).at(-1)!.text, /^I could not plan this mission: I used up my turn limit/);
  });
});

test("D28: no apps, the address is only in the text -> it becomes the mission's app and the mission plans", async () => {
  await withWorld(async ({ api, ledger }) => {
    const { mission } = await api.create({ text: `Test the checkout at ${APP}/shop, then report.`, fields: { objective: `Test the checkout at ${APP}/shop.` } });
    assert.deepEqual(mission.apps, []);
    const prompts: string[] = [];
    const out = await planMission(
      { missions: api as never, fleetStatus: status, runTurn: async (r) => (prompts.push(r.prompt), { text: plan(APP) }) },
      mission.mission_id,
    );
    assert.equal(out.state, "planned");
    const after = api.get({ mission_id: mission.mission_id });
    assert.equal(after.mission.state, "planned");
    assert.deepEqual(after.mission.apps, [APP]);
    assert.match(prompts[0]!, /Allowed apps \(app_origin must be one of these\): https:\/\/effibit01\.example\.test/);
    assert.equal(chatOf(ledger, mission.mission_id).filter((m) => /could not plan/.test(m.text)).length, 0);
  });
});

// k62f replaces the old rule (a mission with no app and no address stayed draft): it is a plain question, so it is planned
// as ONE chat-only answer step (app_origin '') and the owner gets an answer, never a draft with a failure line.
test("D28/k62f: no apps and no address in the text -> planned as one chat-only answer step, not a draft", async () => {
  await withWorld(async ({ api, ledger }) => {
    const { mission } = await api.create({ text: "tidy up", fields: { objective: "tidy up" } });
    // even a planner that keeps naming an app gets no draft: the plan is built in code as the one answer step
    const replies = [plan("https://x.example.test"), plan("https://x.example.test")];
    const out = await planMission({ missions: api as never, fleetStatus: status, runTurn: async () => ({ text: replies.shift()! }) }, mission.mission_id);
    assert.equal(out.state, "planned");
    assert.equal(api.get({ mission_id: mission.mission_id }).mission.state, "planned");
    assert.equal(out.steps?.length, 1);
    assert.equal(out.steps?.[0]?.app_origin, "");
    assert.equal(chatOf(ledger, mission.mission_id).filter((m) => /could not plan/.test(m.text)).length, 0);
  });
});

test("addressesIn and plainPlanFailure", () => {
  assert.deepEqual(addressesIn("go to https://a.test:8080/x, and (http://b.test).", null), ["https://a.test:8080", "http://b.test"]);
  assert.deepEqual(addressesIn("no address here"), []);
  assert.match(plainPlanFailure("plan_invalid: invalid JSON: nope"), /^I could not plan this mission: invalid JSON: nope\./);
});

// ---- store side ----

test("D29: update edits a draft, a planned mission goes back to draft and keeps its plan revision, the ledger keeps the old plan", async () => {
  await withWorld(async ({ api, ledger }) => {
    const { mission } = await api.create({ text: "watch", name: "Harbour", fields: { objective: "watch the harbour", systems: [APP], success_criteria: ["one"] } });
    const id = mission.mission_id;
    const d = await api.update({ mission_id: id, name: "Harbour watch", fields: { objective: "watch it all", success_criteria: ["one", "two"], constraints: ["read only"], sub_objectives: ["a"], interests: ["ships"], scope: "north pier", roles: [{ name: "boss", does: "decides" }], time_window: { from: "2026-12-01", to: "2026-12-02" }, systems: [APP, "https://second.example.test"] }, by: "human:cheng" });
    assert.equal(d.mission.state, "draft");
    assert.equal(d.mission.name, "Harbour watch");
    assert.equal(d.mission.objective, "watch it all");
    assert.deepEqual(d.mission.success_criteria, ["one", "two"]);
    assert.deepEqual(d.mission.apps, [APP, "https://second.example.test"]);
    assert.deepEqual(d.mission.roles, [{ name: "boss", does: "decides" }]);
    assert.equal(d.mission.scope, "north pier");
    assert.deepEqual(d.mission.time_window, { from: "2026-12-01", to: "2026-12-02" });
    assert.equal(d.mission.text, "watch", "a field not sent stays");

    await planMission({ missions: api as never, fleetStatus: status, runTurn: async () => ({ text: plan(APP) }) }, id);
    assert.equal(api.get({ mission_id: id }).mission.state, "planned");
    assert.equal(api.get({ mission_id: id }).mission.plan_revision, 1);

    const e = await api.update({ mission_id: id, fields: { objective: "something else" } });
    assert.equal(e.mission.state, "draft");
    assert.equal(e.mission.plan_revision, 1, "revision kept; the next plan is revision 2");
    assert.ok(ledger.some((x) => x.kind === "mission_planned"), "the earlier plan is still in the ledger");
    const again = await planMission({ missions: api as never, fleetStatus: status, runTurn: async () => ({ text: plan(APP) }) }, id);
    assert.equal(again.state, "planned");
    assert.equal(api.get({ mission_id: id }).mission.plan_revision, 2);
  });
});

test("D29: update is refused for running/archived/unknown missions, appends nothing, and survives a rebuild", async () => {
  await withWorld(async ({ api, ledger }) => {
    const { mission } = await api.create({ text: "t", fields: { objective: "t", systems: [APP] } });
    const id = mission.mission_id;
    await assert.rejects(api.update({ mission_id: "m-nope", name: "x" }), /not found/);
    await assert.rejects(api.update({ mission_id: id, name: "x".repeat(81) }), /at most 80/);
    await assert.rejects(api.update({ mission_id: id, text: " " }), /non-empty/);
    await planMission({ missions: api as never, fleetStatus: status, runTurn: async () => ({ text: plan(APP) }) }, id);
    await api.transition({ mission_id: id, to: "running" });
    const n = ledger.length;
    await assert.rejects(api.update({ mission_id: id, name: "late" }), /cannot edit a running mission/);
    assert.equal(ledger.length, n);
    await api.transition({ mission_id: id, to: "failed" });
    const m2 = (await api.create({ text: "u" })).mission.mission_id;
    await api.update({ mission_id: m2, name: "kept" });
    await api.archive({ mission_id: m2 });
    await assert.rejects(api.update({ mission_id: m2, name: "z" }), /archived/);

    const before = JSON.stringify(api.store.dump());
    api.projection.rebuild(ledger.map((e) => ({ ...e })));
    assert.equal(JSON.stringify(api.store.dump()), before, "replaying the ledger gives the same rows");
  });
});

test("D32: prose before the JSON, a fenced block and stray braces in the prose still parse; a bad first answer gets one stricter retry", async () => {
  await withWorld(async ({ api }) => {
    const { mission } = await api.create({ text: "check", fields: { objective: "check", systems: [APP] } });
    const id = mission.mission_id;
    const seen: Array<{ prompt: string; profile?: string }> = [];
    const replies = ["I will do {my best} for you.", `Here you go:\n\`\`\`json\n${plan(APP)}\n\`\`\`\nGood luck {x}`];
    const out = await planMission({ missions: api as never, fleetStatus: status, runTurn: async (r) => (seen.push(r), { text: replies.shift()! }) }, id);
    assert.equal(out.state, "planned");
    assert.equal(seen.length, 2);
    assert.ok(seen.every((r) => r.profile === "overlord-plan"));
    assert.match(seen[1]!.prompt, /ONE JSON object only/);
    assert.doesNotMatch(seen[0]!.prompt, /call the mission\.plan tool/i);
  });
});

test("D32: the failed-plan reason is said once through deps.say", async () => {
  await withWorld(async ({ api }) => {
    const { mission } = await api.create({ text: "check", fields: { objective: "check", systems: [APP] } });
    const said: string[] = [];
    const out = await planMission({ missions: api as never, fleetStatus: status, runTurn: async () => ({ text: "no json here" }), say: async (_id, t) => void said.push(t) }, mission.mission_id);
    assert.equal(out.state, "draft");
    assert.equal(said.length, 1);
    assert.match(said[0]!, /invalid JSON: no JSON object in the answer/);
  });
});

test("D32 rework: a planning turn that throws is said in the chat and leaves the mission draft", async () => {
  await withWorld(async ({ api }) => {
    const { mission } = await api.create({ text: "check", fields: { objective: "check", systems: [APP] } });
    const said: string[] = [];
    const out = await planMission({ missions: api as never, fleetStatus: status, runTurn: async () => { throw new Error("the mission planner is not ready"); }, say: async (_id, t) => void said.push(t) }, mission.mission_id);
    assert.equal(out.state, "draft");
    assert.equal(said.length, 1);
    assert.match(said[0]!, /planner is not ready/);
  });
});

test("R69: every plan failure line is one short plain line: outcome first, no ids or codes", () => {
  for (const reason of ["plan_invalid: step 2: app_origin http://x.test is not one of the mission's apps", "cap_reached: tool_calls cap (20) reached", "planner_unavailable: no overlord-plan agent", "plan_invalid: invalid JSON: nope",
    "plan_invalid: step 2: minion:n_abc is not an online minion with the work scope: no minion with the work scope can do this step", "plan_invalid: step 1: app_origin is required",
    "plan_invalid: steps must be a non-empty list", "plan_invalid: step 3: assignee must be minion:<id> or capability:<c>", "plan_invalid: step 1: instruction is required", "plan_invalid: step 4: criterion_refs must be integers"]) {
    const line = plainPlanFailure(reason);
    assert.match(line, /^I could not plan this mission: /, reason);
    assert.ok(line.length <= 140, `${reason}: ${line.length}`);
    assert.equal(line.split(/\. /).length, 1, reason);
    assert.ok(!/plan_invalid|cap_reached|planner_unavailable|E_[A-Z]+|m-[0-9A-Z]{8}|n_abc|app_origin|assignee|criterion_refs|minion:/.test(line), line);
  }
});

test("R69: the planner prompt carries the shared PLAIN_REPLY rule for what the owner reads (imported, not copied)", async () => {
  const { planningPrompt } = await import("./turn.ts");
  const { PLAIN_REPLY } = await import("../chat/plain_reply.ts");
  const prompt = planningPrompt({ mission: { mission_id: "m1", objective: "o", success_criteria: [], constraints: [], plan_revision: 0 }, allowed_apps: [], minions: [] } as never);
  assert.ok(prompt.includes(PLAIN_REPLY));
});
