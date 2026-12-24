import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import type { ChatContext, ChatEvent, ChatMessage } from "../chat/project.ts";
import { createRecommendations, handleRecommendation } from "./recommend.ts";

const ctx: ChatContext = { task: () => null };
const opts = { mission_id: "m1" };
const rec: ChatEvent = {
  seq: 1,
  event_id: "e1",
  kind: "mission_recommendation",
  node_id: "ryzen",
  payload: { rec_id: "r1", mission_id: "m1", task_id: "t1", minion: "ryzen", pane_id: "p1", origin: "https://app.example.test", text: "click Save", source: "pane" },
};
const done: ChatEvent = { seq: 2, event_id: "e2", kind: "mission_recommendation_done", payload: { rec_id: "r1", mission_id: "m1", outcome: "done", by: "human:owner" } };

function setup() {
  const appended: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const steers: Array<[string, string]> = [];
  const svc = createRecommendations({
    append: async (e) => void appended.push(...e),
    steer: (t, x) => void steers.push([t, x]),
    now: () => new Date(0),
  });
  return { svc, appended, steers };
}

function run(svc: ReturnType<typeof createRecommendations>, evs: ChatEvent[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (const ev of evs) svc.project(ev, out, ctx, opts);
  return out;
}

test("a recommendation is projected once and closed by done", () => {
  const { svc } = setup();
  const out = run(svc, [rec, { ...rec, seq: 2, event_id: "dup" }, { ...done, seq: 3 }]);
  assert.equal(out.length, 1);
  assert.equal(out[0]!.type as string, "recommendation");
  assert.equal((out[0]!.refs as Record<string, unknown>).pane_id, "p1");
  assert.equal((out[0]!.refs as Record<string, unknown>).rec_id, "r1");
  assert.ok(out[0]!.actions.every((a) => a.done?.startsWith("Done")));
});

test("done steers the recommendation's task; dismiss does not", async () => {
  const { svc, appended, steers } = setup();
  run(svc, [rec, { ...rec, event_id: "e9", payload: { ...(rec.payload as object), rec_id: "r2", text: "x" } }]);
  await svc.decide("r1", { outcome: "done", by: "human:owner" });
  assert.deepEqual(steers, [["t1", "The owner did: click Save"]]);
  assert.equal(appended[0]!.kind, "mission_recommendation_done");
  await svc.decide("r2", { outcome: "dismissed", by: "human:owner" });
  assert.equal(steers.length, 1);
  assert.equal(appended[1]!.payload.outcome, "dismissed");
});

test("POST done route appends and returns ok", async () => {
  const { svc, appended } = setup();
  run(svc, [rec]);
  const srv = http.createServer((q, r) => void handleRecommendation({ append: async (e) => void appended.push(...e), steer: () => {}, now: () => new Date() }, q, r));
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const port = (srv.address() as { port: number }).port;
  const res = await fetch(`http://127.0.0.1:${port}/mission/api/m1/recommendations/r1/dismiss`, { method: "POST", headers: { "Trellis-Login": "owner" }, body: "{}" });
  srv.close();
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  assert.equal(appended[0]!.payload.by, "human:owner");
});

test("correlator recommendation (source correlate) is not steered", async () => {
  const { svc, steers } = setup();
  const out: ChatMessage[] = [];
  svc.project({ ...rec, seq: 9, payload: { ...rec.payload, rec_id: "r9", source: "correlate" } }, out, ctx, opts);
  await svc.decide("r9", { outcome: "done", by: "human:owner" });
  assert.equal(steers.length, 0);
});
