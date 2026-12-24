// Open app starts a Windows desktop app by name. A desktop_app request has no address and no
// allow step (the owner's click is the approval), needs the machine online, sends the desktop open_app payload and writes ONE
// pane_opened row with the desktop fields. A machine that is not Windows answers in plain words. Close app (cu25) closes a desktop window Kheira opened.
import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { handleOpenApp } from "./api.ts";
import { createOpenApp, createPermitStore, type MinionAnswer } from "./service.ts";
import { createOpenAppMinion, startDesktopApp, DESKTOP_ASKS_TO_SAVE_MESSAGE } from "./minion.ts";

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

// v1.4.0 cu25 (replaces the cu20 B6 test that pinned the 501 "Kheira does not close desktop apps yet"): Close app on a desktop pane
// goes to the machine that opened it; the machine's own answer (closed, refused, asks to save) comes back in plain words.
const NOT_OURS = "Kheira did not open that window, so it will not close it. Close it on the machine.";
const SAVE_FIRST = "That app asks to save first, so Kheira left its window open. Save or discard on the machine, then close it.";

test("cu25 (1): Close app on a desktop pane Kheira opened goes to that machine as close_app and answers 200", async () => {
  const r = rig({ answer: { pane_id: "desktop:131586" } });
  const s = await serve(r);
  try {
    const out = await s.post("/close-app", { node_id: "w1.test", pane_id: "desktop:131586" });
    assert.equal(out.status, 200, JSON.stringify(out.body));
    assert.deepEqual(out.body, { pane_id: "desktop:131586", node_id: "w1.test" });
    assert.equal(r.asked.length, 1);
    assert.deepEqual(r.asked[0]!.msg, { close_app: { mission_id: "mis1", pane_id: "desktop:131586", by: "alice" } });
    assert.equal(r.events.length, 0, "no new pane_opened row");
  } finally { await s.close(); }
});

test("cu25 (1): on the main machine the close is answered in-process (its desktop path), not over the fleet and not by the web pane path", async () => {
  const r = rig({ answer: { pane_id: "desktop:131586" } });
  const s = await serve(r);
  try {
    const out = await s.post("/close-app", { node_id: "ov.test", pane_id: "desktop:131586" });
    assert.equal(out.status, 200, JSON.stringify(out.body));
    assert.deepEqual(r.local, [{ close_app: { mission_id: "mis1", pane_id: "desktop:131586", by: "alice" } }]);
    assert.equal(r.asked.length, 0);
  } finally { await s.close(); }
});

test("cu25 (2): a desktop window Kheira did not open is refused with the machine's plain reason (403); the window is not touched", async () => {
  const r = rig({ answer: { error: { code: "E_NOT_ALLOWED", message: NOT_OURS } } });
  const s = await serve(r);
  try {
    const out = await s.post("/close-app", { node_id: "w1.test", pane_id: "desktop:999" });
    assert.equal(out.status, 403);
    assert.equal(out.body.error.code, "E_NOT_ALLOWED");
    assert.equal(out.body.error.message, NOT_OURS);
  } finally { await s.close(); }
});

test("cu25 (3): an app that asks to save is answered as that (409), in the machine's words", async () => {
  const r = rig({ answer: { error: { code: "E_ASKS_TO_SAVE", message: SAVE_FIRST } } });
  const s = await serve(r);
  try {
    const out = await s.post("/close-app", { node_id: "w1.test", pane_id: "desktop:131586" });
    assert.equal(out.status, 409);
    assert.equal(out.body.error.code, "E_ASKS_TO_SAVE");
    assert.equal(out.body.error.message, SAVE_FIRST);
  } finally { await s.close(); }
});

