// T156: mode store (projection of mission and minion scope, set, defaults, SOP resolution).
import assert from "node:assert/strict";
import { test } from "node:test";
import { CoreError } from "@trellis/aux-sdk";
import { MissionStore } from "../store/store.ts";
import { Missions } from "../store/api.ts";
import { createModes, type ResolvedSop } from "./modes.ts";

const SOP: ResolvedSop = { name: "sop-a", version: "1", allow: [{ kinds: ["click"] }] };

async function rig(fn: (r: { missions: Missions; modes: ReturnType<typeof createModes>; events: Array<{ kind: string; payload: Record<string, unknown> }>; pushed: Array<[string, Record<string, unknown>]> }) => Promise<void>) {
  const events: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const pushed: Array<[string, Record<string, unknown>]> = [];
  let i = 0;
  const missions = new Missions({
    store: new MissionStore(":memory:"),
    append: async (e) => e.map((x) => (events.push({ kind: x.kind, payload: x.payload as Record<string, unknown> }), { seq: events.length, event_id: `e${events.length}`, hash: "h", ts: "2026-11-25T00:00:00Z" })),
    newId: () => `m-${++i}`,
  });
  const modes = createModes({
    append: async () => undefined,
    missions,
    resolveSops: (names) => names.filter((n) => n === "sop-a").map(() => SOP),
    push: (minion, payload) => void pushed.push([minion, payload]),
    defaults: { default_mode: "operator", default_sops: ["sop-a"] },
    now: () => new Date("2026-11-25T00:00:00Z"),
  });
  missions.modeInit = (id, p) => modes.init(id, p);
  await fn({ missions, modes, events, pushed });
  missions.store.close();
}

function plan(missions: Missions, id: string) {
  return missions.record("mission_planned", {
    mission_id: id,
    revision: 1,
    steps: [
      { step_no: 1, instruction: "a", assignee: "minion:n1" },
      { step_no: 2, instruction: "b", assignee: "minion:n2" },
    ],
  });
}

test("create without a mode records the default right after mission_created", async () => {
  await rig(async ({ missions, modes, events }) => {
    await missions.create({ text: "x" });
    assert.deepEqual(events.map((e) => e.kind), ["mission_created", "mission_mode_set"]);
    assert.equal(events[1]!.payload.from, null);
    assert.equal(events[1]!.payload.to, "operator");
    assert.equal(modes.effective("m-1"), "operator");
    await missions.create({ text: "y", mode: "supervisor" });
    // R73: Supervisor is fully automatic with one approval to start: it adds no SOP allow-list of its own.
    assert.deepEqual((events[3]!.payload.sops as ResolvedSop[]).map((s) => s.name), []);
  });
});

test("set appends one event with from and to and pushes to the mission's minions only", async () => {
  await rig(async ({ missions, modes, events, pushed }) => {
    await missions.create({ text: "x" });
    await plan(missions, "m-1");
    const n = events.length;
    const r = await modes.set({ mission_id: "m-1", mode: "supervisor", sops: ["sop-a"], by: "human:o" });
    assert.equal(events.length, n + 1);
    assert.equal(events[n]!.payload.from, "operator");
    assert.equal(events[n]!.payload.to, "supervisor");
    assert.equal(r.to, "supervisor");
    assert.deepEqual(pushed.map((p) => p[0]), ["n1", "n2"]);
    assert.equal(pushed[0]![1].mode, "supervisor");
    assert.deepEqual(pushed[0]![1].sop_names, ["sop-a"]);
    // each entry names its SOP so the minion rules a hit "sop:<name>"
    assert.deepEqual(pushed[0]![1].sop_allow, SOP.allow.map((e) => ({ ...e, sop: "sop-a" })));
  });
});

test("minion override wins, removal restores the mission mode", async () => {
  await rig(async ({ missions, modes, pushed }) => {
    await missions.create({ text: "x" });
    await plan(missions, "m-1");
    await modes.set({ mission_id: "m-1", scope: "minion", minion: "n1", mode: "advisor" });
    assert.equal(modes.effective("m-1", "n1"), "advisor");
    assert.equal(modes.effective("m-1", "n2"), "operator");
    assert.deepEqual(pushed.map((p) => p[0]), ["n1"]);
    const v = modes.get("m-1");
    assert.deepEqual(v.minions.map((x) => [x.minion, x.mode, x.override]), [["n1", "advisor", true], ["n2", "operator", false]]);
    await modes.set({ mission_id: "m-1", scope: "minion", minion: "n1", mode: null });
    assert.equal(modes.effective("m-1", "n1"), "operator");
    assert.equal(pushed.at(-1)![1].mode, "operator");
  });
});

test("an unknown SOP name is refused and appends nothing", async () => {
  await rig(async ({ missions, modes, events }) => {
    await missions.create({ text: "x" });
    const n = events.length;
    await assert.rejects(modes.set({ mission_id: "m-1", mode: "supervisor", sops: ["nope"] }), (e: unknown) => e instanceof CoreError && /no SOP skill named nope/.test(e.message));
    assert.equal(events.length, n);
  });
});
