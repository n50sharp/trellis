// R138: with "No mission" picked on the Operate page, Open app posts to /mission/api/missions/_none/open-app (NO_MISSION_ID). The pane opens
// on the chosen machine's canvas tied to no mission: no 404 for an unknown mission, the owner's allow box decides, and neither the machine's
// message nor the pane_opened row carries a mission_id. Over a real http server with handleOpenApp, like service.test.ts.
import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { handleOpenApp } from "./api.ts";
import { createOpenApp, createPermitStore, NO_MISSION_ID } from "./service.ts";

function rig() {
  const asked: Array<{ node: string; msg: any }> = [];
  const local: any[] = [];
  const events: any[] = [];
  const openApp = createOpenApp({
    machine: async (id) => (id === "m1.test" ? { node_id: id, name: "effibit01", online: true } : id === "overlord" ? { node_id: "n-local", name: "NGOM-RYZEN5800X", online: true, overlord: true } : null),
    ask: async (node, _rid, msg) => (asked.push({ node, msg }), { pane_id: "p-minion" }),
    askLocal: async (_rid, msg) => (local.push(msg), { pane_id: "p-local", title: "God's Eye View" }),
    append: async (e) => void events.push(...e),
    permits: createPermitStore(),
    missionApps: async () => null, // every real mission lookup fails: "_none" must not be looked up
  });
  return { openApp, asked, local, events };
}

async function serve(r: ReturnType<typeof rig>) {
  const server = http.createServer((req, res) => void handleOpenApp({ openApp: r.openApp }, req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api/missions/${NO_MISSION_ID}`;
  const call = async (method: string, p: string, body?: unknown) => {
    const res = await fetch(base + p, { method, headers: { "content-type": "application/json", "Trellis-Login": "ngom" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, body: (await res.json()) as any };
  };
  return { call, close: () => new Promise<void>((ok) => server.close(() => ok())) };
}

test("no mission: Open app opens on the main machine's own canvas, with no mission on the message or the audit row", async () => {
  const r = rig();
  const s = await serve(r);
  try {
    const out = await s.call("POST", "/open-app", { node_id: "overlord", url: "http://127.0.0.1:42003/", allow: true, canvas: "main", real_browser: false });
    assert.equal(out.status, 200, JSON.stringify(out.body));
    assert.equal(out.body.pane_id, "p-local");
    assert.equal(out.body.node_id, "n-local");
    assert.equal(r.local.length, 1);
    assert.equal("mission_id" in r.local[0].open_app, false, "the pane is stamped with no mission");
    assert.equal(r.events[0].kind, "pane_opened");
    assert.equal("mission_id" in r.events[0].payload, false);
  } finally { await s.close(); }
});

test("no mission: a minion opens it too, and the owner's allow is remembered for the next no-mission open", async () => {
  const r = rig();
  const s = await serve(r);
  try {
    const first = await s.call("POST", "/open-app", { node_id: "m1.test", url: "http://wiki.lan:3000/" });
    assert.equal(first.status, 403, "an address nobody allowed still needs the allow box");
    const ok = await s.call("POST", "/open-app", { node_id: "m1.test", url: "http://wiki.lan:3000/", allow: true });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal("mission_id" in r.asked[0]!.msg.open_app, false);
    const known = await s.call("GET", "/open-app?node_id=m1.test");
    assert.deepEqual(known.body.apps.map((a: { host: string }) => a.host), ["wiki.lan:3000"]);
    const closed = await s.call("POST", "/close-app", { node_id: "m1.test", pane_id: "p-minion" });
    assert.equal(closed.status, 200, JSON.stringify(closed.body));
    assert.equal("mission_id" in r.asked[1]!.msg.close_app, false);
  } finally { await s.close(); }
});