test("cu25: close of a desktop pane on an offline machine is 409 and nothing is sent; on a main machine with no desktop path it says Windows only", async () => {
  const off = rig({ online: false });
  const s1 = await serve(off);
  try {
    const out = await s1.post("/close-app", { node_id: "w1.test", pane_id: "desktop:131586" });
    assert.equal(out.status, 409);
    assert.match(out.body.error.message, /effibit01 is offline/);
    assert.equal(off.asked.length, 0);
  } finally { await s1.close(); }
  const none = rig({ local: false });
  const s2 = await serve(none);
  try {
    const out = await s2.post("/close-app", { node_id: "ov.test", pane_id: "desktop:131586" });
    assert.equal(out.status, 501);
    assert.equal(out.body.error.message, "Desktop apps are Windows only; ryzen is not a Windows machine.");
  } finally { await s2.close(); }
  // a minion that is not Windows answers with its own words; the machine's name replaces "this machine"
  const nw = rig({ answer: { error: { code: "E_NOT_SUPPORTED", message: "Desktop apps are Windows only; this machine is not a Windows machine." } } });
  const s3 = await serve(nw);
  try {
    const out = await s3.post("/close-app", { node_id: "w1.test", pane_id: "desktop:131586" });
    assert.equal(out.body.error.message, "Desktop apps are Windows only; effibit01 is not a Windows machine.");
  } finally { await s3.close(); }
});

