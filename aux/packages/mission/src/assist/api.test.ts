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
    assert.deepEqual([j.say, j.patch], ["Kheira: hey", { size: 2 }]);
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

// ---- R198-A1 (card t_0111f6f1): destructive chat words show a confirm card before the model; only the red button acts ----

async function serveActions(host: import("./chat_actions.ts").ChatActionHost | null, runTurn?: Parameters<typeof createAssist>[0]["runTurn"]) {
  const { createChatActions } = await import("./chat_actions.ts");
  const assist = createAssist(runTurn ? { runTurn } : {}); // no runTurn: the chat model is down
  const chatActions = createChatActions({ host: () => host });
  const srv = http.createServer(async (req, res) => {
    const ok = await handleAssist(req, res, { assist, owner: (r) => (r.headers["trellis-login"] ? "human:ana" : null), chatActions });
    if (!ok) { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  return { base, close: () => srv.close() };
}

function actionHost() {
  const calls: string[] = [];
  const host: import("./chat_actions.ts").ChatActionHost = {
    missions: () => [{ id: "m-changi", name: "Changi", runs: 3, state: "done" }, { id: "m-port", name: "Port watch", runs: 1, state: "running" }],
    delete: async (id, by) => void calls.push(`delete ${id} by ${by}`),
    archive: async (id, by) => void calls.push(`archive ${id} by ${by}`),
  };
  return { host, calls };
}

type CardMsg = { role: string; text: string; confirm?: { action_id: string; state: string; runs: number; target: { name: string; id?: string } } };

test("R198-A1: 'delete changi' with the model down shows the card (target, run count) and acts only on the red button click", async () => {
  const { host, calls } = actionHost();
  const s = await serveActions(host);
  try {
    const r = await fetch(`${s.base}/mission/api/assist`, { method: "POST", headers: H, body: JSON.stringify({ screen: "operate", text: "delete changi" }) });
    assert.equal(r.status, 200, "answered in code: the model being down does not matter");
    const j = (await r.json()) as { say: string; confirm: CardMsg["confirm"] };
    assert.match(j.say, /Delete "Changi" and its 3 runs\?/);
    assert.deepEqual([j.confirm!.target.id, j.confirm!.runs, j.confirm!.state], ["m-changi", 3, "pending"]);
    assert.deepEqual(calls, []);

    const hist = async (q = "screen=operate") => ((await (await fetch(`${s.base}/mission/api/assist?${q}`, { headers: H })).json()) as { messages: CardMsg[] }).messages;
    const shown = await hist();
    assert.deepEqual(shown.map((m) => [m.role, m.text.slice(0, 13)]), [["owner", "delete changi"], ["agent", 'Delete "Chang']]);
    assert.equal(shown[1]!.confirm!.action_id, j.confirm!.action_id);

    // typed "yes" is ordinary chat (here the model is down: 503), never the card's decision
    const yes = await fetch(`${s.base}/mission/api/assist`, { method: "POST", headers: H, body: JSON.stringify({ screen: "operate", text: "yes" }) });
    assert.equal(yes.status, 503);
    assert.deepEqual(calls, []);

    // the red button: POST /mission/api/assist/action
    const act = (body: unknown, h: Record<string, string> = H) => fetch(`${s.base}/mission/api/assist/action`, { method: "POST", headers: h, body: JSON.stringify(body) });
    assert.equal((await act({ action_id: j.confirm!.action_id, decision: "confirm" }, { "content-type": "application/json" })).status, 401);
    assert.deepEqual(calls, []);
    const ok = await act({ action_id: j.confirm!.action_id, decision: "confirm" });
    assert.equal(ok.status, 200);
    const done = (await ok.json()) as { state: string; said: string };
    assert.equal(done.state, "done");
    assert.match(done.said, /Deleted "Changi"/);
    assert.deepEqual(calls, ["delete m-changi by ana"]);
    // a second click is refused and never acts again
    assert.equal((await act({ action_id: j.confirm!.action_id, decision: "confirm" })).status, 409);
    assert.equal((await act({ action_id: "nope", decision: "confirm" })).status, 404);
    assert.equal((await act({ action_id: j.confirm!.action_id, decision: "yes" })).status, 400);
    assert.deepEqual(calls, ["delete m-changi by ana"]);
    assert.equal((await hist())[1]!.confirm!.state, "done");
  } finally { s.close(); }
});

test("R198-A1: the words never reach the model; other words still do", async () => {
  const { host, calls } = actionHost();
  const prompts: string[] = [];
  const s = await serveActions(host, async (p) => (prompts.push(p), '{"say":"ok","patch":null}'));
  try {
    const post = (text: string, extra: Record<string, unknown> = {}) => fetch(`${s.base}/mission/api/assist`, { method: "POST", headers: H, body: JSON.stringify({ screen: "operate", text, ...extra }) });
    assert.equal((await post("archive this mission", { mission_id: "m-changi" })).status, 200);
    assert.equal((await post("delete the Port watch mission")).status, 200); // running: a plain line, still in code
    assert.equal(prompts.length, 0, "no destructive sentence went to the model");
    assert.equal((await post("delete notes.txt")).status, 200);
    assert.equal(prompts.length, 1, "words about no mission go to the agent as before");
    assert.deepEqual(calls, []);
  } finally { s.close(); }
});

test("R198-A1 / R194: a card typed in a mission's chat shows only in that chat", async () => {
  const { host } = actionHost();
  const s = await serveActions(host);
  try {
    await fetch(`${s.base}/mission/api/assist`, { method: "POST", headers: H, body: JSON.stringify({ screen: "operate", text: "archive this mission", mission_id: "m-changi" }) });
    const hist = async (q: string) => ((await (await fetch(`${s.base}/mission/api/assist?${q}`, { headers: H })).json()) as { messages: CardMsg[] }).messages;
    assert.equal((await hist("screen=operate&mission_id=m-changi")).filter((m) => m.confirm).length, 1);
    assert.equal((await hist("screen=operate")).filter((m) => m.confirm).length, 0);
    assert.equal((await hist("screen=operate&mission_id=m-port")).filter((m) => m.confirm).length, 0);
  } finally { s.close(); }
});

test("R198-A1: with no host wired, sure destructive words get one plain line and never reach the model", async () => {
  const prompts: string[] = [];
  const s = await serveActions(null, async (p) => (prompts.push(p), '{"say":"ok","patch":null}'));
  try {
    const r = await fetch(`${s.base}/mission/api/assist`, { method: "POST", headers: H, body: JSON.stringify({ screen: "operate", text: "delete all archived missions" }) });
    assert.equal(r.status, 200);
    assert.match(((await r.json()) as { say: string }).say, /cannot do that from the chat here yet/);
    assert.equal(prompts.length, 0);
  } finally { s.close(); }
});

test("R200 F4: GET /mission/api/assist and POST /mission/api/assist/new warm the session in background at most once and warm failures do not break chat", async () => {
  const warmed: string[] = [];
  const logs: string[] = [];
  let failWarm = false;
  let releaseSlow!: () => void;
  const slow = new Promise<void>((r) => {
    releaseSlow = r;
  });
  const assist = createAssist({
    agentName: () => "",
    log: (line: string) => logs.push(line),
    warmSession: async (sid: string) => {
      warmed.push(sid);
      if (failWarm) throw new Error("warm refused");
      if (sid === "assist-operate-m-warm") await slow;
    },
    runTurn: async () => '{"say":"OK","patch":null}',
  } as never);
  const srv = http.createServer(async (req, res) => {
    const ok = await handleAssist(req, res, { assist, owner: (r) => (r.headers["trellis-login"] ? "human:ana" : null) });
    if (!ok) { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  try {
    // GET returns immediately while warmSession is still pending, and polling again does not re-warm.
    const t0 = performance.now();
    const g1 = await fetch(`${base}/mission/api/assist?screen=operate&mission_id=m-warm`, { headers: H });
    assert.equal(g1.status, 200);
    assert.ok(performance.now() - t0 < 200, "GET history does not block on warmSession");
    await fetch(`${base}/mission/api/assist?screen=operate&mission_id=m-warm`, { headers: H });
    releaseSlow();
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(warmed, ["assist-operate-m-warm"]);

    // New chat warms the new session once even if warmSession fails; chat still works.
    failWarm = true;
    const n = await fetch(`${base}/mission/api/assist/new`, { method: "POST", headers: H, body: JSON.stringify({ screen: "operate", mission_id: "m-warm" }) });
    assert.equal(n.status, 200);
    const created = (await n.json()) as { session_id: string };
    await fetch(`${base}/mission/api/assist?screen=operate&mission_id=m-warm`, { headers: H });
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(warmed, ["assist-operate-m-warm", created.session_id]);
    assert.ok(logs.some((l) => l.includes("warm refused")), "warm error logged");

    const p = await fetch(`${base}/mission/api/assist`, { method: "POST", headers: H, body: JSON.stringify({ screen: "operate", mission_id: "m-warm", text: "OK" }) });
    assert.equal(p.status, 200);
    assert.equal(((await p.json()) as { say: string }).say, "OK");
  } finally {
    srv.close();
  }
});

// ---- R200 F5a (card t_6f369b9f): GET /mission/api/assist/partial gives the reply while it is written ----
test("R200 F5a: GET assist/partial streams the reply of its own chat only", async () => {
  const mod = (await import("./assist.ts")) as unknown as { replyPieceSinkFor(sid: string): ((ev: { type: string; data: Record<string, unknown> }) => void) | undefined };
  let started!: (sid: string) => void;
  const sidP = new Promise<string>((r) => (started = r));
  let finish!: (text: string) => void;
  const textP = new Promise<string>((r) => (finish = r));
  const s = await serve(async (_p, o) => (started(o.session_id), textP));
  let post: Promise<Response> | undefined;
  type P = { active: boolean; seq: number; say?: string; msg_id?: string };
  const get = async (q: string) => {
    const r = await fetch(`${s.base}/mission/api/assist/partial?${q}`, { headers: H });
    assert.equal(r.status, 200);
    return (await r.json()) as P;
  };
  try {
    post = fetch(`${s.base}/mission/api/assist`, { method: "POST", headers: H, body: JSON.stringify({ screen: "team", session_id: "s-partial-1", text: "hello" }) });
    const sid = await sidP;
    assert.equal((await fetch(`${s.base}/mission/api/assist/partial?session_id=s-partial-1`)).status, 401);
    assert.equal((await fetch(`${s.base}/mission/api/assist/partial`, { headers: H })).status, 400);
    assert.equal((await fetch(`${s.base}/mission/api/assist/partial?since=0`, { headers: H })).status, 400);
    const sink = mod.replyPieceSinkFor(sid);
    assert.ok(sink, "a piece sink while the model call runs");
    sink({ type: "message_update", data: { delta: '{"say":"Hello' } });
    const a = await get("session_id=s-partial-1&since=0");
    assert.equal(a.active, true);
    assert.equal(a.say?.replace(/^Kheira: /, ""), "Hello");
    assert.ok(a.seq > 0);
    assert.ok(a.msg_id);
    const same = await get(`session_id=s-partial-1&since=${a.seq}`);
    assert.deepEqual([same.active, same.seq, same.say], [true, a.seq, undefined]);
    assert.equal((await get("session_id=s-partial-other&since=0")).active, false);
    sink({ type: "message_update", data: { delta: ' there"}' } });
    const b = await get(`session_id=s-partial-1&since=${a.seq}`);
    assert.equal(b.say?.replace(/^Kheira: /, ""), "Hello there");
    assert.ok(b.seq > a.seq);
    finish('{"say":"Hello there"}');
    const done = (await (await post).json()) as { say: string; msg_id: string };
    assert.equal(done.say, "Kheira: Hello there");
    assert.equal(done.msg_id, a.msg_id);
    assert.equal((await get("session_id=s-partial-1")).active, false);
  } finally {
    finish('{"say":"Hello there"}');
    await post?.catch(() => undefined);
    s.close();
  }
});

test("R200 F5a: GET assist/partial accepts screen instead of session_id", async () => {
  const s = await serve(async () => '{"say":"ok"}');
  try {
    for (const q of ["screen=team", "screen=operate&mission_id=m1"]) {
      const r = await fetch(`${s.base}/mission/api/assist/partial?${q}`, { headers: H });
      assert.equal(r.status, 200);
      assert.deepEqual(await r.json(), { active: false, seq: 0, say: "" });
    }
    assert.equal((await fetch(`${s.base}/mission/api/assist/partial?screen=team`)).status, 401);
  } finally { s.close(); }
});
