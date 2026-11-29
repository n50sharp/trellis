// T197: assist routes over a real http server.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createAssist } from "./assist.ts";
import { handleAssist } from "./api.ts";

async function serve(runTurn?: Parameters<typeof createAssist>[0]["runTurn"]) {
  const assist = createAssist(runTurn ? { runTurn } : {});
  const srv = http.createServer(async (req, res) => {
    const ok = await handleAssist(req, res, { assist, owner: (r) => (r.headers["trellis-login"] ? "human:ana" : null) });
    if (!ok) { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  return { base, close: () => srv.close() };
}
const H = { "content-type": "application/json", "trellis-login": "ana" };

test("POST then GET", async () => {
  const s = await serve(async () => '{"say":"hey","patch":{"size":2}}');
  try {
    const r = await fetch(`${s.base}/mission/api/assist`, { method: "POST", headers: H, body: JSON.stringify({ screen: "team", text: "hi" }) });
    const j = (await r.json()) as { say: string; patch: unknown };
    assert.equal(r.status, 200);
    assert.deepEqual([j.say, j.patch], ["Trellis: hey", { size: 2 }]);
    const g = (await (await fetch(`${s.base}/mission/api/assist?screen=team`, { headers: H })).json()) as { messages: unknown[] };
    assert.equal(g.messages.length, 2);
    assert.equal((await fetch(`${s.base}/mission/api/assist?screen=team`)).status, 401);
    assert.equal((await fetch(`${s.base}/other`)).status, 404);
  } finally { s.close(); }
});

test("no model -> 503 E_UNAVAILABLE", async () => {
  const s = await serve();
  try {
    const r = await fetch(`${s.base}/mission/api/assist`, { method: "POST", headers: H, body: JSON.stringify({ screen: "mission", text: "hi" }) });
    assert.equal(r.status, 503);
    assert.equal(((await r.json()) as { error: { code: string; message: string } }).error.code, "E_UNAVAILABLE");
  } finally { s.close(); }
});

test("POST context reaches the assist prompt (handleAssist passes the canvas panes)", async () => {
  const prompts: string[] = [];
  const s = await serve(async (p) => (prompts.push(p), '{"say":"ok","patch":null}'));
  try {
    const context = { main_canvas: { node_id: "n1", pane_id: "p-9", url: "http://a.test/", title: "Agents app" }, second_canvas: null };
    const r = await fetch(`${s.base}/mission/api/assist`, { method: "POST", headers: H, body: JSON.stringify({ screen: "operate", text: "click Agents", mission_id: "m1", context }) });
    assert.equal(r.status, 200);
    assert.match(prompts[0]!, /The app on screen in the main canvas is Agents app \(http:\/\/a\.test\/\) on n1, pane p-9/);
  } finally { s.close(); }
});

test("browser side panel: history and chat use the selected mission (card t_88ec307b); no mission keeps today's behaviour", async () => {
  let sel: { id: string; name: string } | null = { id: "m1", name: "Inbox cleanup" };
  const prompts: string[] = [];
  const assist = createAssist({ runTurn: async (p) => (prompts.push(p), '{"say":"ok","patch":null}') });
  const srv = http.createServer(async (req, res) => {
    const ok = await handleAssist(req, res, { assist, owner: () => "human:ana", selectedMission: () => sel });
    if (!ok) { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  try {
    // the panel posts the mission id it shows
    const a = (await (await fetch(`${base}/mission/api/assist`, { method: "POST", headers: H, body: JSON.stringify({ screen: "browser", text: "hi", mission_id: "m1" }) })).json()) as { mission: { id: string } };
    assert.equal(a.mission.id, "m1");
    // history of the selected mission carries it and the earlier chat; another mission's history is empty
    const g = (await (await fetch(`${base}/mission/api/assist?screen=browser`, { headers: H })).json()) as { messages: unknown[]; mission: { id: string; name: string } };
    assert.deepEqual(g.mission, { id: "m1", name: "Inbox cleanup" });
    assert.equal(g.messages.length, 2);
    sel = { id: "m2", name: "Travel" };
    const g2 = (await (await fetch(`${base}/mission/api/assist?screen=browser`, { headers: H })).json()) as { messages: unknown[]; mission: { id: string } };
    assert.equal(g2.mission.id, "m2");
    assert.equal(g2.messages.length, 0);
    // a post without mission_id falls back to the selected one
    const b = (await (await fetch(`${base}/mission/api/assist`, { method: "POST", headers: H, body: JSON.stringify({ screen: "browser", text: "again" }) })).json()) as { mission: { id: string } };
    assert.equal(b.mission.id, "m2");
    // no mission selected: no mission, the shared browser history as before
    sel = null;
    const g3 = (await (await fetch(`${base}/mission/api/assist?screen=browser`, { headers: H })).json()) as { messages: unknown[]; mission: unknown };
    assert.equal(g3.mission, null);
    assert.equal(g3.messages.length, 0);
  } finally { srv.close(); }
});

test("POST and GET pass explicit session_id for New chat isolation", async () => {
  const sids: string[] = [];
  const assist = createAssist({
    runTurn: async (_p, o) => {
      sids.push(o.session_id);
      return '{"say":"ok","patch":null}';
    },
  });
  const srv = http.createServer(async (req, res) => {
    const ok = await handleAssist(req, res, { assist, owner: () => "human:ana" });
    if (!ok) { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  try {
    await fetch(`${base}/mission/api/assist`, { method: "POST", headers: H, body: JSON.stringify({ screen: "operate", mission_id: "m1", session_id: "s-custom-1", text: "hi" }) });
    assert.equal(sids[0], "s-custom-1");
    const g1 = (await (await fetch(`${base}/mission/api/assist?screen=operate&mission_id=m1&session_id=s-custom-1`, { headers: H })).json()) as { messages: unknown[] };
    assert.equal(g1.messages.length, 2);
    const g2 = (await (await fetch(`${base}/mission/api/assist?screen=operate&mission_id=m1&session_id=s-custom-2`, { headers: H })).json()) as { messages: unknown[] };
    assert.equal(g2.messages.length, 0);

    // POST /mission/api/assist/new starts a fresh server-side session for that screen + mission
    const n = (await (await fetch(`${base}/mission/api/assist/new`, { method: "POST", headers: H, body: JSON.stringify({ screen: "operate", mission_id: "m1" }) })).json()) as {
      session_id: string;
      agent?: string;
      machine?: string;
      model?: string | null;
      message?: { role: string; text: string };
    };
    assert.match(n.session_id, /^assist-operate-m1-/);
    assert.equal(typeof n.agent, "string");
    assert.equal(typeof n.machine, "string");
    assert.ok(n.message?.text.includes("New chat started - earlier messages are forgotten."));
    const gAfterNew = (await (await fetch(`${base}/mission/api/assist?screen=operate&mission_id=m1`, { headers: H })).json()) as { messages: Array<{ text: string }> };
    assert.equal(gAfterNew.messages.length, 1);
    assert.equal(gAfterNew.messages[0]!.text, n.message!.text);
    await fetch(`${base}/mission/api/assist`, { method: "POST", headers: H, body: JSON.stringify({ screen: "operate", mission_id: "m1", text: "after new" }) });
    assert.equal(sids[1], n.session_id);
  } finally { srv.close(); }
});