test("cu25 (4): a web pane close is unchanged: over the fleet on a minion, on the pane controller (not the desktop path) on the main machine", async () => {
  const r = rig({ answer: { pane_id: "p-9" } });
  const webLocal: any[] = [];
  const openApp = createOpenApp({
    machine: async (id) => (id === "ov.test" ? { node_id: id, name: "ryzen", online: true, overlord: true } : { node_id: id, name: "effibit01", online: true }),
    ask: async (node, _rid, msg) => { r.asked.push({ node, msg }); return { pane_id: "p-9" }; },
    askLocal: async (_rid, msg) => { webLocal.push(msg); return { pane_id: "p-7" }; },
    askLocalDesktop: async (_rid, msg) => { r.local.push(msg); return NOTEPAD; },
    append: async () => {}, permits: createPermitStore(), missionApps: async () => [],
  });
  const s = await serve({ ...r, openApp });
  try {
    const web = await s.post("/close-app", { node_id: "w1.test", pane_id: "p-9" });
    assert.equal(web.status, 200);
    assert.deepEqual(r.asked[0]!.msg.close_app.pane_id, "p-9");
    const main = await s.post("/close-app", { node_id: "ov.test", pane_id: "p-7" });
    assert.equal(main.status, 200);
    assert.equal(webLocal.length, 1);
    assert.equal(r.local.length, 0, "a web pane never goes to the desktop path");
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

test("minion handler: no desktop -> E_NOT_SUPPORTED; a launch failure keeps the helper's code and words", async () => {
  const sent: any[] = [];
  const send = async (_k: string, payload: any) => { sent.push(payload); };
  const none = createOpenAppMinion({ panes: () => ({ open: async () => { throw new Error("must not open a web pane"); }, close: async () => { throw new Error("must not close"); } }), agent: async () => "a1", send, onError: (e) => { throw e; } });
  await none.handle({ request_id: "r1", open_app: { desktop_app: "notepad" } });
  assert.equal(sent[0].open_app_result.error.code, "E_NOT_SUPPORTED");
  assert.match(sent[0].open_app_result.error.message, /^Desktop apps are Windows only; /);
  assert.equal(sent[0].exit_code, 1);

  const failing = createOpenAppMinion({ panes: () => null, agent: async () => "a1", send, onError: (e) => { throw e; }, desktop: () => ({ launch: async () => { throw Object.assign(new Error("Kheira found no app called nopeapp."), { code: "uia_failed" }); } }) });
  await failing.handle({ request_id: "r2", open_app: { desktop_app: "nopeapp" } });
  assert.deepEqual(sent[1].open_app_result.error, { code: "uia_failed", message: "Kheira found no app called nopeapp." });
});

// cu25: the minion closes a desktop window through the node desktop's closeWindow; the web pane path is not touched.
function closeRig(closeWindow?: (paneId: string) => Promise<{ state: "closed" | "already_closed" | "asks_to_save" }>) {
  const sent: any[] = [];
  const webClosed: string[] = [];
  const m = createOpenAppMinion({
    panes: () => ({ open: async () => { throw new Error("must not open"); }, close: async (id) => { webClosed.push(id); } }),
    agent: async () => "a1", send: async (_k, payload) => { sent.push(payload); }, onError: (e) => { throw e; },
    ...(closeWindow ? { desktop: () => ({ closeWindow }) } : { desktop: () => null }),
  });
  return { m, sent, webClosed };
}

test("cu25 (1): minion close_app of a desktop pane calls the node desktop's closeWindow with the pane id and answers the pane id", async () => {
  const asked: string[] = [];
  const { m, sent, webClosed } = closeRig(async (id) => (asked.push(id), { state: "closed" }));
  const payload = { request_id: "c1", close_app: { mission_id: "mis1", pane_id: "desktop:131586", by: "alice" } };
  assert.equal(m.handles(payload), true);
  await m.handle(payload);
  await m.handle(payload); // redelivered: one close
  assert.deepEqual(asked, ["desktop:131586"]);
  assert.deepEqual(webClosed, []);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].open_app_result, { pane_id: "desktop:131586" });
  assert.equal(sent[0].exit_code, 0);
});

test("cu25 (1): a window that was already gone also counts as closed", async () => {
  const { m, sent } = closeRig(async () => ({ state: "already_closed" }));
  await m.handle({ request_id: "c2", close_app: { pane_id: "desktop:5" } });
  assert.deepEqual(sent[0].open_app_result, { pane_id: "desktop:5" });
});

test("cu25 (2): a refusal (not opened by Kheira, a shell, elevated) keeps the machine's code and plain words", async () => {
  const reason = "Kheira did not open that window, so it will not close it. Close it on the machine.";
  const { m, sent } = closeRig(async () => { throw Object.assign(new Error(reason), { code: "E_NOT_ALLOWED" }); });
  await m.handle({ request_id: "c3", close_app: { pane_id: "desktop:999" } });
  assert.deepEqual(sent[0].open_app_result.error, { code: "E_NOT_ALLOWED", message: reason });
  assert.equal(sent[0].exit_code, 1);
});

test("cu25 (3): asks_to_save is answered as that, in plain words, and is not a close", async () => {
  const { m, sent } = closeRig(async () => ({ state: "asks_to_save" }));
  await m.handle({ request_id: "c4", close_app: { pane_id: "desktop:131586" } });
  const e = sent[0].open_app_result.error;
  assert.equal(e.code, "E_ASKS_TO_SAVE");
  assert.equal(e.message, DESKTOP_ASKS_TO_SAVE_MESSAGE);
  assert.equal(sent[0].open_app_result.pane_id, undefined);
  assert.equal(sent[0].exit_code, 1);
});

test("cu25: no desktop on this machine -> the plain Windows-only words; the web pane path is not used for a desktop pane", async () => {
  const { m, sent, webClosed } = closeRig();
  await m.handle({ request_id: "c5", close_app: { pane_id: "desktop:77" } });
  assert.equal(sent[0].open_app_result.error.code, "E_NOT_SUPPORTED");
  assert.match(sent[0].open_app_result.error.message, /^Desktop apps are Windows only; /);
  assert.deepEqual(webClosed, []);
});

test("cu25 (4): a web pane close still goes to the pane controller and never touches the desktop", async () => {
  let touched = 0;
  const { m, sent, webClosed } = closeRig(async () => (touched++, { state: "closed" }));
  await m.handle({ request_id: "c6", close_app: { pane_id: "p-9" } });
  assert.deepEqual(webClosed, ["p-9"]);
  assert.equal(touched, 0);
  assert.deepEqual(sent[0].open_app_result, { pane_id: "p-9" });
});

test("startDesktopApp: a frame-host process is left out of the query (the title finds the window)", async () => {
  const w = winFake({ title: "Calculator", process: "ApplicationFrameHost" });
  const a = await startDesktopApp(w.desktop, "calc");
  assert.deepEqual(a.window_query, { name: "Calculator" });
  assert.equal(a.desktop_app, "calc");
});
