// R81 (v0.11.2, card t_99a31a42): Open app starts a Windows desktop app by name. A desktop_app request has no address and no
// allow step (the owner's click is the approval), needs the machine online, sends the desktop open_app payload and writes ONE
// pane_opened row with the desktop fields. A machine that is not Windows answers in plain words. Close app refuses desktop panes.
import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { handleOpenApp } from "./api.ts";
import { createOpenApp, createPermitStore, type MinionAnswer } from "./service.ts";
import { createOpenAppMinion, startDesktopApp } from "./minion.ts";

const NOTEPAD: MinionAnswer = {
  pane_id: "desktop:131586",
  title: "Untitled - Notepad",
  desktop_app: "notepad",
  app: "Notepad",
  window: { title: "Untitled - Notepad", process: "notepad", pid: 9001 },
  window_query: { name: "Untitled - Notepad", process: "notepad" },
  source: "owner_open_app",
} as MinionAnswer;

function rig(opts: { online?: boolean; answer?: MinionAnswer | Error; local?: boolean } = {}) {
  const asked: Array<{ node: string; msg: any }> = [];
  const local: any[] = [];
  const events: any[] = [];
  const permits = createPermitStore();
  const openApp = createOpenApp({
    machine: async (id) => (id === "w1.test" ? { node_id: id, name: "effibit01", online: opts.online ?? true } : id === "ov.test" ? { node_id: id, name: "ryzen", online: true, overlord: true } : null),
    ask: async (node, _rid, msg) => {
      asked.push({ node, msg });
      if (opts.answer instanceof Error) throw opts.answer;
      return opts.answer ?? NOTEPAD;
    },
    ...(opts.local === false ? {} : { askLocalDesktop: async (_rid: string, msg: any) => { local.push(msg); return opts.answer instanceof Error ? Promise.reject(opts.answer) : opts.answer ?? NOTEPAD; } }),
    append: async (e) => { events.push(...e); },
    permits,
    missionApps: async (id) => (id === "mis1" ? [] : null), // the mission names no apps: a web address would need the allow step
    now: () => new Date("2026-12-01T10:00:00Z"),
  });
  return { openApp, asked, local, events, permits };
}

