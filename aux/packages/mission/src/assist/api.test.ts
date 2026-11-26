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
    assert.deepEqual([j.say, j.patch], ["hey", { size: 2 }]);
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
