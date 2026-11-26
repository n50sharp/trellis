import assert from "node:assert/strict";
import { test } from "node:test";
import { createOpenAppMinion } from "./minion.ts";

function rig(over: { panes?: any; agent?: string | undefined } = {}) {
  const sent: Array<{ kind: string; payload: any }> = [];
  const opened: any[] = [];
  const closed: any[] = [];
  const panes = over.panes === undefined ? {
    open: async (p: any) => { opened.push(p); return { pane: { pane_id: "p-9" } }; },
    close: async (id: string, why: string) => { closed.push([id, why]); },
  } : over.panes;
  const m = createOpenAppMinion({ panes: () => panes, agent: async () => ("agent" in over ? over.agent : "ag1"), send: async (kind, payload) => { sent.push({ kind, payload }); }, onError: (e) => { throw e; } });
  return { m, sent, opened, closed };
}

test("open_app opens a pane on the node's controller with the mission stamp and answers terminal.out", async () => {
  const r = rig();
  const msg = { request_id: "r1", open_app: { mission_id: "mis1", url: "http://wiki.lan:3000/x", by: "alice" } };
  assert.equal(r.m.handles(msg), true);
  assert.equal(r.m.handles({ request_id: "r", command: "ls" }), false);
  await r.m.handle(msg);
  assert.equal(r.opened[0].agentId, "ag1");
  assert.equal(r.opened[0].url, "http://wiki.lan:3000/x");
  assert.deepEqual(r.opened[0].stamp, { source: "owner_open_app", mission_id: "mis1", opened_by: "alice" });
  assert.deepEqual(r.sent, [{ kind: "terminal.out", payload: { request_id: "r1", open_app_result: { pane_id: "p-9", url: "http://wiki.lan:3000/x" } } }]);
  await r.m.handle(msg); // redelivery
  assert.equal(r.opened.length, 1);
});

test("a controller failure is answered with its own text; a bad url never reaches the controller", async () => {
  const bad = Object.assign(new Error("spawn chrome.exe ENOENT"), { code: "E_PANE_LAUNCH" });
  const r = rig({ panes: { open: async () => { throw bad; }, close: async () => {} } });
  await r.m.handle({ request_id: "r2", open_app: { url: "http://h:1/" } });
  assert.deepEqual(r.sent[0]!.payload.open_app_result, { error: { code: "E_PANE_LAUNCH", message: "spawn chrome.exe ENOENT" } });
  const r2 = rig();
  await r2.m.handle({ request_id: "r3", open_app: { url: "file:///etc/passwd" } });
  assert.equal(r2.opened.length, 0);
  assert.equal(r2.sent[0]!.payload.open_app_result.error.code, "E_BAD_REQUEST");
  const r3 = rig({ panes: null });
  await r3.m.handle({ request_id: "r4", open_app: { url: "http://h:1/" } });
  assert.match(r3.sent[0]!.payload.open_app_result.error.message, /no browser pane controller/);
  const r4 = rig({ agent: undefined });
  await r4.m.handle({ request_id: "r5", open_app: { url: "http://h:1/" } });
  assert.match(r4.sent[0]!.payload.open_app_result.error.message, /no agent/);
});

test("close_app closes the pane", async () => {
  const r = rig();
  await r.m.handle({ request_id: "r6", close_app: { pane_id: "p-9" } });
  assert.deepEqual(r.closed, [["p-9", "owner_close"]]);
  assert.deepEqual(r.sent[0]!.payload.open_app_result, { pane_id: "p-9" });
});