async function serve(r: ReturnType<typeof rig>) {
  const server = http.createServer((req, res) => void handleOpenApp({ openApp: r.openApp }, req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api/missions/mis1`;
  const post = async (p: string, body: unknown) => {
    const res = await fetch(base + p, { method: "POST", headers: { "content-type": "application/json", "Trellis-Login": "alice" }, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as any };
  };
  return { post, close: () => new Promise<void>((ok) => server.close(() => ok())) };
}

test("desktop_app skips the allow step, sends the desktop open_app payload and writes one pane_opened row with the desktop fields", async () => {
  const r = rig();
  const s = await serve(r);
  try {
    const out = await s.post("/open-app", { node_id: "w1.test", desktop_app: "notepad", canvas: "second" });
    assert.equal(out.status, 200, JSON.stringify(out.body));
    assert.equal(out.body.pane_id, "desktop:131586");
    assert.equal(out.body.title, "Untitled - Notepad");
    assert.equal(out.body.desktop_app, "notepad");
    assert.deepEqual(out.body.window, { title: "Untitled - Notepad", process: "notepad", pid: 9001 });
    assert.deepEqual(out.body.window_query, { name: "Untitled - Notepad", process: "notepad" });
    assert.equal(out.body.source, "owner_open_app");
    assert.equal(out.body.node_id, "w1.test");
    assert.equal(out.body.opened_by, "alice");
    assert.equal(out.body.url, undefined, "a desktop app has no address");

    assert.equal(r.asked.length, 1);
    assert.deepEqual(r.asked[0]!.msg, { open_app: { mission_id: "mis1", desktop_app: "notepad", by: "alice", canvas: "second" } });

    assert.equal(r.events.length, 1);
    assert.equal(r.events[0].kind, "pane_opened");
    const p = r.events[0].payload;
    assert.equal(p.pane_id, "desktop:131586");
    assert.equal(p.app, "desktop:notepad");
    assert.equal(p.desktop, true);
    assert.equal(p.window_title, "Untitled - Notepad");
    assert.equal(p.window_process, "notepad");
    assert.equal(p.mission_id, "mis1");
    assert.equal(p.node_id, "w1.test");
    assert.equal(p.machine, "effibit01");
    assert.equal(p.by, "alice");
    // every field the core lists for pane_opened (core/internal/events payloadFieldsByKind) is filled
    for (const f of ["pane_id", "agent_id", "app", "source", "reason", "mission_id", "task_id"]) assert.ok(typeof p[f] === "string", `pane_opened lacks ${f}`);
    assert.equal(p.source, "owner_open_app");
    assert.equal(p.note, "alice started Notepad on effibit01");
    assert.equal(r.permits.list("mis1").length, 0, "no permit: there is no host to allow");
  } finally { await s.close(); }
});

test("an empty or missing desktop app name is a plain bad request; nothing is sent", async () => {
  const r = rig();
  const s = await serve(r);
  try {
    const out = await s.post("/open-app", { node_id: "w1.test", desktop_app: "   " });
    assert.equal(out.status, 400);
    assert.equal(out.body.error.code, "E_BAD_REQUEST");
    assert.match(out.body.error.message, /Say which app to start/);
    assert.equal(r.asked.length, 0);
    assert.equal(r.events.length, 0);
  } finally { await s.close(); }
});

test("an offline machine is 409 and nothing is sent", async () => {
  const r = rig({ online: false });
  const s = await serve(r);
  try {
    const out = await s.post("/open-app", { node_id: "w1.test", desktop_app: "notepad" });
    assert.equal(out.status, 409);
    assert.match(out.body.error.message, /effibit01 is offline/);
    assert.equal(r.asked.length, 0);
    assert.equal(r.events.length, 0);
  } finally { await s.close(); }
});

test("a machine that is not Windows: E_NOT_SUPPORTED with the plain message naming the machine; no audit row", async () => {
  const r = rig({ answer: { error: { code: "E_NOT_SUPPORTED", message: "Desktop apps are Windows only; this machine is not a Windows machine." } } });
  const s = await serve(r);
  try {
    const out = await s.post("/open-app", { node_id: "w1.test", desktop_app: "notepad" });
    assert.equal(out.body.error.code, "E_NOT_SUPPORTED");
    assert.equal(out.body.error.message, "Desktop apps are Windows only; effibit01 is not a Windows machine.");
    assert.equal(r.events.length, 0);
  } finally { await s.close(); }
});

test("the main machine without a desktop path: E_NOT_SUPPORTED, plain message; with one it answers in-process, not over the fleet", async () => {
  const none = rig({ local: false });
  const s1 = await serve(none);
  try {
    const out = await s1.post("/open-app", { node_id: "ov.test", desktop_app: "notepad" });
    assert.equal(out.body.error.code, "E_NOT_SUPPORTED");
    assert.equal(out.body.error.message, "Desktop apps are Windows only; ryzen is not a Windows machine.");
    assert.equal(none.asked.length, 0);
  } finally { await s1.close(); }
  const r = rig();
  const s2 = await serve(r);
  try {
    const out = await s2.post("/open-app", { node_id: "ov.test", desktop_app: "notepad" });
    assert.equal(out.status, 200, JSON.stringify(out.body));
    assert.equal(r.local.length, 1);
    assert.equal(r.local[0].open_app.desktop_app, "notepad");
    assert.equal(r.asked.length, 0);
    assert.equal(r.events[0].payload.machine, "ryzen");
  } finally { await s2.close(); }
});

test("a Windows machine with no signed-in user: the helper's own reason comes back unchanged, no audit row", async () => {
  const reason = "this node has no Windows desktop session to start an app in (the UI Automation helper is not running in the owner's session)";
  const r = rig({ answer: { error: { code: "uia_unavailable", message: reason } } });
  const s = await serve(r);
  try {
    const out = await s.post("/open-app", { node_id: "w1.test", desktop_app: "notepad" });
    assert.equal(out.body.error.message, reason);
    assert.equal(r.events.length, 0);
  } finally { await s.close(); }
});

test("Close app on a desktop pane id: E_NOT_SUPPORTED, plain words, nothing sent", async () => {
  const r = rig();
  const s = await serve(r);
  try {
    const out = await s.post("/close-app", { node_id: "w1.test", pane_id: "desktop:131586" });
    assert.equal(out.body.error.code, "E_NOT_SUPPORTED");
    assert.equal(out.body.error.message, "Close it on the machine; Trellis does not close desktop apps yet");
    assert.equal(r.asked.length, 0);
    // a web pane still closes
    const web = await s.post("/close-app", { node_id: "w1.test", pane_id: "p-9" });
    assert.equal(web.status, 200);
    assert.deepEqual(r.asked[0]!.msg.close_app.pane_id, "p-9");
  } finally { await s.close(); }
});

// --- the minion's side of the request -------------------------------------------------------------------------------------

function winFake(over: Partial<{ title: string; process: string; pid: number }> = {}) {
  const launched: string[] = [];
  return {
    launched,
    desktop: { async launch(name: string) { launched.push(name); return { app: "Notepad", window: { handle: "131586", title: "Untitled - Notepad", className: "Notepad", pid: 9001, process: "notepad", ...over } }; } },
  };
}

test("minion handler: launch is called once with the name; the answer carries the window and the query to give desktop_snapshot", async () => {
  const w = winFake();
  const sent: Array<{ kind: string; payload: any }> = [];
  const m = createOpenAppMinion({ panes: () => null, agent: async () => "a1", send: async (kind, payload) => { sent.push({ kind, payload }); }, onError: (e) => { throw e; }, desktop: () => w.desktop });
  const payload = { request_id: "r1", open_app: { mission_id: "mis1", desktop_app: "notepad", by: "alice" } };
  assert.equal(m.handles(payload), true);
  await m.handle(payload);
  await m.handle(payload); // redelivered: still one launch
  assert.deepEqual(w.launched, ["notepad"]);
  assert.equal(sent.length, 1);
  const a = sent[0]!.payload.open_app_result;
  assert.equal(a.pane_id, "desktop:131586");
  assert.deepEqual(a.window, { title: "Untitled - Notepad", process: "notepad", pid: 9001 });
  assert.deepEqual(a.window_query, { name: "Untitled - Notepad", process: "notepad" });
  assert.equal(a.desktop_app, "notepad");
  assert.equal(a.app, "Notepad");
  assert.equal(a.source, "owner_open_app");
  assert.equal(sent[0]!.payload.exit_code, 0);
});

test("minion handler: no desktop -> E_NOT_SUPPORTED; a launch failure keeps the helper's code and words; close of a desktop pane is refused", async () => {
  const sent: any[] = [];
  const send = async (_k: string, payload: any) => { sent.push(payload); };
  const none = createOpenAppMinion({ panes: () => ({ open: async () => { throw new Error("must not open a web pane"); }, close: async () => { throw new Error("must not close"); } }), agent: async () => "a1", send, onError: (e) => { throw e; } });
  await none.handle({ request_id: "r1", open_app: { desktop_app: "notepad" } });
  assert.equal(sent[0].open_app_result.error.code, "E_NOT_SUPPORTED");
  assert.match(sent[0].open_app_result.error.message, /^Desktop apps are Windows only; /);
  assert.equal(sent[0].exit_code, 1);

  const failing = createOpenAppMinion({ panes: () => null, agent: async () => "a1", send, onError: (e) => { throw e; }, desktop: () => ({ launch: async () => { throw Object.assign(new Error("Trellis found no app called nopeapp."), { code: "uia_failed" }); } }) });
  await failing.handle({ request_id: "r2", open_app: { desktop_app: "nopeapp" } });
  assert.deepEqual(sent[1].open_app_result.error, { code: "uia_failed", message: "Trellis found no app called nopeapp." });

  await failing.handle({ request_id: "r3", close_app: { pane_id: "desktop:77" } });
  assert.equal(sent[2].open_app_result.error.code, "E_NOT_SUPPORTED");
  assert.equal(sent[2].open_app_result.error.message, "Close it on the machine; Trellis does not close desktop apps yet");
});

test("startDesktopApp: a frame-host process is left out of the query (the title finds the window)", async () => {
  const w = winFake({ title: "Calculator", process: "ApplicationFrameHost" });
  const a = await startDesktopApp(w.desktop, "calc");
  assert.deepEqual(a.window_query, { name: "Calculator" });
  assert.equal(a.desktop_app, "calc");
});
