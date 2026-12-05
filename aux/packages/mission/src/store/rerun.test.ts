// R122 (Kheira v1.0.6; CHANGELOG R122): an ended mission (done or stopped) can be set up again. It keeps its text, objective and apps,
// goes back to draft as the SAME mission (no copy), and can be planned again; anything not ended is refused.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CoreError, type LedgerAppendEventInput, type LedgerAppendReceipt } from "@trellis/aux-sdk";
import { MissionStore } from "./store.ts";
import { Missions } from "./api.ts";
import { canTransition } from "./states.ts";

async function withApi(fn: (api: Missions, events: Array<{ kind: string; payload: Record<string, unknown> }>) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "mission-rerun-"));
  const events: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  let i = 0;
  let t = Date.parse("2026-12-05T08:00:00Z");
  const api = new Missions({
    store: new MissionStore(join(dir, "fleet.db")),
    append: async (input: LedgerAppendEventInput[]): Promise<LedgerAppendReceipt[]> =>
      input.map((e) => {
        events.push({ kind: e.kind, payload: structuredClone(e.payload) as Record<string, unknown> });
        const seq = events.length;
        return { seq, event_id: `ev-${seq}`, hash: `h${seq}`, ts: new Date(0).toISOString() };
      }),
    newId: () => `m-${String(++i).padStart(26, "0")}`,
    now: () => new Date((t += 1000)),
  });
  try {
    await fn(api, events);
  } finally {
    api.store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const APP = "http://app.example.test:4173";

async function endAs(api: Missions, id: string, end: "done" | "failed"): Promise<void> {
  await api.transition({ mission_id: id, to: "planned" });
  await api.transition({ mission_id: id, to: "running" });
  if (end === "done") {
    await api.transition({ mission_id: id, to: "judging" });
    await api.transition({ mission_id: id, to: "done" });
  } else await api.transition({ mission_id: id, to: "failed", reason: "stopped by owner" });
}

test("a done or stopped mission goes back to draft as the same mission, with its objective and apps", async () => {
  await withApi(async (api, events) => {
    for (const end of ["done", "failed"] as const) {
      const { mission } = await api.create({ text: `track ${end}`, fields: { objective: `obj ${end}`, apps: [APP] } });
      await endAs(api, mission.mission_id, end);
      const r = await api.rerun({ mission_id: mission.mission_id, by: "human:owner" });
      assert.equal(r.mission.mission_id, mission.mission_id);
      assert.equal(r.mission.state, "draft");
      assert.equal(r.mission.objective, `obj ${end}`);
      assert.deepEqual(r.mission.apps, [APP]);
      const last = events.at(-1)!;
      assert.equal(last.kind, "mission_state_change");
      assert.equal(last.payload.from, end);
      assert.equal(last.payload.to, "draft");
    }
    assert.equal(api.list().missions.length, 2, "no duplicate mission");
  });
});

test("a mission that is not ended (or archived) cannot be set up again; nothing is appended", async () => {
  await withApi(async (api, events) => {
    const { mission } = await api.create({ text: "still going", fields: { apps: [APP] } });
    await api.transition({ mission_id: mission.mission_id, to: "planned" });
    await api.transition({ mission_id: mission.mission_id, to: "running" });
    const before = events.length;
    await assert.rejects(api.rerun({ mission_id: mission.mission_id }), (e: unknown) => e instanceof CoreError && e.code === "E_CONFLICT" && /only a finished or stopped/.test(e.message));
    await assert.rejects(api.rerun({ mission_id: "nope" }), (e: unknown) => e instanceof CoreError && e.code === "E_NOT_FOUND");
    assert.equal(events.length, before);
    await api.transition({ mission_id: mission.mission_id, to: "failed" });
    await api.archive({ mission_id: mission.mission_id });
    await assert.rejects(api.rerun({ mission_id: mission.mission_id }), (e: unknown) => e instanceof CoreError && /archived/.test(e.message));
  });
});

test("only done and failed lead back to draft; the other moves are unchanged", () => {
  assert.equal(canTransition("done", "draft"), true);
  assert.equal(canTransition("failed", "draft"), true);
  assert.equal(canTransition("done", "running"), false);
  assert.equal(canTransition("failed", "running"), false);
  assert.equal(canTransition("running", "draft"), false);
  assert.equal(canTransition("planned", "draft"), false);
});

test("an ended mission set up again can be edited (Setting-up) and planned again with a higher revision", async () => {
  await withApi(async (api) => {
    const { mission } = await api.create({ text: "track", fields: { apps: [APP] } });
    const id = mission.mission_id;
    await api.record("mission_planned", { mission_id: id, revision: 1, steps: [{ step_no: 1, instruction: "a", assignee: "minion:n1", app_origin: APP }] });
    await endAs(api, id, "done");
    await assert.rejects(api.update({ mission_id: id, text: "x" }), /cannot edit a done mission/);
    await api.rerun({ mission_id: id });
    const edited = await api.update({ mission_id: id, text: "track again", fields: { objective: "new objective" } });
    assert.equal(edited.mission.objective, "new objective");
    assert.equal(edited.mission.state, "draft");
    await assert.rejects(api.record("mission_planned", { mission_id: id, revision: 1, steps: [{ step_no: 1, instruction: "a", assignee: "minion:n1" }] }), /already applied/);
    await api.record("mission_planned", { mission_id: id, revision: 2, steps: [{ step_no: 1, instruction: "b", assignee: "minion:n1", app_origin: APP }] });
    assert.equal(api.get({ mission_id: id }).mission.plan_revision, 2);
  });
});
